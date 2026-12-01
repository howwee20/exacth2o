-- The service role reads scheduled telemetry only through run-scoped functions.
alter function public.rhee_calibration_history(uuid,text[],text[],bigint) security definer;
create function public.rhee_watch_scheduled(rid uuid, since_time timestamptz)
returns table(sensor_key text,raw_value double precision,device_recorded_at timestamptz,server_received_at timestamptz)
language sql stable security definer set search_path = pg_catalog, public as $$
  select s.sensor_key,s.raw_value::float8,s.device_recorded_at,s.server_received_at
  from public.rhee_discovery_runs r join public.sensor_readings s using(project_id,device_id)
  where r.id=rid and r.status='running' and r.progress->>'phase'='monitor'
    and s.sensor_key in (select jsonb_array_elements_text(r.progress->'watch'->'scheduled'))
    and s.device_recorded_at>greatest(since_time, now()-interval '24 hours')
    and s.quality_flags->>'sensor_frame' is distinct from 'sdi12_acknowledgement'
  order by s.device_recorded_at,s.sensor_key limit 1000
$$;
revoke all on function public.rhee_watch_scheduled(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.rhee_watch_scheduled(uuid,timestamptz) to service_role;
