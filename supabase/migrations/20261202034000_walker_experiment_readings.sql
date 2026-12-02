-- Export original Walker measurements through the same installation grant used for traces.
create function public.walker_export_readings(labels text[], starts_at timestamptz, ends_at timestamptz,
  before_at timestamptz default null, before_id bigint default null)
returns table (id bigint, event_id text, pairing_name text, sensor_key text, raw_value double precision,
  calibrated_value double precision, temperature double precision, electrical_conductivity double precision,
  device_recorded_at timestamptz, server_received_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  pr constant uuid := '33333333-3333-4333-8333-333333333331';
  dev constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
begin
  if not public.has_walker_observation_access(pr,dev,'observe') then raise exception 'Walker access required' using errcode='42501'; end if;
  if ends_at is null or cardinality(labels) > 100 or (before_at is null) <> (before_id is null) then
    raise exception 'Invalid readings range' using errcode='22023';
  end if;
  return query select r.source_reading_id,r.event_id,r.pairing_name,r.sensor_key,r.raw_value,r.calibrated_value,
    r.temperature,r.electrical_conductivity,r.device_recorded_at,r.server_received_at
    from public.walker_live_telemetry_readings r
    where r.project_id=pr and r.device_id=dev and r.pairing_name=any(labels)
      and r.device_recorded_at<=ends_at and (starts_at is null or r.device_recorded_at>=starts_at)
      and (before_at is null or (r.device_recorded_at,r.source_reading_id)<(before_at,before_id))
    order by r.device_recorded_at desc,r.source_reading_id desc limit 1000;
end $$;
revoke all on function public.walker_export_readings(text[],timestamptz,timestamptz,timestamptz,bigint) from public,anon;
grant execute on function public.walker_export_readings(text[],timestamptz,timestamptz,timestamptz,bigint) to authenticated;

-- The four empty bed positions have no probe. The reporting denominator follows the catalog.
do $$
declare
  definition text := pg_get_functiondef('public.walker_live_observation_status(uuid,text)'::regprocedure);
  old_expression text := '''expected_sensor_count'', 100,';
begin
  if strpos(definition,old_expression) = 0 then raise exception 'Unexpected Walker status definition'; end if;
  execute replace(definition,old_expression,'''expected_sensor_count'', evidenced_sensor_count,');
end $$;
