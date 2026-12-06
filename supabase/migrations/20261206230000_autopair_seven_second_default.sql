-- Default for new installations. Retain commissioned overrides and every controller limit.
alter table public.machine_installations alter column pulse_seconds set default 7,
 alter column single_pulse_seconds set default 7;
-- Walker has the old 10 s setup default and a 7 s controller limit.
-- No route, permission, open run, experiment or hardware command is created here.
update public.machine_installations set pulse_seconds=7, single_pulse_seconds=7, updated_at=now()
where project_id='33333333-3333-4333-8333-333333333331' and device_id='balena:a1c4ace2b367fbee8521f1aff6a6329b'
and not calibration_enabled and pulse_seconds=10 and single_pulse_seconds=10;

-- Field assignments can intentionally differ from a sensor's original installation label.
-- A running Walker study owns its physical pots and probes in both calibration paths.
create function public.autopair_recording_holds(p_project uuid,p_device text)
returns table(pot_number integer,sensor_key text) language sql stable security definer set search_path='' as $$
  with active as (select e.* from public.walker_portal_experiments e
    where e.project_id=p_project and e.device_id=p_device and e.status='active')
  select coalesce(m.pot_number,s.position_number),s.sensor_key from active e
    cross join lateral unnest(e.sensor_ids) as ids(id)
    join public.walker_observation_sensor_metadata s on s.project_id=e.project_id and s.device_id=e.device_id and s.source_sensor_id=ids.id
    left join public.walker_study_probe_matches m on m.study_id=e.id and m.source_sensor_id=ids.id
  union select unnest(e.pending_pot_numbers),null::text from active e
$$;
revoke all on function public.autopair_recording_holds(uuid,text) from public, anon, authenticated;
grant execute on function public.autopair_recording_holds(uuid,text) to service_role;

-- Enqueue and the phase change share a transaction. Rejecting the transition also
-- rolls back the queue insertion if the outlet was claimed after the baseline.
create function public.autopair_check_recording_outlet() returns trigger language plpgsql security definer set search_path='' as $$
declare pot integer := (new.setup->'pots'->((new.progress->>'potIndex')::int)->>'pot')::int;
begin
 if exists (select 1 from public.autopair_recording_holds(new.project_id,new.device_id) h where h.pot_number=pot)
 then raise exception 'Pot % is reserved by a recording study',pot; end if;
 return new;
end $$;
revoke all on function public.autopair_check_recording_outlet() from public, anon, authenticated;
create trigger autopair_check_recording_outlet before update of progress on public.rhee_discovery_runs
for each row when (old.progress->>'phase'='pulse' and new.progress->>'phase'='receipt')
execute function public.autopair_check_recording_outlet();
