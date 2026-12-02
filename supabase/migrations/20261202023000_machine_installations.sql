-- One record per controller. Calibration, Autopair, probe reads and hold-to-water ask this table
-- which machine they are working for, what it allows and how to reach it. Before this, Rhee's
-- identity and limits were constants in code and no other machine could use these features.
--
-- To add a machine: insert its row here, confirm its valve routes (manual_valve_routes), set the
-- Edge Function secrets its row names (<reader_secret>_USER and _PASSWORD, and <hold_secret>),
-- then set calibration_enabled. Until all of that is true the machine is refused everywhere.
--
-- Valve routes stay in manual_valve_routes, which is already keyed by project and device.
-- Credentials are not stored here: reader_secret and hold_secret name Edge Function secrets.
-- Forward-only. Rhee's record matches what the code did before, so Rhee behaves the same.

create table if not exists public.machine_installations (
  project_id uuid not null references public.projects(id) on delete cascade,
  device_id text not null references public.devices(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 60),
  calibration_enabled boolean not null default false,
  disabled_reason text check (disabled_reason is null or char_length(disabled_reason) <= 300),
  -- Addresses a single-pot test may follow, matched against the address after the board serial.
  single_probe_pattern text check (single_probe_pattern is null or char_length(single_probe_pattern) <= 60),
  pulse_seconds integer not null default 3 check (pulse_seconds between 1 and 10),
  single_pulse_seconds integer not null default 10 check (single_pulse_seconds between 1 and 10),
  protected_pots integer[] not null default '{}',
  reader_base_url text check (reader_base_url is null or reader_base_url ~ '^https://'),
  reader_secret text check (reader_secret is null or reader_secret ~ '^[A-Z][A-Z0-9_]{2,60}$'),
  hold_secret text check (hold_secret is null or hold_secret ~ '^[A-Z][A-Z0-9_]{2,60}$'),
  default_curve text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, device_id),
  -- A controller belongs to exactly one machine record.
  unique (device_id)
);

comment on table public.machine_installations is
  'Per-controller calibration settings. Read by Edge Functions with the service role; members see their own machine through those functions.';

alter table public.machine_installations enable row level security;
revoke all on public.machine_installations from public, anon, authenticated;
grant all on public.machine_installations to service_role;

-- Rhee: exactly the behaviour the code had. Pan's pots stay protected here as well as in the map.
insert into public.machine_installations
  (project_id, device_id, label, calibration_enabled, single_probe_pattern, pulse_seconds,
   single_pulse_seconds, protected_pots, reader_secret, hold_secret, default_curve)
select p.id, d.id, 'Rhee', true, '^[A-Z]$', 3, 10,
       array(select generate_series(65, 76)), 'MATT_OWNER_HEALTH', 'EXACTH2O_MANUAL_HOLD_SECRET',
       'matts greenhouse pots'
from public.projects p
join public.devices d on d.project_id = p.id and d.id = '3100e37ee3205651fe3dd86dafd4dc0c'
where p.id = '22222222-2222-4222-8222-222222222222'::uuid
on conflict (project_id, device_id) do nothing;

-- 4 Pot Testbed: its own routes and its own shorter pulses (testbed watering is limited to
-- 5 seconds). Its small controller has no single-probe reader yet, so no reader secret is named:
-- Autopair there stops with "probe access is unavailable" before any water until it has one.
insert into public.machine_installations
  (project_id, device_id, label, calibration_enabled, pulse_seconds, single_pulse_seconds,
   hold_secret)
select p.id, d.id, '4 Pot Testbed', true, 3, 5, 'EXACTH2O_TESTBED_HOLD_SECRET'
from public.projects p
join public.devices d on d.project_id = p.id and d.id = 'a3aff410ae08406cbf6a3545df4c7472'
where p.id = 'ef09cfa5-2efe-49bb-b628-3272300092f7'::uuid
on conflict (project_id, device_id) do nothing;

-- Walker Pi: registered, with calibration off. It records sensors only and has no command
-- executor, probe reader or confirmed valve route. Turning it on is a deliberate later step.
insert into public.machine_installations
  (project_id, device_id, label, calibration_enabled, disabled_reason)
select p.id, d.id, 'Walker Pi', false,
       'Walker Pi records sensors only. Calibration needs the ExactH2O controller service on this Pi and its valve routes confirmed.'
from public.projects p
join public.devices d on d.project_id = p.id and d.id = 'balena:a1c4ace2b367fbee8521f1aff6a6329b'
where p.id = '33333333-3333-4333-8333-333333333331'::uuid
on conflict (project_id, device_id) do nothing;

-- The pulse itself. Same guards as before, plus: the run's own machine must have calibration
-- enabled, the pot must not be protected there, and the pulse length is that machine's.
create or replace function public.pulse_rhee_discovery(run_id uuid, expected_revision integer, pot integer, cmd uuid, expected_valve text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rhee_discovery_runs; m public.machine_installations; outlet public.manual_valve_routes; valve text; seconds integer;
begin
  select * into strict r from public.rhee_discovery_runs where id=run_id for update;
  if r.status<>'running' or r.worker_version<>2 or r.revision<>expected_revision or r.lease_until is null or r.lease_until<=now()
    or r.progress->>'phase' is distinct from 'pulse' or r.progress->>'command' is distinct from cmd::text
    or (r.setup->'pots'->((r.progress->>'potIndex')::int)->>'pot')::int is distinct from pot then raise exception 'This pulse is no longer due'; end if;
  select * into m from public.machine_installations where project_id=r.project_id and device_id=r.device_id;
  if not found or not m.calibration_enabled then raise exception 'Calibration is not enabled on this system'; end if;
  if pot = any(m.protected_pots) then raise exception 'Pot % is protected on this system',pot; end if;
  seconds:=m.pulse_seconds;
  select * into strict outlet from public.manual_valve_routes where project_id=r.project_id and device_id=r.device_id and pot_number=pot and status='confirmed';
  valve:='0x'||to_hex(outlet.relay_address::integer)||':'||outlet.channel::text;
  if expected_valve is distinct from valve then raise exception 'Valve route changed'; end if;
  if exists(select 1 from public.experiments e join public.experiment_assignments a on a.experiment_id=e.id and a.revision_id=e.current_revision_id
    where e.project_id=r.project_id and e.status in ('active','activating','published_sensing','activation_failed') and (a.pot_number=pot or lower(a.valve_key_snapshot)=expected_valve)) then raise exception 'Outlet is reserved by a current experiment'; end if;
  if exists(select 1 from jsonb_array_elements(coalesce(r.progress->'unconfirmed','[]'::jsonb)) u where (u->>'pot')::int=pot)
    and not coalesce(r.progress->'repulse','[]'::jsonb) @> to_jsonb(pot) then raise exception 'Pot % has an unconfirmed pulse and was not chosen for another one',pot; end if;
  if exists(select 1 from public.project_control_commands c where c.project_id=r.project_id and c.device_id=r.device_id and c.command_type='manual_water'
    and c.client_request_id is distinct from cmd and c.payload->'valve_keys' ? valve
    and (c.status='running' or (c.status in ('queued','accepted') and c.expires_at>now()))) then raise exception 'An earlier pulse for this outlet is still open'; end if;
  if r.progress->>'singlePot' is not null then
    if (r.progress->>'singlePot')::int <> pot or r.progress->'queue' is distinct from '[]'::jsonb then
      raise exception 'Single-pot test cannot advance to another outlet';
    end if;
    seconds:=m.single_pulse_seconds;
  end if;
  perform public.enqueue_portal_control_command(r.project_id,r.device_id,'manual_water',jsonb_build_object('valve_keys',jsonb_build_array(valve),'duration_seconds',seconds,'total_valve_seconds',seconds),r.owner_id,now()+interval '45 seconds',true,now(),cmd);
  update public.rhee_discovery_runs set progress=progress||jsonb_build_object('phase','receipt','pulseAt',floor(extract(epoch from now())*1000),'message','Waiting for controller confirmation for pot '||pot) where id=run_id;
end $$;
revoke all on function public.pulse_rhee_discovery(uuid,integer,integer,uuid,text) from public,anon,authenticated;
grant execute on function public.pulse_rhee_discovery(uuid,integer,integer,uuid,text) to service_role;

-- A single-pot test follows the addresses its own machine allows (Rhee: uppercase only).
create or replace function public.start_rhee_single_pot(run_id uuid, expected_revision integer, target_pot integer, eligible_probes jsonb)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
declare r public.rhee_discovery_runs; m public.machine_installations; pos integer;
begin
  select * into strict r from public.rhee_discovery_runs where id=run_id for update;
  if r.status<>'review' or r.revision<>expected_revision or r.worker_version<>2 then raise exception 'Refresh this setup before starting'; end if;
  select * into m from public.machine_installations where project_id=r.project_id and device_id=r.device_id;
  if not found or not m.calibration_enabled then raise exception 'Calibration is not enabled on this system'; end if;
  if target_pot = any(m.protected_pots) then raise exception 'Pot % is protected on this system',target_pot; end if;
  select ord::int-1 into strict pos from jsonb_array_elements(r.setup->'pots') with ordinality p(v,ord) where (v->>'pot')::int=target_pot;
  if exists(select 1 from jsonb_array_elements(coalesce(r.progress->'matches','[]')) x where (x->>'pot')::int=target_pot)
    or exists(select 1 from jsonb_array_elements(coalesce(r.progress->'unconfirmed','[]')) u where (u->>'pot')::int=target_pot)
    then raise exception 'This pot already has a match or an unconfirmed pulse'; end if;
  if jsonb_typeof(eligible_probes) is distinct from 'array' or jsonb_array_length(eligible_probes)=0 or exists(
    select 1 from jsonb_array_elements(eligible_probes) p where (p->>'key') is null or position(':' in p->>'key')=0
      or (m.single_probe_pattern is not null and substring(p->>'key' from '[^:]*$') !~ m.single_probe_pattern)
  ) then raise exception 'Select sensor addresses this system allows for a single-pot test'; end if;
  update public.rhee_discovery_runs set status='running',updated_at=now(),dispatch_after=now(),lease_until=null,dispatch_token=null,revision=revision+1,
    progress=(progress-'openedAt'-'acknowledgedAt'-'archive'-'fill'-'unsure')||jsonb_build_object(
      'singlePot',target_pot,'potIndex',pos,'phase','baseline','queue','[]'::jsonb,'command','','pulseAt',0,'probes',eligible_probes,
      'candidates','[]'::jsonb,'baseline','{}'::jsonb,'after','{}'::jsonb,'cursor',0,'pass',0,'tries',0,'streak',0,'holds',0,'holdUntil',0,
      'unsure',coalesce((select jsonb_agg(p->>'key') from jsonb_array_elements(eligible_probes) p
          where coalesce(r.progress->'candidates','[]'::jsonb) ? (p->>'key')), '[]'::jsonb),
      'baselineRetries',0,'issues','[]'::jsonb,'repulse','[]'::jsonb,
      'message','Reading probes before the single '||m.single_pulse_seconds||'-second pulse.') where id=run_id;
  return true;
end $$;
revoke all on function public.start_rhee_single_pot(uuid,integer,integer,jsonb) from public,anon,authenticated;
grant execute on function public.start_rhee_single_pot(uuid,integer,integer,jsonb) to service_role;

-- A trace saved on stop records the pulse length its own machine used.
create or replace function public.archive_rhee_discovery_trace() returns trigger language plpgsql
set search_path=pg_catalog,public as $$
declare t jsonb:=new.progress->'archive'; oldpot integer; single boolean; secs integer;
begin
  if t is null and old.progress->>'command' is distinct from new.progress->>'command'
     and coalesce((old.progress->>'pulseAt')::bigint,0)>0 and old.progress->'baseline'<>'{}'::jsonb then
    oldpot:=(old.setup->'pots'->((old.progress->>'potIndex')::int)->>'pot')::int;
    if oldpot is not null then
      single:=old.progress->>'singlePot' is not null;
      select case when single then m.single_pulse_seconds else m.pulse_seconds end into secs
        from public.machine_installations m where m.project_id=old.project_id and m.device_id=old.device_id;
      t:=jsonb_strip_nulls(jsonb_build_object('pot',oldpot,'seconds',coalesce(secs,case when single then 10 else 3 end),'single',single,
          'command',old.progress->>'command','before',old.progress->'baseline','after',old.progress->'after',
          'queuedAt',old.progress->'pulseAt','openedAt',old.progress->'openedAt','acknowledgedAt',old.progress->'acknowledgedAt',
          'eligible',(select jsonb_agg(p->'key') from jsonb_array_elements(coalesce(old.progress->'probes','[]'::jsonb)) p),
          'reads',old.progress->'reads','decisions',old.progress->'decisions'));
    end if;
  end if;
  if t is not null and nullif(t->>'command','') is not null then
    insert into public.rhee_discovery_traces(run_id,command_id,pot,trace)
      values(new.id,(t->>'command')::uuid,(t->>'pot')::int,t)
      on conflict(run_id,command_id) do update set trace=excluded.trace,saved_at=now();
  end if;
  if new.progress ? 'archive' then new.progress:=new.progress-'archive'; end if;
  return new;
end $$;
