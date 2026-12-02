-- Pause, Resume and Stop for an experiment's recording, on every system.
--
-- Recording is the experiment's own record of its pots. It is separate from irrigation: pausing or
-- stopping recording never changes watering, sends no controller command and leaves the pots
-- reserved. Pause can be resumed. Stop ends the record and keeps the pots until the experiment is
-- completed. Readings taken while recording was paused or after it stopped stay in the telemetry
-- store; they are left out of this experiment's graphs and exports.
--
-- Also here: a completed or archived experiment cannot be edited, enforced in the database; archived
-- experiments can be read again through their own view; and Walker studies get the same lifecycle.
-- Forward-only. Existing experiments start as "recording" with no pauses, so nothing changes for them.

alter table public.experiments
  add column if not exists recording_state text not null default 'recording',
  add column if not exists recording_pauses jsonb not null default '[]'::jsonb,
  add column if not exists recording_stopped_at timestamptz;
alter table public.experiments drop constraint if exists experiments_recording_state_check;
alter table public.experiments add constraint experiments_recording_state_check
  check (recording_state in ('recording', 'paused', 'stopped'));
alter table public.experiments drop constraint if exists experiments_recording_pauses_check;
alter table public.experiments add constraint experiments_recording_pauses_check
  check (jsonb_typeof(recording_pauses) = 'array');

alter table public.experiment_audit_events drop constraint if exists experiment_audit_events_event_type_check;
alter table public.experiment_audit_events add constraint experiment_audit_events_event_type_check
  check (event_type = any (array['legacy_imported', 'published_sensing', 'revision_created', 'activation_requested',
    'activation_succeeded', 'activation_failed', 'completed', 'archived', 'restored',
    'recording_paused', 'recording_resumed', 'recording_stopped']));

-- Each pause is {"from": time, "to": time}. An open pause has no "to" yet.
create or replace function public.close_recording_pause(pauses jsonb, at timestamptz)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(case when p.value->>'to' is null then p.value || jsonb_build_object('to', at) else p.value end
    order by p.ordinality), '[]'::jsonb)
  from jsonb_array_elements(pauses) with ordinality p
$$;
-- When recording that is being stopped actually ended: at the open pause, or now.
create or replace function public.recording_end(pauses jsonb, at timestamptz)
returns timestamptz language sql immutable set search_path = '' as $$
  select coalesce((select (p->>'from')::timestamptz from jsonb_array_elements(pauses) p where p->>'to' is null limit 1), at)
$$;
revoke all on function public.close_recording_pause(jsonb, timestamptz), public.recording_end(jsonb, timestamptz) from public, anon;
grant execute on function public.close_recording_pause(jsonb, timestamptz), public.recording_end(jsonb, timestamptz) to authenticated, service_role;

create or replace function public.set_experiment_recording(requested_project_id uuid, requested_experiment_id uuid, requested_action text)
returns table(experiment_id uuid, experiment_slug text, state text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  caller_id uuid := auth.uid();
  caller_role text;
  experiment public.experiments%rowtype;
  next_state text;
  pauses jsonb;
  stopped timestamptz;
  moment timestamptz := now();
begin
  select public.current_portal_role(requested_project_id) into caller_role;
  if caller_id is null or coalesce(caller_role, '') not in ('admin', 'researcher') then
    raise exception 'Researcher or administrator access is required' using errcode = '42501';
  end if;
  if requested_action is null or requested_action not in ('pause', 'resume', 'stop') then
    raise exception 'Unknown recording action' using errcode = '22023';
  end if;
  -- This definer function must enforce the same study visibility as the catalog.
  select e.* into experiment from public.experiments e
  where e.id = requested_experiment_id and e.project_id = requested_project_id
    and (caller_role = 'admin' or caller_role = any(e.visible_to_roles))
  for update;
  if experiment.id is null then raise exception 'Experiment not found'; end if;
  if experiment.status in ('completed', 'archived') then
    raise exception 'A completed experiment is a record and cannot change';
  end if;
  pauses := experiment.recording_pauses;
  stopped := experiment.recording_stopped_at;
  if requested_action = 'pause' and experiment.recording_state = 'recording' then
    next_state := 'paused';
    pauses := pauses || jsonb_build_array(jsonb_build_object('from', moment));
  elsif requested_action = 'resume' and experiment.recording_state = 'paused' then
    next_state := 'recording';
    pauses := public.close_recording_pause(pauses, moment);
  elsif requested_action = 'stop' and experiment.recording_state in ('recording', 'paused') then
    next_state := 'stopped';
    stopped := public.recording_end(pauses, moment);
    pauses := public.close_recording_pause(pauses, moment);
  else
    raise exception 'Recording is % and cannot %', experiment.recording_state, requested_action;
  end if;
  -- Recording only: watering_state and the controller are deliberately not touched.
  update public.experiments e
  set recording_state = next_state, recording_pauses = pauses, recording_stopped_at = stopped, updated_at = moment
  where e.id = experiment.id;
  insert into public.experiment_audit_events (experiment_id, project_id, revision_id, event_type, actor_id, details)
  values (experiment.id, experiment.project_id, experiment.current_revision_id,
    case requested_action when 'pause' then 'recording_paused' when 'resume' then 'recording_resumed' else 'recording_stopped' end,
    caller_id, jsonb_build_object('source', 'portal', 'irrigation_changed', false));
  return query select experiment.id, experiment.slug, next_state;
end $$;
revoke all on function public.set_experiment_recording(uuid, uuid, text) from public, anon;
grant execute on function public.set_experiment_recording(uuid, uuid, text) to authenticated, service_role;

-- A completed or archived experiment is a record. Its plan, name and type cannot be changed by any path.
create or replace function public.keep_finished_experiment_record() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status in ('completed', 'archived') and new.status in ('completed', 'archived') and (
    new.current_revision_id is distinct from old.current_revision_id or new.name is distinct from old.name
    or new.mode is distinct from old.mode or new.recording_state is distinct from old.recording_state
    or new.recording_pauses is distinct from old.recording_pauses) then
    raise exception 'A completed experiment is a record and cannot be edited';
  end if;
  return new;
end $$;
drop trigger if exists keep_finished_experiment_record on public.experiments;
create trigger keep_finished_experiment_record before update on public.experiments
  for each row execute function public.keep_finished_experiment_record();

-- The catalog gains the recording columns. The archive view is the same rows for archived experiments,
-- so a saved link to one can be opened again. Both read with the caller's own access.
create or replace view public.portal_experiment_catalog with (security_invoker = true) as
select e.id, e.project_id, e.slug, e.name, e.description, e.mode, e.status, e.watering_state, e.visible_to_roles,
  e.started_at, e.ended_at, e.created_at, e.updated_at, e.current_revision_id, r.version as current_version,
  coalesce((select array_agg(a.pairing_name order by a.zone, a.pot_number) from public.experiment_assignments a
    where a.revision_id = e.current_revision_id), '{}'::text[]) as pairing_names,
  coalesce((select jsonb_agg(jsonb_build_object('pairing_name', a.pairing_name, 'zone', a.zone, 'pot_number', a.pot_number,
      'pot_id', a.pot_id, 'crop', a.crop, 'treatment', a.treatment, 'block', a.block, 'substrate', a.substrate,
      'target_vwc_percent', a.target_vwc_percent, 'measurement_interval_minutes', a.measurement_interval_minutes,
      'sensor_key_snapshot', a.sensor_key_snapshot, 'valve_key_snapshot', a.valve_key_snapshot,
      'calibration_name_snapshot', a.calibration_name_snapshot) order by a.zone, a.pot_number)
    from public.experiment_assignments a where a.revision_id = e.current_revision_id), '[]'::jsonb) as assignments,
  r.spec as current_spec,
  e.recording_state, e.recording_pauses, e.recording_stopped_at
from public.experiments e
left join public.experiment_revisions r on r.id = e.current_revision_id
where e.status <> 'archived';

create or replace view public.portal_experiment_archive with (security_invoker = true) as
select e.id, e.project_id, e.slug, e.name, e.description, e.mode, e.status, e.watering_state, e.visible_to_roles,
  e.started_at, e.ended_at, e.created_at, e.updated_at, e.current_revision_id, r.version as current_version,
  coalesce((select array_agg(a.pairing_name order by a.zone, a.pot_number) from public.experiment_assignments a
    where a.revision_id = e.current_revision_id), '{}'::text[]) as pairing_names,
  coalesce((select jsonb_agg(jsonb_build_object('pairing_name', a.pairing_name, 'zone', a.zone, 'pot_number', a.pot_number,
      'pot_id', a.pot_id, 'crop', a.crop, 'treatment', a.treatment, 'block', a.block, 'substrate', a.substrate,
      'target_vwc_percent', a.target_vwc_percent, 'measurement_interval_minutes', a.measurement_interval_minutes,
      'sensor_key_snapshot', a.sensor_key_snapshot, 'valve_key_snapshot', a.valve_key_snapshot,
      'calibration_name_snapshot', a.calibration_name_snapshot) order by a.zone, a.pot_number)
    from public.experiment_assignments a where a.revision_id = e.current_revision_id), '[]'::jsonb) as assignments,
  r.spec as current_spec,
  e.recording_state, e.recording_pauses, e.recording_stopped_at
from public.experiments e
left join public.experiment_revisions r on r.id = e.current_revision_id
where e.status = 'archived';
revoke all on public.portal_experiment_catalog, public.portal_experiment_archive from public, anon;
grant select on public.portal_experiment_catalog, public.portal_experiment_archive to authenticated, service_role;

-- Walker studies: the same recording states, plus Complete, Archive and Restore. Walker has no
-- irrigation, so none of this reaches its controller either.
alter table public.walker_portal_experiments
  add column if not exists status text not null default 'active',
  add column if not exists ended_at timestamptz,
  add column if not exists recording_state text not null default 'recording',
  add column if not exists recording_pauses jsonb not null default '[]'::jsonb,
  add column if not exists recording_stopped_at timestamptz;
alter table public.walker_portal_experiments drop constraint if exists walker_portal_experiments_status_check;
alter table public.walker_portal_experiments add constraint walker_portal_experiments_status_check
  check (status in ('active', 'completed', 'archived'));
alter table public.walker_portal_experiments drop constraint if exists walker_portal_experiments_recording_check;
alter table public.walker_portal_experiments add constraint walker_portal_experiments_recording_check
  check (recording_state in ('recording', 'paused', 'stopped') and jsonb_typeof(recording_pauses) = 'array');

create or replace function public.set_walker_study_state(study_id uuid, requested_action text)
returns public.walker_portal_experiments
language plpgsql security definer set search_path = '' as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  caller uuid := auth.uid();
  study public.walker_portal_experiments;
  moment timestamptz := now();
begin
  if caller is null or not public.has_walker_observation_access(project, device, 'observe') then
    raise exception 'Walker study access is required' using errcode = '42501';
  end if;
  if requested_action is null or requested_action not in ('pause', 'resume', 'stop', 'complete', 'archive', 'restore') then
    raise exception 'Unknown study action' using errcode = '22023';
  end if;
  select * into study from public.walker_portal_experiments e
  where e.id = study_id and e.project_id = project and e.device_id = device for update;
  if not found then raise exception 'The study is unavailable'; end if;
  if study.created_by <> caller and not public.has_system_admin_installation_access(project, device, 'observe') then
    raise exception 'Only the study owner or a Walker administrator can change it' using errcode = '42501';
  end if;
  if requested_action = 'pause' and study.status = 'active' and study.recording_state = 'recording' then
    study.recording_state := 'paused';
    study.recording_pauses := study.recording_pauses || jsonb_build_array(jsonb_build_object('from', moment));
  elsif requested_action = 'resume' and study.status = 'active' and study.recording_state = 'paused' then
    study.recording_state := 'recording';
    study.recording_pauses := public.close_recording_pause(study.recording_pauses, moment);
  elsif requested_action in ('stop', 'complete', 'archive') and study.status = 'active' then
    -- Completing or archiving a running study ends its record at the same moment.
    if study.recording_state <> 'stopped' then
      study.recording_stopped_at := public.recording_end(study.recording_pauses, moment);
      study.recording_pauses := public.close_recording_pause(study.recording_pauses, moment);
      study.recording_state := 'stopped';
    elsif requested_action = 'stop' then
      raise exception 'Recording has already stopped';
    end if;
    if requested_action <> 'stop' then
      study.ended_at := moment;
      study.status := case requested_action when 'complete' then 'completed' else 'archived' end;
    end if;
  elsif requested_action = 'archive' and study.status = 'completed' then
    study.status := 'archived';
  elsif requested_action = 'restore' and study.status = 'archived' then
    study.status := 'completed';
  else
    raise exception 'This study is % and cannot %', study.status, requested_action;
  end if;
  update public.walker_portal_experiments e
  set status = study.status, ended_at = study.ended_at, recording_state = study.recording_state,
      recording_pauses = study.recording_pauses, recording_stopped_at = study.recording_stopped_at
  where e.id = study.id returning * into study;
  return study;
end $$;
revoke all on function public.set_walker_study_state(uuid, text) from public, anon;
grant execute on function public.set_walker_study_state(uuid, text) to authenticated, service_role;

-- A completed or archived Walker study is a record: its name, sensors and design cannot be changed.
create or replace function public.keep_finished_walker_study() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status <> 'active' and (new.name is distinct from old.name or new.sensor_ids is distinct from old.sensor_ids
    or new.plan is distinct from old.plan) then
    raise exception 'A completed study is a record and cannot be edited';
  end if;
  return new;
end $$;
drop trigger if exists keep_finished_walker_study on public.walker_portal_experiments;
create trigger keep_finished_walker_study before update on public.walker_portal_experiments
  for each row execute function public.keep_finished_walker_study();
