-- Keep acquisition history on the chart after a probe is assigned to a pot.
create or replace function public.machine_probe_history(p uuid,d text,h integer default 6) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select from public.devices v where v.project_id=p and v.id=d) or not(
   p in(select public.member_project_ids()) or public.has_walker_observation_access(p,d,'observe')) then
   raise insufficient_privilege using message='Machine access required';end if;
 if h not in(1,6,24,72) or h is null then raise exception 'Unsupported chart window';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('key',u.sensor_key,'unpaired',u.unpaired,'status',case when u.unpaired then a.outcome end,'attempted',case when u.unpaired then a.attempted_at end,'latest',latest.pt,'points',coalesce(points.pts,'[]'::jsonb)) order by u.sensor_key)
 from (
   select free.project_id,free.device_id,free.sensor_key,true as unpaired from public.machine_unpaired_probes free where free.project_id=p and free.device_id=d
   union all
   select distinct cfg.project_id,cfg.device_id,key.sensor_key,false from public.device_config_state cfg
   cross join lateral jsonb_array_elements(cfg.sensors) sensor
   cross join lateral (select (sensor->>'boardSerialId')||':'||(sensor->>'address') as sensor_key) key
   where cfg.project_id=p and cfg.device_id=d and exists(select from public.machine_probe_samples hist where hist.project_id=p and hist.device_id=d and hist.sensor_key=key.sensor_key)
   and not exists(select from public.machine_unpaired_probes free where free.project_id=p and free.device_id=d and free.sensor_key=key.sensor_key)
 ) u left join public.machine_probe_poll_state a using(project_id,device_id,sensor_key)
 left join lateral(select jsonb_build_array(round(extract(epoch from x.measured_at)*1000)::bigint,x.raw_value,x.calibrated_value,x.curve_name) pt from public.machine_probe_samples x where x.project_id=p and x.device_id=d and x.sensor_key=u.sensor_key order by x.measured_at desc limit 1) latest on true
 left join lateral(select jsonb_agg(jsonb_build_array(round(extract(epoch from x.measured_at)*1000)::bigint,x.raw_value,x.calibrated_value) order by x.measured_at) pts from public.machine_probe_samples x where x.project_id=p and x.device_id=d and x.sensor_key=u.sensor_key and x.measured_at>=now()-make_interval(hours=>h)) points on true
 where u.project_id=p and u.device_id=d),'[]'::jsonb);
end $$;
