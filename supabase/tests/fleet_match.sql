-- Fleet match: one reference machine, and only system administrators see what differs from it (rolled back).
begin;
do $test$
declare
  org constant uuid := gen_random_uuid();
  base_project constant uuid := gen_random_uuid();
  same_project constant uuid := gen_random_uuid();
  drift_project constant uuid := gen_random_uuid();
  silent_project constant uuid := gen_random_uuid();
  admin_id constant uuid := gen_random_uuid();
  researcher_id constant uuid := gen_random_uuid();
  other_admin_id constant uuid := gen_random_uuid();
  rows_seen integer;
begin
  -- Rhee is the reference wherever its row exists.
  if exists (select 1 from public.machine_installations where device_id = '3100e37ee3205651fe3dd86dafd4dc0c' and not reference) then
    raise exception 'Rhee is not the reference machine';
  end if;
  if has_function_privilege('anon', 'public.fleet_status()', 'execute')
     or not has_function_privilege('authenticated', 'public.fleet_status()', 'execute') then
    raise exception 'fleet_status privileges are wrong';
  end if;

  -- Synthetic machines only; the real reference steps aside inside this transaction.
  update public.machine_installations set reference = false where reference;
  insert into public.organizations (id, slug, name) values (org, 'fleet-test-' || left(org::text, 8), 'Fleet test');
  insert into public.projects (id, organization_id, slug, name)
  select p, org, 'fleet-test-' || left(p::text, 8), 'Fleet test' from unnest(array[base_project, same_project, drift_project, silent_project]) p;
  insert into public.devices (id, organization_id, project_id, name)
  select 'fleet-test-' || p::text, org, p, 'Fleet test' from unnest(array[base_project, same_project, drift_project, silent_project]) p;
  insert into public.machine_installations
    (project_id, device_id, label, reference, calibration_enabled, pulse_seconds, single_pulse_seconds, default_curve,
     protected_pots, output_limit, reports_address, reader_secret)
  values
    (base_project, 'fleet-test-' || base_project, 'Fleet A reference', true, true, 7, 7, 'curve', '{65,66}', null, false, 'MATT_OWNER_HEALTH'),
    -- Per-machine settings differ here and must not count.
    (same_project, 'fleet-test-' || same_project, 'Fleet B same', false, false, 7, 7, 'curve', '{}', 4, true, null),
    (drift_project, 'fleet-test-' || drift_project, 'Fleet C drift', false, true, 7, 7, 'other curve', '{}', null, false, null),
    (silent_project, 'fleet-test-' || silent_project, 'Fleet D silent', false, true, 7, 7, 'curve', '{}', null, false, null);
  insert into public.device_control_executor_status
    (project_id, device_id, executor_version, dry_run, sync_ready, local_api_reachable)
  values
    (base_project, 'fleet-test-' || base_project, 'exacth2o-control-executor/0.5.0+r1', false, true, true),
    (same_project, 'fleet-test-' || same_project, 'exacth2o-control-executor/0.5.0+r1', false, true, true),
    (drift_project, 'fleet-test-' || drift_project, 'exacth2o-control-executor/0.5.0+r0', false, true, true);

  begin
    update public.machine_installations set pulse_seconds=3 where project_id=drift_project;
    raise exception 'A per-machine AutoPair pulse override was accepted';
  exception when check_violation then null;
  end;

  -- Only one reference may exist.
  begin
    update public.machine_installations set reference = true where project_id = same_project;
    raise exception 'A second reference machine was accepted';
  exception when unique_violation then null;
  end;

  insert into auth.users (id, email) values
    (admin_id, admin_id || '@fleet-test.invalid'), (researcher_id, researcher_id || '@fleet-test.invalid'),
    (other_admin_id, other_admin_id || '@fleet-test.invalid');
  insert into public.portal_access (project_id, user_id, email, role, access_scope) values
    (base_project, admin_id, admin_id || '@fleet-test.invalid', 'admin', 'project'),
    (base_project, researcher_id, researcher_id || '@fleet-test.invalid', 'researcher', 'project'),
    (drift_project, other_admin_id, other_admin_id || '@fleet-test.invalid', 'admin', 'project');

  -- An admin of another machine inherits access to the reference. Test
  -- the authorized state, then remove that grant for the denial below.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',other_admin_id::text,true);
  if (select count(*) from public.fleet_status() f where f.label like 'Fleet %') <> 4 then
    raise exception 'Projected administrator cannot inspect the fleet';
  end if;
  reset role;
  update public.portal_access set role='viewer' where project_id=drift_project and user_id=other_admin_id;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '', true);
  begin
    perform public.fleet_status();
    raise exception 'Signed-out caller read the fleet';
  exception when insufficient_privilege then null;
  end;
  foreach rows_seen in array array[1, 2] loop
    perform set_config('request.jwt.claim.sub', (case rows_seen when 1 then researcher_id else other_admin_id end)::text, true);
    begin
      perform public.fleet_status();
      raise exception 'A non-system administrator read the fleet';
    exception when insufficient_privilege then null;
    end;
  end loop;

  perform set_config('request.jwt.claim.sub', admin_id::text, true);
  select count(*) into rows_seen from public.fleet_status() f where f.label like 'Fleet %';
  if rows_seen <> 4 then raise exception 'Expected 4 synthetic machines, saw %', rows_seen; end if;
  if (select f.label from public.fleet_status() f limit 1) <> 'Fleet A reference' then raise exception 'Reference is not listed first'; end if;
  if (select f.differences from public.fleet_status() f where f.label = 'Fleet A reference') <> '{}'::text[]
     or (select f.differences from public.fleet_status() f where f.label = 'Fleet B same') <> '{}'::text[]
     or (select f.differences from public.fleet_status() f where f.label = 'Fleet C drift') <> array['default_curve', 'release']
     or (select f.differences from public.fleet_status() f where f.label = 'Fleet D silent') <> array['release'] then
    raise exception 'Fleet differences are wrong: %', (select jsonb_agg(f) from public.fleet_status() f where f.label like 'Fleet %');
  end if;
  if (select f.release from public.fleet_status() f where f.label = 'Fleet B same') <> 'exacth2o-control-executor/0.5.0+r1'
     or (select f.reported_at from public.fleet_status() f where f.label = 'Fleet D silent') is not null then
    raise exception 'Fleet versions are wrong';
  end if;
  reset role;
end $test$;
rollback;
