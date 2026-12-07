-- Measurement-only collection. Neither the collector nor its dispatcher writes
-- experiment data, pairing assignments, control commands or controller settings.
create table public.machine_probe_samples(
 project_id uuid not null references public.projects(id) on delete cascade,
 device_id text not null references public.devices(id) on delete cascade,
 sensor_key text not null, measured_at timestamptz not null, raw_value double precision not null check(raw_value>0 and raw_value<'Infinity'::float8),
 calibrated_value double precision, curve_name text, primary key(project_id,device_id,sensor_key,measured_at)
);
create index machine_probe_samples_by_time on public.machine_probe_samples(project_id,device_id,measured_at desc);
alter table public.machine_probe_samples enable row level security;
revoke all on public.machine_probe_samples from public,anon,authenticated,service_role;
grant select on public.machine_probe_samples to authenticated,service_role;
create policy machine_probe_read on public.machine_probe_samples for select to authenticated using(project_id in(select public.member_project_ids()) or public.has_walker_observation_access(project_id,device_id,'observe'));

create table public.machine_probe_poll_state(
 project_id uuid not null references public.projects(id) on delete cascade, device_id text not null references public.devices(id) on delete cascade,
 sensor_key text not null, attempted_at timestamptz not null, outcome text not null,primary key(project_id,device_id,sensor_key)
);
create table public.machine_probe_reader_leases(
 project_id uuid not null references public.projects(id) on delete cascade,device_id text not null references public.devices(id) on delete cascade,
 ticket uuid not null, until_at timestamptz not null, claimed boolean not null default false, primary key(project_id,device_id)
);
alter table public.machine_probe_poll_state enable row level security;
alter table public.machine_probe_reader_leases enable row level security;
revoke all on public.machine_probe_poll_state,public.machine_probe_reader_leases from public,anon,authenticated,service_role;

-- Paired probes retain the controller's regular acquisition, including in a study.
-- De-duplicate by case-sensitive physical address even when two inventory IDs refer to it.
create view public.machine_unpaired_probes as
with s as (
 select m.project_id,m.device_id,m.default_curve,c.calibrations,c.pairings, s->>'boardSerialId'||':'||(s->>'address') as sensor_key,(s->>'id')::bigint as sensor_id
 from public.machine_installations m join public.device_config_state c using(project_id,device_id)
 cross join lateral jsonb_array_elements(c.sensors) s
 where length(s->>'boardSerialId')>0 and length(s->>'address')>0 and (s->>'id') ~ '^[1-9][0-9]{0,9}$'
), paired as (
 select c.project_id,c.device_id,p->>'sensorId' as id,(p->'Sensor'->>'boardSerialId')||':'||(p->'Sensor'->>'address') as key
 from public.device_config_state c cross join lateral jsonb_array_elements(c.pairings) p
)
select distinct on(s.project_id,s.device_id,s.sensor_key) s.project_id,s.device_id,s.sensor_key,s.sensor_id,
 curve->>'name' as curve_name,curve->>'polynomialCoefficientsCommaDelimited' as coefficients
from s left join lateral (select q from jsonb_array_elements(s.calibrations) q where q->>'name'=s.default_curve limit 1) x(curve) on true
where not exists(select from paired p where p.project_id=s.project_id and p.device_id=s.device_id and (p.key=s.sensor_key or p.id=s.sensor_id::text))
order by s.project_id,s.device_id,s.sensor_key,s.sensor_id desc;
revoke all on public.machine_unpaired_probes from public,anon,authenticated,service_role;

create function public.dispatch_machine_probe_reads() returns void language plpgsql security definer set search_path='' as $$
declare job record;
begin
 for job in
 with due as (select distinct p.project_id,p.device_id from public.machine_unpaired_probes p left join public.machine_probe_poll_state s using(project_id,device_id,sensor_key)
 where (s.attempted_at is null or s.attempted_at<=now()-interval '10 minutes') and not exists(select from public.rhee_discovery_runs r where r.project_id=p.project_id and r.device_id=p.device_id and r.status in ('running','applying')))
 insert into public.machine_probe_reader_leases as l(project_id,device_id,ticket,until_at)
 select project_id,device_id,gen_random_uuid(),now()+interval '100 seconds' from due
 on conflict(project_id,device_id) do update set ticket=excluded.ticket,until_at=excluded.until_at,claimed=false where l.until_at<=now()
 returning project_id,device_id,ticket loop
   perform net.http_post(url:='https://zmhdclcjrkntrpynozvo.supabase.co/functions/v1/machine-probe-reader',headers:=jsonb_build_object('Content-Type','application/json','x-reader-ticket',job.ticket::text),
    body:=jsonb_build_object('project',job.project_id,'device',job.device_id),timeout_milliseconds:=105000);
 end loop;
end $$;
revoke all on function public.dispatch_machine_probe_reads() from public,anon,authenticated,service_role;

create function public.claim_machine_probe_reader(p uuid,d text,t uuid) returns boolean language sql security definer set search_path='' as $$
 with claimed as (update public.machine_probe_reader_leases set claimed=true where project_id=p and device_id=d and ticket=t and not claimed and until_at>now() returning 1)
 select exists(select from claimed)
$$;
create function public.next_machine_probe_read(p uuid,d text,t uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare candidate record;
begin
 if not exists(select from public.machine_probe_reader_leases where project_id=p and device_id=d and ticket=t and claimed and until_at>now()) or exists(select from public.rhee_discovery_runs r where r.project_id=p and r.device_id=d and r.status in ('running','applying')) then return null;end if;
 select u.* into candidate from public.machine_unpaired_probes u left join public.machine_probe_poll_state a using(project_id,device_id,sensor_key)
 where u.project_id=p and u.device_id=d and (a.attempted_at is null or a.attempted_at<=now()-interval '10 minutes')
 order by a.attempted_at nulls first,u.sensor_key collate "C" limit 1;
 if not found then return null;end if;
 insert into public.machine_probe_poll_state values(p,d,candidate.sensor_key,now(),'reading') on conflict(project_id,device_id,sensor_key) do update set attempted_at=now(),outcome='reading';
 return to_jsonb(candidate);
end $$;
create function public.finish_machine_probe_read(p uuid,d text,t uuid,k text, stamp timestamptz,raw float8,vwc float8,curve text,result text) returns void language plpgsql security definer set search_path='' as $$
begin
 if not exists(select from public.machine_probe_reader_leases where project_id=p and device_id=d and ticket=t and claimed and until_at>now()) then return;end if;
 if not exists(select from public.machine_unpaired_probes u where u.project_id=p and u.device_id=d and u.sensor_key=k) then return;end if;
 if result='ok' then
   if stamp is null or stamp>clock_timestamp()+interval '5 seconds' or stamp<clock_timestamp()-interval '2 minutes' or raw is null or raw<=0 or raw>='Infinity'::float8 then raise exception 'Invalid probe measurement';end if;
   insert into public.machine_probe_samples values(p,d,k,stamp,raw,vwc,curve) on conflict do nothing;
 end if;
 update public.machine_probe_poll_state set outcome=left(result,80) where project_id=p and device_id=d and sensor_key=k;
end $$;
create function public.release_machine_probe_reader(p uuid,d text,t uuid) returns void language sql security definer set search_path='' as $$
 update public.machine_probe_reader_leases set until_at=now() where project_id=p and device_id=d and ticket=t
$$;
revoke all on function public.claim_machine_probe_reader(uuid,text,uuid),public.next_machine_probe_read(uuid,text,uuid),public.finish_machine_probe_read(uuid,text,uuid,text,timestamptz,float8,float8,text,text),public.release_machine_probe_reader(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.claim_machine_probe_reader(uuid,text,uuid),public.next_machine_probe_read(uuid,text,uuid),public.finish_machine_probe_read(uuid,text,uuid,text,timestamptz,float8,float8,text,text),public.release_machine_probe_reader(uuid,text,uuid) to service_role;
select cron.schedule('collect-unpaired-machine-probes','30 seconds','select public.dispatch_machine_probe_reads()');

-- Only the machine-wide chart requests this data. It cannot enter a study, a
-- watering decision or an AutoPair baseline through this path.
create function public.machine_probe_history(p uuid,d text,h integer default 6) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select from public.devices v where v.project_id=p and v.id=d) or not(
   p in(select public.member_project_ids()) or public.has_walker_observation_access(p,d,'observe')) then
   raise insufficient_privilege using message='Machine access required';end if;
 if h not in(1,6,24,72) or h is null then raise exception 'Unsupported chart window';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('key',u.sensor_key,'status',a.outcome,'attempted',a.attempted_at,'latest',latest.pt,'points',coalesce(points.pts,'[]'::jsonb)) order by u.sensor_key)
 from public.machine_unpaired_probes u left join public.machine_probe_poll_state a using(project_id,device_id,sensor_key)
 left join lateral(select jsonb_build_array(round(extract(epoch from x.measured_at)*1000)::bigint,x.raw_value,x.calibrated_value,x.curve_name) pt from public.machine_probe_samples x where x.project_id=p and x.device_id=d and x.sensor_key=u.sensor_key order by x.measured_at desc limit 1) latest on true
 left join lateral(select jsonb_agg(jsonb_build_array(round(extract(epoch from x.measured_at)*1000)::bigint,x.raw_value,x.calibrated_value) order by x.measured_at) pts from public.machine_probe_samples x where x.project_id=p and x.device_id=d and x.sensor_key=u.sensor_key and x.measured_at>=now()-make_interval(hours=>h)) points on true
 where u.project_id=p and u.device_id=d),'[]'::jsonb);
end $$;
revoke all on function public.machine_probe_history(uuid,text,integer) from public,anon;
grant execute on function public.machine_probe_history(uuid,text,integer) to authenticated;
