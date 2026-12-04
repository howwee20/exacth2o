-- Walker's studies and live readings, copied into the tables every other machine uses, so they open
-- in the standard experiment pages and graphs like Rhee's. Nothing runs here: EJ calls
-- walker_move_history() once Walker's people have joined the portal (walker_join_portal()).
-- The walker_* tables and Walker's current screens are left exactly as they are; a later cleanup
-- drops them after the copy is checked. Running it again copies only what is new.
--
-- How a Walker study becomes an ordinary experiment:
--   id, name, created_by (owner), created_at, started_at, ended_at, recording state and pauses: kept.
--   status active -> published_sensing (sensing only, never had watering); completed and archived kept.
--   mode and description from the saved plan; a study without a plan is an observation.
--   Each saved plan version becomes a revision, numbered from 1 in order. A study never edited gets
--   one revision from the study itself. Each sensor becomes a pot: its Walker name ("46-V"), pot =
--   bed position, zone = ceil(pot / 25) (the portal's rule for machine-named pots), sensor key kept.
--   Walker never had valves, so the valve is recorded as "unassigned:pot-N".
--   One "legacy_imported" audit event per study says where it came from.
-- Readings: every Walker live reading, with its own event id, sensor, name, values and times.
-- The hourly trace buckets are derived from the readings and are not copied.
create or replace function public.walker_move_history() returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  organization uuid;
  study public.walker_portal_experiments;
  problem text;
  slug_base text;
  chosen_slug text;
  suffix integer;
  current_revision uuid;
  added bigint;
  moved_experiments integer := 0;
  moved_revisions integer := 0;
  moved_assignments bigint := 0;
  moved_readings bigint := 0;
  already_moved integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('walker-move-history', 0));
  -- Studies cannot be edited in Walker's screens while they are being copied.
  lock table public.walker_portal_experiments, public.walker_experiment_revisions in share mode;

  select p.organization_id into organization from public.projects p where p.id = project;
  if organization is null then
    raise exception 'Walker''s project is missing';
  end if;

  -- Copy only once Walker's people can open the standard pages; before that nobody could see the result.
  if not exists (select from public.portal_access pa where pa.project_id = project and pa.access_scope = 'project')
    or exists (
      select from (
        select w.user_id from public.walker_researcher_access w
        union
        select g.user_id from public.system_admin_installation_access g
        join public.portal_access pa on pa.project_id = g.portal_project_id and pa.user_id = g.user_id
        where g.project_id = project and g.device_id = device and g.capability = 'observe'
          and g.enabled and g.revoked_at is null and pa.role = 'admin' and pa.access_scope = 'project'
      ) person
      join auth.users u on u.id = person.user_id and u.email is not null and u.deleted_at is null
      where not exists (select from public.portal_access pa where pa.project_id = project and pa.user_id = person.user_id)
    ) then
    raise exception 'Walker''s people have not joined the portal yet. Run walker_join_portal() first.';
  end if;

  if exists (
    select from public.experiments x join public.walker_portal_experiments e on e.id = x.id
    where x.project_id <> project
  ) then
    raise exception 'A Walker study id is already used by another project''s experiment';
  end if;

  -- Every sensor a study ever used must be a known Walker pot, one sensor per pot.
  with used as (
    select unnest(w.sensor_ids) as s from public.walker_experiment_revisions w
    join public.walker_portal_experiments e on e.id = w.study_id and e.project_id = project and e.device_id = device
    union
    select unnest(e.sensor_ids) from public.walker_portal_experiments e where e.project_id = project and e.device_id = device
  )
  select coalesce(
    (select 'Walker sensors ' || string_agg(u.s::text, ', ' order by u.s) || ' have no bed position'
     from used u
     where not exists (
       select from public.walker_observation_sensor_metadata m
       where m.project_id = project and m.device_id = device and m.source_sensor_id = u.s and m.position_number is not null)),
    (select 'Walker sensors share bed position ' || min(m.position_number)
     from used u join public.walker_observation_sensor_metadata m
       on m.project_id = project and m.device_id = device and m.source_sensor_id = u.s
     group by m.position_number having count(*) > 1 limit 1))
  into problem;
  if problem is not null then
    raise exception '%', problem;
  end if;

  -- One pot, one running study: the standard tables refuse two running studies on the same pot.
  -- Say which Walker studies overlap instead of failing on the first pot.
  with planned as (
    select e.id, e.name, r.is_current, m.source_pairing_name as pairing_name, m.sensor_key,
           'unassigned:pot-' || m.position_number as valve_key
    from public.walker_portal_experiments e
    cross join lateral (
      select v.sensor_ids, v.version = max(v.version) over () as is_current
      from (
        select w.version, w.sensor_ids from public.walker_experiment_revisions w where w.study_id = e.id
        union all
        select e.plan_version, e.sensor_ids
        where not exists (select from public.walker_experiment_revisions w where w.study_id = e.id)
      ) v
    ) r
    cross join unnest(r.sensor_ids) s
    join public.walker_observation_sensor_metadata m
      on m.project_id = project and m.device_id = device and m.source_sensor_id = s
    where e.project_id = project and e.device_id = device and e.status = 'active'
      and not exists (select from public.experiments x where x.id = e.id)
  ), holders as (
    select p.id, p.name, p.pairing_name, p.sensor_key, p.valve_key from planned p where p.is_current
    union all
    select x.id, x.name, a.pairing_name, a.sensor_key_snapshot, a.valve_key_snapshot
    from public.experiments x
    join public.experiment_assignments a on a.experiment_id = x.id and a.revision_id = x.current_revision_id
    where x.project_id = project and public.experiment_holds_pots(x.status)
  )
  select string_agg(pair, '; ' order by pair) into problem
  from (
    select distinct format('"%s" and "%s"', least(p.name, h.name), greatest(p.name, h.name)) as pair
    from planned p
    join holders h on h.id <> p.id
      and (lower(h.pairing_name) = lower(p.pairing_name) or h.sensor_key = p.sensor_key
        or lower(h.valve_key) = lower(p.valve_key))
  ) pairs;
  if problem is not null then
    raise exception 'These running Walker studies share pots: %. Complete or archive one of each pair first.', problem;
  end if;

  select count(*) into already_moved
  from public.walker_portal_experiments e
  where e.project_id = project and e.device_id = device and exists (select from public.experiments x where x.id = e.id);

  for study in
    select e.* from public.walker_portal_experiments e
    where e.project_id = project and e.device_id = device
      and not exists (select from public.experiments x where x.id = e.id)
    order by e.created_at, e.id
  loop
    -- The same address rule as a study saved in the experiment builder.
    slug_base := trim(both '-' from left(regexp_replace(lower(study.name), '[^a-z0-9]+', '-', 'g'), 72));
    if slug_base = '' then slug_base := 'experiment'; end if;
    chosen_slug := slug_base;
    suffix := 2;
    while exists (select from public.experiments x where x.project_id = project and x.slug = chosen_slug) loop
      chosen_slug := rtrim(left(slug_base, 72 - char_length(suffix::text) - 1), '-') || '-' || suffix::text;
      suffix := suffix + 1;
    end loop;

    -- Revision ids come from the study and its Walker plan version, so they are the same on every run.
    select md5('walker-revision:' || study.id || ':' || coalesce(max(w.version), study.plan_version))::uuid
    into current_revision
    from public.walker_experiment_revisions w where w.study_id = study.id;

    insert into public.experiments (
      id, project_id, slug, name, description, mode, status, watering_state, visible_to_roles,
      started_at, ended_at, current_revision_id, created_by, created_at, updated_at,
      recording_state, recording_pauses, recording_stopped_at
    ) values (
      study.id, project, chosen_slug, study.name, coalesce(btrim(study.plan->>'description'), ''),
      coalesce(study.plan->>'mode', 'observation'),
      case study.status when 'active' then 'published_sensing' else study.status end,
      'off', array['admin', 'researcher']::text[],
      study.started_at, study.ended_at, current_revision, study.created_by, study.created_at,
      greatest(study.created_at, study.ended_at, study.recording_stopped_at,
        (select max(w.recorded_at) from public.walker_experiment_revisions w where w.study_id = study.id)),
      study.recording_state, study.recording_pauses, study.recording_stopped_at
    );

    with revision as (
      select v.version, v.name, v.sensor_ids, v.plan, v.recorded_at, v.actor_id,
             md5('walker-revision:' || study.id || ':' || v.version)::uuid as revision_id,
             row_number() over (order by v.version)::integer as ordinary_version
      from (
        select w.version, w.name, w.sensor_ids, w.plan, w.recorded_at, w.actor_id
        from public.walker_experiment_revisions w where w.study_id = study.id
        union all
        select study.plan_version, study.name, study.sensor_ids, study.plan, study.created_at, study.created_by
        where not exists (select from public.walker_experiment_revisions w where w.study_id = study.id)
      ) v
    ), pot as (
      select r.revision_id, m.source_pairing_name as pairing_name,
             ceil(m.position_number / 25.0)::integer as zone, m.position_number as pot_number,
             nullif(btrim(d.item->>'crop'), '') as crop,
             nullif(btrim(d.item->>'treatment'), '') as treatment,
             nullif(btrim(d.item->>'block'), '') as block,
             nullif(btrim(d.item->>'substrate'), '') as substrate,
             nullif(btrim(d.item->>'notes'), '') as notes,
             case when jsonb_typeof(d.item->'target_vwc_percent') = 'number'
               then (d.item->>'target_vwc_percent')::double precision end as target_vwc_percent,
             m.sensor_key, 'unassigned:pot-' || m.position_number as valve_key
      from revision r
      cross join unnest(r.sensor_ids) s
      join public.walker_observation_sensor_metadata m
        on m.project_id = project and m.device_id = device and m.source_sensor_id = s
      left join lateral (
        select a as item
        from jsonb_array_elements(case when jsonb_typeof(r.plan->'assignments') = 'array'
          then r.plan->'assignments' else '[]'::jsonb end) a
        where a->>'sensor_id' = s::text
        limit 1
      ) d on true
    ), saved as (
      insert into public.experiment_revisions (id, experiment_id, project_id, version, source, spec, created_by, created_at)
      select r.revision_id, study.id, project, r.ordinary_version, 'manual',
        jsonb_build_object(
          'mode', coalesce(r.plan->>'mode', 'observation'),
          'name', r.name,
          'description', coalesce(btrim(r.plan->>'description'), ''),
          'questions', '[]'::jsonb,
          'start_date', to_jsonb(study.started_at),
          'assignments', coalesce((
            select jsonb_agg(jsonb_build_object(
              'pairing_name', p.pairing_name, 'crop', p.crop, 'treatment', p.treatment, 'block', p.block,
              'substrate', p.substrate, 'notes', p.notes, 'target_vwc_percent', p.target_vwc_percent,
              'watering_enabled', false, 'valve_open_seconds', null, 'measurement_interval_minutes', null
            ) order by p.zone, p.pot_number)
            from pot p where p.revision_id = r.revision_id), '[]'::jsonb),
          'visibility_roles', jsonb_build_array('admin', 'researcher'),
          'controller_changes_requested', false,
          'watering_requested', false,
          'watering_state', 'off'
        ) || case when jsonb_typeof(r.plan->'bench_calibration_name') = 'string'
          then jsonb_build_object('bench_calibration_name', r.plan->'bench_calibration_name') else '{}'::jsonb end,
        r.actor_id, r.recorded_at
      from revision r
      returning 1
    )
    insert into public.experiment_assignments (
      revision_id, experiment_id, project_id, pairing_name, zone, pot_number,
      crop, treatment, block, substrate, target_vwc_percent, measurement_interval_minutes, notes,
      sensor_key_snapshot, valve_key_snapshot
    )
    select p.revision_id, study.id, project, p.pairing_name, p.zone, p.pot_number,
           p.crop, p.treatment, p.block, p.substrate, p.target_vwc_percent, null, p.notes,
           p.sensor_key, p.valve_key
    from pot p;
    get diagnostics added = row_count;
    moved_assignments := moved_assignments + added;
    moved_revisions := moved_revisions + (select count(*) from public.experiment_revisions x where x.experiment_id = study.id);

    insert into public.experiment_audit_events (experiment_id, project_id, revision_id, event_type, actor_id, details)
    values (study.id, project, current_revision, 'legacy_imported', null, jsonb_build_object(
      'source', 'walker_portal_experiments', 'walker_status', study.status,
      'walker_plan_version', study.plan_version, 'watering_state', 'off'));
    moved_experiments := moved_experiments + 1;
  end loop;

  -- One statement for every reading; the event id is the reading's identity, so a second run adds only new ones.
  insert into public.sensor_readings (
    event_id, organization_id, project_id, device_id, source_sensor_id, sensor_key, pairing_name,
    device_recorded_at, server_received_at, raw_value, calibrated_value, temperature,
    electrical_conductivity, unit, quality_flags
  )
  select r.event_id, organization, r.project_id, r.device_id, r.source_sensor_id, r.sensor_key, r.pairing_name,
         r.device_recorded_at, r.server_received_at, r.raw_value, r.calibrated_value, r.temperature,
         r.electrical_conductivity, 'vwc_pct', r.quality_flags || jsonb_build_object('local_reading_id', r.source_reading_id)
  from public.walker_live_telemetry_readings r
  where r.project_id = project and r.device_id = device
  order by r.device_recorded_at, r.source_reading_id
  on conflict (device_id, event_id) do nothing;
  get diagnostics moved_readings = row_count;

  return jsonb_build_object(
    'experiments', moved_experiments,
    'revisions', moved_revisions,
    'assignments', moved_assignments,
    'readings', moved_readings,
    'studies_already_moved', already_moved);
end $$;
revoke all on function public.walker_move_history() from public, anon, authenticated;
grant execute on function public.walker_move_history() to service_role;
comment on function public.walker_move_history() is
  'Copies Walker studies and live readings into the standard experiment and reading tables. Run after walker_join_portal(); safe to run again.';
