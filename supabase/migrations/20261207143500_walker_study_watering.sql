-- A commissioned Walker study shares its UUID with its standard controller experiment.
-- Reading, study history and physical wiring remain distinct from the controller plan.
create function public.walker_experiment_watering_status(study_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'can_operate', exists(select from public.portal_access role
      where role.user_id=auth.uid() and role.project_id=w.project_id
      and role.access_scope='project' and role.role in ('admin','researcher')),
    'experiment_id', e.id, 'status', e.status, 'watering_state', coalesce(e.watering_state,'off'),
    'planned_targets', coalesce((select jsonb_object_agg(a.pairing_name,a.target_vwc_percent)
      from public.experiment_assignments a where a.revision_id=e.current_revision_id),'{}'::jsonb),
    'targets', coalesce((select jsonb_object_agg(p->>'name',jsonb_build_object(
      'vwc',(p->>'WTCPercentLimit')::double precision,'open_ms',(p->>'ValveOpenTime')::int))
      from public.device_config_state c cross join lateral jsonb_array_elements(c.pairings) p
      join public.experiment_assignments a on a.revision_id=e.current_revision_id
        and a.pairing_name=p->>'name' and a.sensor_key_snapshot=(p->'Sensor'->>'boardSerialId')||':'||(p->'Sensor'->>'address')
      where c.project_id=w.project_id and c.device_id=w.device_id
        and c.config_hash=(select r.config_hash from public.device_runtime_state r
          where r.project_id=w.project_id and r.device_id=w.device_id)
        and a.valve_key_snapshot=(p->'Valve'->>'relayAddress')||':'||(p->'Valve'->>'address')
        and (p->>'WTCPercentLimit')::double precision>0 and (p->>'ValveOpenTime')::int>0
    ),'{}'::jsonb))
  from public.walker_portal_experiments w
  left join public.experiments e on e.id=w.id and e.project_id=w.project_id
  where w.id=study_id and public.has_walker_observation_access(w.project_id,w.device_id,'observe');
$$;
revoke all on function public.walker_experiment_watering_status(uuid) from public,anon;
grant execute on function public.walker_experiment_watering_status(uuid) to authenticated;

-- Existing observed pots must still identify the exact live probe and commissioned outlet.
create function public.walker_watering_start_blocker(study_id uuid)
returns text language sql stable security definer set search_path='' as $$
  with study as (
    select w.*,e.current_revision_id
    from public.walker_portal_experiments w join public.experiments e on e.id=w.id and e.project_id=w.project_id
    where w.id=study_id
  ), assigned as (
    select a.*, m.source_sensor_id
    from study w
    join public.experiment_assignments a on a.revision_id=w.current_revision_id
    left join public.walker_study_probe_matches m on m.study_id=w.id and m.pot_number=a.pot_number
    left join public.walker_observation_sensor_metadata s on s.project_id=w.project_id and s.device_id=w.device_id
      and s.source_sensor_id=m.source_sensor_id and s.sensor_key=a.sensor_key_snapshot
    where s.source_sensor_id is not null
  )
  select case
    when w.status <> 'active' or w.recording_state='stopped' then 'The Walker experiment is no longer recording'
    when not exists (select from public.device_runtime_state r
      join public.device_config_state c on c.project_id=r.project_id and c.device_id=r.device_id and c.config_hash=r.config_hash
      where r.project_id=w.project_id and r.device_id=w.device_id and r.state_fresh_until>now()
        and r.controller_state='RUNNING' and r.raw_status->'valve_lock'->>'checked'='true'
        and r.raw_status->'valve_lock'->>'locked'='false') then 'Check the Walker controller and valve lock'
    when cardinality(w.pending_pot_numbers)<>0 or (select count(*) from assigned)<>cardinality(w.sensor_ids)
      or exists(select from assigned a where not (a.source_sensor_id=any(w.sensor_ids))) then 'Verify the study''s pot and probe matches'
    when exists(select from assigned a where not exists (
      select from public.manual_valve_routes r
      join public.device_config_state c on c.project_id=r.project_id and c.device_id=r.device_id
      cross join lateral jsonb_array_elements(c.pairings) p
      where r.project_id=w.project_id and r.device_id=w.device_id and r.pot_number=a.pot_number and r.status='confirmed'
        and p->>'name'=a.pairing_name
        and (p->'Sensor'->>'boardSerialId')||':'||(p->'Sensor'->>'address')=a.sensor_key_snapshot
        and (p->'Valve'->>'relayAddress')||':'||(p->'Valve'->>'address')=a.valve_key_snapshot
        and lower(lpad(to_hex(r.relay_address),2,'0'))=substring(lower(p->'Valve'->>'relayAddress') from 3)
        and r.channel::text=p->'Valve'->>'address'
        and p->'Calibration'->>'name'=a.calibration_name_snapshot
    )) then 'Verify the Walker outlet, probe and calibration bindings'
    when exists(select from assigned a where coalesce((
      select r.calibrated_value between 0 and 100
      from public.walker_live_telemetry_readings r
      where r.project_id=w.project_id and r.device_id=w.device_id and r.sensor_key=a.sensor_key_snapshot
        and r.device_recorded_at between now()-interval '15 minutes' and now()+interval '1 minute'
      order by r.device_recorded_at desc,r.id desc limit 1
    ),false) is false) then 'Wait for fresh readings on all assigned probes'
    else null end
  from study w;
$$;
revoke all on function public.walker_watering_start_blocker(uuid) from public,anon,authenticated;
grant execute on function public.walker_watering_start_blocker(uuid) to service_role;

do $$
declare def text; patched text;
begin
  -- Legacy controller names are retained so historical readings stay attached to their original probes.
  def:=pg_get_functiondef('public.revise_and_attach_experiment(uuid,uuid,uuid,jsonb,jsonb,timestamptz,text,text,text,text)'::regprocedure);
  patched:=replace(def, $old$    if zone_match is null then
      raise exception 'Pairing % does not use the expected Zone-Pot identity', assignment_name;
    end if;$old$, $new$    if exists (select from public.walker_portal_experiments w where w.id=experiment_record.id and w.project_id=experiment_record.project_id) then
      select array[a.zone::text,a.pot_number::text] into zone_match from public.experiment_assignments a
      where a.revision_id=experiment_record.current_revision_id and a.pairing_name=assignment_name;
    end if;
    if zone_match is null then
      raise exception 'Pairing % does not use the expected pot identity', assignment_name;
    end if;$new$);
  if def=patched then raise exception 'Unexpected experiment revision function'; end if;
  execute patched;

  def:=pg_get_functiondef('public.request_experiment_watering_change(uuid,uuid,uuid,text,jsonb,jsonb,timestamptz,text)'::regprocedure);
  patched:=replace(def, $old$  if study.id is null then raise exception 'Experiment not found'; end if;$old$, $new$  if study.id is null then raise exception 'Experiment not found'; end if;
  if requested_action in ('start_watering','resume') and public.walker_watering_start_blocker(study.id) is not null then
    raise exception '%',public.walker_watering_start_blocker(study.id);
  end if;$new$);
  if def=patched then raise exception 'Unexpected experiment watering function'; end if;
  execute patched;
end $$;

-- Prevent the observation record from ending while a linked controller run still owns valves.
create function public.guard_walker_watering_lifecycle()
returns trigger language plpgsql set search_path='' as $$
begin
  if exists(select from public.experiments e where e.id=old.id and e.project_id=old.project_id
    and (e.watering_state='controller_managed' or e.status='activating'))
    and (new.status is distinct from old.status or new.recording_state='stopped'
      or new.sensor_ids is distinct from old.sensor_ids or new.plan is distinct from old.plan) then
    raise exception 'Stop automatic watering before changing this Walker study';
  end if;
  return new;
end $$;
create trigger guard_walker_watering_lifecycle before update on public.walker_portal_experiments
for each row execute function public.guard_walker_watering_lifecycle();
