-- A study can be armed before the next cloud telemetry batch arrives.
-- The Pi evaluates each pot from its own current measurement.
do $$
declare
  original text := pg_get_functiondef('public.walker_watering_start_blocker(uuid)'::regprocedure);
  revised text;
begin
  revised := replace(original, $gate$    when exists(select from assigned a where coalesce((
      select r.calibrated_value between 0 and 100
      from public.walker_live_telemetry_readings r
      where r.project_id=w.project_id and r.device_id=w.device_id and r.sensor_key=a.sensor_key_snapshot
        and r.device_recorded_at between now()-interval '15 minutes' and now()+interval '1 minute'
      order by r.device_recorded_at desc,r.id desc limit 1
    ),false) is false) then 'Wait for fresh readings on all assigned probes'
$gate$, '');
  if revised=original then raise exception 'Unexpected Walker watering readiness function'; end if;
  execute revised;
end $$;
