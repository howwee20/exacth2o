-- One opt-in per member and project. No automatic enrollments, phone jobs,
-- controller calls or modifications to moisture rules.
create table public.machine_email_state (
  preference_id uuid not null references public.notification_preferences(id) on delete cascade,
  device_id text not null references public.machine_installations(device_id) on delete cascade,
  kind text not null check (kind in ('connection','valve','sensor')),
  faults text[] not null,
  last_job uuid references public.notification_outbox(id) on delete set null,
  primary key(preference_id, device_id, kind)
);
alter table public.machine_email_state enable row level security;
revoke all on public.machine_email_state from public, anon, authenticated;

create or replace function public.set_notification_preference(
  selected_project_id uuid,
  selected_channel text,
  selected_enabled boolean,
  selected_destination text default null,
  selected_event_types text[] default array['monitor_triggered', 'operation_failed']::text[]
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  selected_user_id uuid := auth.uid();
  preference_key uuid;
  normalized_destination text := nullif(lower(trim(selected_destination)), '');
begin
  if selected_user_id is null or not public.has_portal_access(selected_project_id) then
    raise exception 'Portal access is required';
  end if;
  if selected_channel not in ('portal', 'email') then
    raise exception 'Unsupported notification channel';
  end if;
  if selected_channel = 'email' and (
    normalized_destination is null
    or normalized_destination !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  ) then
    raise exception 'A valid email destination is required';
  end if;
  if selected_event_types <@ array['monitor_triggered', 'operation_failed', 'pot_moisture', 'machine_fault']::text[] is not true then
    raise exception 'Unsupported notification event type';
  end if;

  if 'machine_fault' = any(selected_event_types) and (selected_channel <> 'email'
    or (selected_enabled and not exists (
      select 1 from public.portal_access a join auth.users u on u.id = a.user_id
      where a.project_id = selected_project_id and a.user_id = selected_user_id
        and a.access_scope = 'project' and u.email_confirmed_at is not null
        and lower(u.email) = normalized_destination
    ))) then
    raise exception 'Machine alerts require project access and a verified account email';
  end if;

  insert into public.notification_preferences (
    project_id, user_id, channel, destination, enabled, event_types
  ) values (
    selected_project_id,
    selected_user_id,
    selected_channel,
    case when selected_channel = 'email' then normalized_destination else null end,
    selected_enabled,
    selected_event_types
  )
  on conflict (project_id, user_id, channel) do update
  set
    destination = excluded.destination,
    enabled = excluded.enabled,
    event_types = excluded.event_types,
    updated_at = now()
  returning id into preference_key;

  -- A fresh subscription never inherits a queued alert or a recovery.
  if selected_channel = 'email' and
      (not selected_enabled or not ('machine_fault' = any(selected_event_types))) then
    delete from public.machine_email_state where preference_id = preference_key;
  end if;
  return preference_key;
end;
$$;

-- Recheck access and suppress superseded jobs, including after a retry lease.
create or replace function public.email_notification_allowed(notification_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.notification_outbox n
    join public.portal_access a on a.project_id = n.project_id and a.user_id = n.user_id
    where n.id = notification_id and n.channel = 'email'
      and (n.event_type = 'test_email' or exists (
        select 1 from public.notification_preferences p where p.project_id = n.project_id
          and p.user_id = n.user_id and p.channel = 'email' and p.enabled
          and (n.event_type <> 'pot_moisture' or p.updated_at <= n.created_at)
          and lower(n.destination) = lower(p.destination) and n.event_type = any(p.event_types)
      ))
      and (n.event_type <> 'machine_fault' or (a.access_scope = 'project' and exists (
        select 1 from public.machine_email_state s
        join public.notification_preferences p on p.id = s.preference_id
        join public.machine_installations m on m.device_id = s.device_id and m.project_id = p.project_id
        where s.last_job = n.id and p.project_id = n.project_id and p.user_id = n.user_id
      )))
      and (n.event_type <> 'pot_moisture' or exists (
        select 1 from public.moisture_alert_rules r join public.experiments e on e.id = r.experiment_id
        where r.experiment_id = (n.metadata->>'experiment_id')::uuid
          and e.project_id = n.project_id and e.status in ('active','published_sensing')
          and r.enabled and r.updated_at <= n.created_at
          and public.can_receive_moisture_alert(e.id,n.user_id)
      ))
  );
$$;

-- Monitor the same set on each installation. Include commissioned pots even
-- without a study, and recording assignments even without a confirmed valve.
-- Never infer a pot number from the pairing name.
create function public.machine_sensor_gaps(project uuid, device text, member_id uuid)
returns text[] language sql stable set search_path = pg_catalog, pg_temp as $$
  with monitored as (
    select p->>'name' as pairing, (p#>>'{Sensor,boardSerialId}') || ':' || (p#>>'{Sensor,address}') as probe,
      case when p->>'MeasurementInterval' ~ '^[0-9]{1,9}$'
        then (p->>'MeasurementInterval')::numeric / 60000 else 5 end as minutes
    from public.device_config_state c
    cross join lateral jsonb_array_elements(case when jsonb_typeof(c.pairings) = 'array' then c.pairings else '[]' end) p
    join public.manual_valve_routes r on r.project_id = c.project_id and r.device_id = c.device_id
      and r.status = 'confirmed' and (p#>>'{Valve,address}') = r.channel::text
      and lower(p#>>'{Valve,relayAddress}') in ('0x' || to_hex(r.relay_address),r.relay_address::text)
    where c.project_id = project and c.device_id = device
    union all
    select a.pairing_name, a.sensor_key_snapshot,
      coalesce(a.measurement_interval_minutes, a.source_measurement_interval_ms / 60000.0, 5)
    from public.experiments e join public.experiment_assignments a on a.revision_id = e.current_revision_id
    where e.project_id = project and e.status in ('active','published_sensing') and e.recording_state = 'recording'
      and public.can_receive_moisture_alert(e.id, member_id)
      -- Legacy studies belong to a project. Do not attribute them to an arbitrary device.
      and not exists (select 1 from public.machine_installations m where m.project_id = project and m.device_id <> device)
  ), expected as (
    select pairing, probe, greatest(interval '10 minutes', interval '3 minutes' * max(minutes)) as tolerance
    from monitored where pairing <> '' and probe <> '' group by pairing, probe
  )
  select coalesce(array_agg(distinct probe order by probe) filter (where not exists (
    select 1 from public.sensor_readings s
    where s.project_id = project and s.device_id = device and s.pairing_name = x.pairing
      and s.sensor_key = x.probe and s.device_recorded_at between now() - x.tolerance and now()
      and (s.raw_value between 0 and 65535 or s.calibrated_value between 0 and 100)
  )), array[]::text[]) from expected x having count(*) > 0
$$;
revoke all on function public.machine_sensor_gaps(uuid,text,uuid) from public, anon, authenticated;

-- NULL means unknown (no recovery evidence). Empty means checked and healthy.
-- A single digest per changed category keeps a dead reader from generating
-- one message per pot. A superseded pending message fails the dispatch check.
create function public.evaluate_machine_email() returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  m record;
  category text;
  current_faults text[];
  previous public.machine_email_state%rowtype;
  last_status text;
  fresh boolean;
  disconnected boolean;
  title text;
  detail text;
  job uuid;
  recovered boolean;
  stamp text := to_char(now() at time zone 'UTC','YYYY-MM-DD HH24:MI UTC');
begin
  if not pg_try_advisory_xact_lock(hashtext('evaluate_machine_email')) then return; end if;

  for m in
    select i.project_id, i.device_id, i.created_at, regexp_replace(i.label,'[[:cntrl:]]',' ','g') as label,
      p.id as pref, p.user_id, u.email, s.controller_state, s.state_observed_at, s.state_fresh_until,
      s.pi_online, s.raw_status->'valve_lock' as lock
    from public.machine_installations i
    join public.notification_preferences p on p.project_id = i.project_id
    join public.portal_access a on a.project_id = p.project_id and a.user_id = p.user_id
    join auth.users u on u.id = p.user_id
    left join public.device_runtime_state s on s.project_id = i.project_id and s.device_id = i.device_id
    where p.channel = 'email' and p.enabled and 'machine_fault' = any(p.event_types)
      and u.email_confirmed_at is not null and lower(u.email) = lower(p.destination)
      and a.access_scope = 'project'
    for update of p
  loop
    -- Allow a late heartbeat without clearing an existing incident on stale evidence.
    disconnected := m.pi_online is false or coalesce(m.state_observed_at,m.created_at) <= now()-interval '5 minutes';
    fresh := not disconnected and m.state_observed_at is not null and m.state_observed_at <= now()
      and coalesce(m.state_fresh_until > now(),false);
    foreach category in array array['connection','valve','sensor'] loop
      current_faults := '{}';
      if category = 'connection' then
        if disconnected then
          current_faults := array['offline'];
          title := 'Controller connection lost';
          detail := 'Last report ' || coalesce(to_char(m.state_observed_at at time zone 'UTC','YYYY-MM-DD HH24:MI UTC'),'unavailable')
            || '. Check controller power and network access. Current sensor and valve status are unknown.';
        elsif fresh then
          title := 'Controller connection restored';
          detail := 'The controller is reporting again. Check System health for its operating state.';
        else continue;
        end if;
      elsif not fresh then continue;
      elsif category = 'valve' then
        select coalesce(array_agg(distinct concat(coalesce(o->>'relayAddress','?'), '/', coalesce(o->>'address','?'))
              order by concat(coalesce(o->>'relayAddress','?'), '/', coalesce(o->>'address','?'))),'{}')
        into current_faults
        from jsonb_array_elements(case when jsonb_typeof(m.lock->'outlets')='array' then m.lock->'outlets' else '[]' end) o;
        if m.lock->'locked' = 'true'::jsonb then current_faults := array_prepend('controller lock',current_faults); end if;
        if cardinality(current_faults)>0 then
          title := 'Valve fault';
          detail := 'Check valve outputs before watering. Affected outputs or lock: ' || array_to_string(current_faults,', ') || '.';
        elsif m.lock->'checked' = 'true'::jsonb and m.lock->'locked' = 'false'::jsonb
          and (not (m.lock ? 'outlets') or jsonb_typeof(m.lock->'outlets')='array') then
          title := 'Valve fault cleared';
          detail := 'The controller reports no valve locks or outlet faults. Water flow is not measured.';
        else continue;
        end if;
      else
        if upper(m.controller_state) is distinct from 'RUNNING' then continue; end if;
        current_faults := public.machine_sensor_gaps(m.project_id,m.device_id,m.user_id);
        if current_faults is null then continue; end if;
        if cardinality(current_faults)>0 then
          title := 'Sensor readings overdue';
          detail := 'Check the reader and sensor connections. Missing recent readings from '
            || cardinality(current_faults) || ' sensor(s): ' || array_to_string(current_faults,', ') || '.';
        else
          title := 'Sensor readings current';
          detail := 'All currently monitored sensors have recent readings.';
        end if;
      end if;
      select * into previous from public.machine_email_state s
        where s.preference_id=m.pref and s.device_id=m.device_id and s.kind=category;
      recovered := cardinality(current_faults)=0;
      if (not found and recovered) or previous.faults = current_faults then continue; end if;
      select status into last_status from public.notification_outbox where id=previous.last_job;
      job := null;
      if not recovered or last_status in ('delivered','sending') then
        insert into public.notification_outbox(project_id,user_id,event_type,channel,destination,subject,body,metadata)
        values(m.project_id,m.user_id,'machine_fault','email',m.email,
          'ExactH2O · ' || m.label || ' · ' || title,
          m.label || ' · ' || stamp || E'\n' || title || E'\n\n' || left(regexp_replace(detail,'[[:cntrl:]]',' ','g'),7000)
            || E'\n\nhttps://exacth2o.com/portal?view=health&project=' || m.project_id
            || E'\nManage email in Account for this project.',
          jsonb_build_object('device_id',m.device_id,'kind',category,'recovered',recovered))
        returning id into job;
      end if;
      insert into public.machine_email_state(preference_id,device_id,kind,faults,last_job)
        values(m.pref,m.device_id,category,current_faults,job)
        on conflict(preference_id,device_id,kind) do update set faults=excluded.faults,last_job=excluded.last_job;
    end loop;
  end loop;
end $$;
revoke all on function public.evaluate_machine_email() from public, anon, authenticated;
select cron.schedule('machine-fault-email','* * * * *','select public.evaluate_machine_email()');
