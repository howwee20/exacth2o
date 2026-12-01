-- Preserve the measured history through read-only monitor restarts and pairing phase changes.
create table public.rhee_calibration_samples (
  run_id uuid not null references public.rhee_discovery_runs(id) on delete cascade,
  sensor_key text not null,
  sample_ms bigint not null,
  raw double precision not null check (raw > 0 and raw < 'Infinity'::float8),
  captured boolean not null,
  primary key(run_id, sensor_key, sample_ms)
);
alter table public.rhee_calibration_samples enable row level security;
revoke all on public.rhee_calibration_samples from public, anon, authenticated;
grant select, insert on public.rhee_calibration_samples to service_role;

create function public.save_rhee_sample_changes(run_id uuid, samples jsonb, previous jsonb)
returns void language sql set search_path = pg_catalog, public as $$
  insert into public.rhee_calibration_samples(run_id,sensor_key,sample_ms,raw,captured)
  select $1, s.key, coalesce(m->>'c',m->>'t')::bigint, (m->>'raw')::float8, m->>'c' is not null
  from jsonb_each(samples) s cross join lateral jsonb_array_elements(s.value) m
  where s.value is distinct from previous->s.key and (m->>'raw')::float8 > 0
    and coalesce(m->>'c',m->>'t') is not null
  on conflict do nothing
$$;
create function public.record_rhee_calibration_samples() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.progress->'watch'->'samples' is distinct from old.progress->'watch'->'samples' then
    perform public.save_rhee_sample_changes(new.id,new.progress->'watch'->'samples',old.progress->'watch'->'samples');
  end if;
  if new.progress->'baseline' is distinct from old.progress->'baseline' then
    perform public.save_rhee_sample_changes(new.id,new.progress->'baseline',old.progress->'baseline');
  end if;
  if new.progress->'after' is distinct from old.progress->'after' then
    perform public.save_rhee_sample_changes(new.id,new.progress->'after',old.progress->'after');
  end if;
  return new;
end $$;
create trigger record_rhee_samples after update of progress on public.rhee_discovery_runs
  for each row execute function public.record_rhee_calibration_samples();
select public.save_rhee_sample_changes(id, sample_set, null)
from public.rhee_discovery_runs cross join lateral (values
  (progress->'baseline'),(progress->'after'),(progress->'watch'->'samples')) sets(sample_set);
select public.save_rhee_sample_changes(run_id, sample_set, null)
from public.rhee_discovery_traces cross join lateral (values (trace->'before'),(trace->'after')) sets(sample_set);

-- The edge function resolves current inventory and project access before supplying keys.
create function public.rhee_calibration_history(rid uuid, eligible text[], scheduled text[], since_ms bigint)
returns jsonb language sql stable set search_path = pg_catalog, public as $$
  with measurements as (
    select sensor_key, sample_ms, raw, captured, 1 as priority from public.rhee_calibration_samples
    where run_id=rid and sensor_key=any(eligible) and sample_ms >= since_ms
    union all
    select s.sensor_key, floor(extract(epoch from s.device_recorded_at)*1000)::bigint,
      s.raw_value::float8, true, 2 from public.rhee_discovery_runs r
    join public.sensor_readings s using(project_id,device_id)
    where r.id=rid and s.sensor_key=any(scheduled) and s.sensor_key=any(eligible)
      and s.device_recorded_at >= to_timestamp(since_ms/1000.0)
      and s.raw_value>0 and s.raw_value<'Infinity'::float8
  ), unique_samples as (
    select distinct on(sensor_key,sample_ms) * from measurements order by sensor_key,sample_ms,priority
  ), per_sensor as (
    select sensor_key,jsonb_agg(jsonb_build_array(sample_ms,raw,captured::int) order by sample_ms) as samples
    from unique_samples group by sensor_key
  ) select coalesce(jsonb_object_agg(sensor_key,samples),'{}'::jsonb) from per_sensor
$$;
revoke all on function public.save_rhee_sample_changes(uuid,jsonb,jsonb), public.record_rhee_calibration_samples(),
  public.rhee_calibration_history(uuid,text[],text[],bigint) from public, anon, authenticated;
grant execute on function public.save_rhee_sample_changes(uuid,jsonb,jsonb), public.rhee_calibration_history(uuid,text[],text[],bigint) to service_role;
