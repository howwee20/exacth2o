-- The experiment lifecycle (20261202132000_experiment_watering_lifecycle): every transition and every refusal.
-- Self-contained: it makes its own organization, system, device and people, on ids that belong to no real
-- system, and rolls everything back. No controller command leaves the database: the "controller" here is this
-- test marking queued commands as succeeded.
begin;
create schema wl_test;
create table wl_test.ids(label text primary key, id uuid not null default gen_random_uuid());
insert into wl_test.ids(label) values ('org'), ('project'), ('admin'), ('researcher'), ('other'), ('viewer'), ('outsider'),
  ('study'), ('study_rev'), ('hidden'), ('hidden_rev'), ('sensing'), ('sensing_rev'), ('quiet'), ('quiet_rev'),
  ('walker_a'), ('walker_b');
create table wl_test.memo(label text primary key, value jsonb);
grant usage on schema wl_test to authenticated, service_role;
grant select on wl_test.ids to authenticated, service_role;
grant all on wl_test.memo to authenticated, service_role;

create function wl_test.id(which text) returns uuid language sql stable as $$ select id from wl_test.ids where label = which $$;
create function wl_test.act_as(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', wl_test.id(who), 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', wl_test.id(who)::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
end $$;
create function wl_test.as_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
end $$;
create function wl_test.refused(statement text, expected text) returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlerrm not ilike '%' || expected || '%' then raise exception 'Expected "%", got "%"', expected, sqlerrm; end if;
    return;
  end;
  raise exception 'Expected a refusal (%): %', expected, statement;
end $$;
create function wl_test.must(ok boolean, what text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'FAILED: %', what; end if; end $$;

-- The plan as experiment-builder saves it: every pot, with watering on for the named pots at one target.
create function wl_test.spec(study_name text, study_mode text, pots text[], watered text[], target numeric) returns jsonb language sql as $$
  select jsonb_build_object('name', study_name, 'description', '', 'mode', study_mode, 'start_date', null,
    'visibility_roles', jsonb_build_array('admin', 'researcher'), 'controller_changes_requested', false, 'questions', '[]'::jsonb,
    'assignments', (select jsonb_agg(jsonb_build_object('pairing_name', pot, 'crop', null, 'treatment', null, 'block', null, 'substrate', null,
        'watering_enabled', pot = any(watered), 'target_vwc_percent', case when target is null then null else to_jsonb(target) end,
        'valve_open_seconds', 2, 'measurement_interval_minutes', 10, 'notes', null) order by pot) from unnest(pots) pot))
$$;
-- The controller plan experiment-builder compiles: one bound update while running. Empty when nothing changes.
create function wl_test.plan(pots text[], turn_on boolean, target numeric, was_on boolean, was_target numeric) returns jsonb language sql as $$
  select case when pots = '{}'::text[] then jsonb_build_object('commands', '[]'::jsonb, 'changes', '[]'::jsonb) else jsonb_build_object(
    'changes', jsonb_build_array(jsonb_build_object('pairing_names', to_jsonb(pots), 'watering_enabled', turn_on,
      'target_vwc_percent', case when turn_on then to_jsonb(target) end, 'valve_open_seconds', case when turn_on then 2 end,
      'measurement_interval_minutes', 10,
      'previous', (select jsonb_agg(jsonb_build_object('pairing_name', pot, 'watering_enabled', was_on,
        'target_vwc_percent', case when was_on then to_jsonb(was_target) end, 'valve_open_seconds', 2, 'measurement_interval_minutes', 10)) from unnest(pots) pot))),
    'commands', jsonb_build_array(
      jsonb_build_object('label', 'Update pots', 'command_type', 'bulk_update_pairings', 'confirm', false, 'client_request_id', gen_random_uuid(),
        'payload', jsonb_build_object('pairing_names', to_jsonb(pots), 'measurement_interval_seconds', 600,
          'live_study',true,'study_bindings',(select jsonb_agg(jsonb_build_object('name',pot,'sensor_key','WLBOARD:'||right(pot,1),
          'valve_key','0x20:'||right(pot,1),'calibration_name',null) order by pos) from unnest(pots) with ordinality x(pot,pos)))
          || case when turn_on then jsonb_build_object('target_vwc', target, 'open_time_seconds', 2) else jsonb_build_object('disable_watering', true) end))) end
$$;
create function wl_test.change(study text, action text, reviewed jsonb, plan jsonb, actor text default 'researcher') returns setof record language sql as $$
  select * from public.request_experiment_watering_change(wl_test.id(study), wl_test.id(actor),
    (select current_revision_id from public.experiments where id = wl_test.id(study)), action, reviewed, plan,
    '2026-12-02T12:00:00Z'::timestamptz, 'wl-config-hash')
$$;
-- What create-control-command does for each step of a reviewed plan, in order, then the controller confirming them.
create function wl_test.run_plan(plan uuid) returns integer language plpgsql security definer as $$
declare step record; previous uuid; queued public.project_control_commands; total integer := 0;
begin
  for step in select s.*, p.batch_id, p.experiment_id as study, p.created_by from public.experiment_control_plan_steps s
      join public.experiment_control_plans p on p.id = s.plan_id where s.plan_id = plan order by s.sequence loop
    select * into queued from public.enqueue_portal_control_command_v2(step.project_id, 'wl-test-device', step.command_type, step.payload,
      step.created_by, now() + interval '10 minutes', step.confirm, case when step.confirm then now() end, step.client_request_id,
      previous, step.batch_id, step.study);
    previous := queued.id; total := total + 1;
  end loop;
  for step in select s.command_id from public.experiment_control_plan_steps s where s.plan_id = plan order by s.sequence loop
    update public.project_control_commands set status = 'succeeded', completed_at = now() where id = step.command_id;
  end loop;
  return total;
end $$;
create function wl_test.events(study text, kind text) returns bigint language sql stable as $$
  select count(*) from public.experiment_audit_events where experiment_id = wl_test.id(study) and event_type = kind $$;
-- The same rule the builder uses to lock pots: a pot is taken while a study that holds it is in one of these states.
create function wl_test.reserved(pot text) returns boolean language sql stable as $$
  select exists (select from public.experiments e join public.experiment_assignments a on a.revision_id = e.current_revision_id
    where a.pairing_name = pot and e.status in ('published_sensing', 'activating', 'active', 'activation_failed')) $$;
grant execute on all functions in schema wl_test to authenticated, service_role;

do $fixture$
declare
  project uuid := wl_test.id('project');
  study record;
  pot text;
begin
  insert into public.organizations(id, slug, name) values (wl_test.id('org'), 'wl-test-org', 'Lifecycle test');
  insert into public.projects(id, organization_id, slug, name) values (project, wl_test.id('org'), 'wl-test-system', 'Lifecycle test system');
  insert into public.devices(id, organization_id, project_id, name) values ('wl-test-device', wl_test.id('org'), project, 'Lifecycle test controller');
  insert into auth.users(id, email) select id, label || '@wl-test.invalid' from wl_test.ids
    where label in ('admin', 'researcher', 'other', 'viewer', 'outsider');
  insert into public.portal_access(project_id, user_id, email, role, access_scope)
    select project, id, label || '@wl-test.invalid', case label when 'admin' then 'admin' when 'viewer' then 'viewer' else 'researcher' end, 'project'
    from wl_test.ids where label in ('admin', 'researcher', 'other', 'viewer');
  insert into public.device_control_tokens(project_id, device_id, label, token_hash) values (project, 'wl-test-device', 'test', 'not-a-real-token');
  insert into public.device_config_state(project_id, device_id, pairings, groups, config_hash, updated_at)
    values (project, 'wl-test-device', (select jsonb_agg(jsonb_build_object('name', name, 'WTCPercentLimit', -999999, 'ValveOpenTime', 2000,
        'MeasurementInterval', 600000, 'Sensor', jsonb_build_object('boardSerialId', 'WLBOARD', 'address', right(name, 1)),
        'Valve', jsonb_build_object('relayAddress', '0x20', 'address', right(name, 1))))
      from unnest(array['Zone1-Pot1', 'Zone1-Pot2', 'Zone1-Pot3', 'Zone1-Pot4', 'Bench-Zone1-Pot5']) name), '[]'::jsonb, 'wl-config-hash', '2026-12-02T12:00:00Z');

  insert into public.device_runtime_state(project_id,device_id,controller_state,state_fresh_until,config_hash)
    values(project,'wl-test-device','RUNNING',now()+interval '1 minute','wl-config-hash');
  insert into public.device_control_executor_status(project_id,device_id,executor_version,dry_run,sync_ready,local_api_reachable,observed_at,controller_state)
    values(project,'wl-test-device','exacth2o-control-executor/0.7.0',false,true,true,now(),'RUNNING');

  -- "Calibration Test" has Test in its name on purpose: nothing below may treat it as a practice run.
  for study in select * from (values
      ('study', 'study_rev', 'Calibration Test', 'calibration', array['Zone1-Pot1', 'Zone1-Pot2'], array['admin', 'researcher']),
      ('hidden', 'hidden_rev', 'Admin only', 'controlled', array['Zone1-Pot3'], array['admin']),
      ('sensing', 'sensing_rev', 'Sensing only', 'observation', array['Zone1-Pot4'], array['admin', 'researcher']),
      ('quiet', 'quiet_rev', 'Quiet Test', 'controlled', array['Bench-Zone1-Pot5'], array['admin', 'researcher'])
    ) as s(label, revision, name, mode, pots, roles) loop
    insert into public.experiments(id, project_id, slug, name, mode, status, watering_state, visible_to_roles, created_by, started_at)
      values (wl_test.id(study.label), project, 'wl-' || study.label, study.name, study.mode, 'active', 'off', study.roles, wl_test.id('researcher'), now() - interval '1 day');
    insert into public.experiment_revisions(id, experiment_id, project_id, version, source, spec, created_by)
      values (wl_test.id(study.revision), wl_test.id(study.label), project, 1, 'manual',
        wl_test.spec(study.name, study.mode, study.pots, '{}', null), wl_test.id('researcher'));
    foreach pot in array study.pots loop
      insert into public.experiment_assignments(revision_id, experiment_id, project_id, pairing_name, zone, pot_number, measurement_interval_minutes, sensor_key_snapshot, valve_key_snapshot)
        values (wl_test.id(study.revision), wl_test.id(study.label), project, pot, 1, right(pot, 1)::integer, 10, 'WLBOARD:' || right(pot, 1), '0x20:' || right(pot, 1));
    end loop;
    update public.experiments set current_revision_id = wl_test.id(study.revision) where id = wl_test.id(study.label);
  end loop;
end $fixture$;

-- 1. Only the service path may ask, and only for someone who may change this study.
select wl_test.act_as('researcher');
set local role authenticated;
select wl_test.refused($$select * from wl_test.change('study', 'pause', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', null), wl_test.plan('{}', false, null, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'permission denied');
reset role;
select wl_test.as_service();
set local role service_role;
select wl_test.refused(format($$select * from wl_test.change('study', 'start_watering', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1','Zone1-Pot2'], 30), wl_test.plan(array['Zone1-Pot1','Zone1-Pot2'], true, 30, false, null), %L) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, who), 'Researcher or administrator access is required')
  from unnest(array['outsider', 'viewer']) who;
select wl_test.refused($$select * from wl_test.change('hidden', 'start_watering', wl_test.spec('Admin only', 'controlled', array['Zone1-Pot3'], array['Zone1-Pot3'], 30), wl_test.plan(array['Zone1-Pot3'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Researcher or administrator access is required');
select wl_test.refused($$select * from wl_test.change('study', 'drain', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', null), wl_test.plan('{}', false, null, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Unknown watering action');
-- The pots, the name and the type cannot change through a watering action.
select wl_test.refused($$select * from wl_test.change('study', 'start_watering', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot3'], array['Zone1-Pot1'], 30), wl_test.plan(array['Zone1-Pot1'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Only watering can change here');
select wl_test.refused($$select * from wl_test.change('study', 'start_watering', wl_test.spec('Renamed', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1'], 30), wl_test.plan(array['Zone1-Pot1'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Only watering can change here');
select wl_test.refused($$select * from wl_test.change('study', 'start_watering', wl_test.spec('Calibration Test', 'controlled', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1'], 30), wl_test.plan(array['Zone1-Pot1'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Only watering can change here');
-- Refusals that depend on the study's real state.
select wl_test.refused($$select * from wl_test.change('study', 'start_watering', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', null), wl_test.plan('{}', false, null, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Set a target before watering');
select wl_test.refused($$select * from wl_test.change('sensing', 'start_watering', wl_test.spec('Sensing only', 'observation', array['Zone1-Pot4'], array['Zone1-Pot4'], 30), wl_test.plan(array['Zone1-Pot4'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'A sensing-only experiment cannot water');
select wl_test.refused($$select * from wl_test.change('study', 'stop_watering', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', null), wl_test.plan('{}', false, null, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Watering is already off');
select wl_test.refused($$select * from wl_test.change('study', 'pause', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', null), wl_test.plan('{}', false, null, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Watering is off');
select wl_test.refused($$select * from wl_test.change('study', 'resume', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1'], 30), wl_test.plan(array['Zone1-Pot1'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Watering is not paused');
-- Pause, Stop and Stop watering can never carry a command that waters.
select wl_test.refused(format($$select * from wl_test.change('study', %L, wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', null), wl_test.plan(array['Zone1-Pot1'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, action), 'This action can only turn watering off')
  from unnest(array['pause', 'stop', 'stop_watering']) action;
select wl_test.refused(format($$select * from wl_test.change('study', %L, wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1'], 30), wl_test.plan('{}', false, null, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, action), 'This action can only turn watering off')
  from unnest(array['pause', 'stop', 'stop_watering']) action;
reset role;
select wl_test.must((select count(*) from public.experiment_control_plans where project_id = wl_test.id('project')) = 0
  and (select count(*) from public.project_control_commands where project_id = wl_test.id('project')) = 0
  and (select count(*) from public.experiment_audit_events where project_id = wl_test.id('project')) = 0
  and (select count(*) from public.experiment_revisions where project_id = wl_test.id('project')) = 4,
  'a refused request left a plan, a command, an event or a revision behind');

-- 2. A save that changes nothing records no watering request.
select wl_test.as_service();
set local role service_role;
select * from public.revise_and_attach_experiment(wl_test.id('study'), wl_test.id('researcher'), wl_test.id('study_rev'),
  wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', null), wl_test.plan('{}', false, null, false, null),
  '2026-12-02T12:00:00Z', 'wl-config-hash');
reset role;
select wl_test.must(wl_test.events('study', 'revision_created') = 1 and wl_test.events('study', 'activation_requested') = 0
  and wl_test.events('study', 'activation_succeeded') = 0
  and (select count(*) from public.experiment_control_plan_steps where project_id = wl_test.id('project')) = 0
  and (select count(*) from public.project_control_commands where project_id = wl_test.id('project')) = 0
  and (select watering_state = 'off' and status = 'active' from public.experiments where id = wl_test.id('study')),
  'a zero-change save recorded a watering request');

-- 3. Start automatic watering on a study named "... Test": a reviewed plan, and nothing queued by the database itself.
select wl_test.as_service();
set local role service_role;
insert into wl_test.memo select 'start', to_jsonb(r) from wl_test.change('study', 'start_watering',
  wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1','Zone1-Pot2'], 30),
  wl_test.plan(array['Zone1-Pot1','Zone1-Pot2'], true, 30, false, null))
  as r(experiment_id uuid, experiment_slug text, plan_id uuid, batch_id uuid, command_count integer, watering_changed boolean, recording_state text);
reset role;
select wl_test.must((select (value->>'command_count')::integer = 1 and (value->>'watering_changed')::boolean and value->>'recording_state' = 'recording' from wl_test.memo where label = 'start')
  and (select status = 'prepared' and expected_step_count = 1 and final_watering_state = 'controller_managed' from public.experiment_control_plans where id = (select (value->>'plan_id')::uuid from wl_test.memo where label = 'start'))
  and (select count(*) from public.project_control_commands where project_id = wl_test.id('project')) = 0
  and wl_test.events('study', 'watering_started') = 1 and wl_test.events('study', 'activation_requested') = 1
  and (select details->>'final_watering_state' = 'controller_managed' and details->>'command_count' = '1' from public.experiment_audit_events where experiment_id = wl_test.id('study') and event_type = 'activation_requested')
  and (select status = 'activating' and watering_state = 'off' and watering_paused_at is null from public.experiments where id = wl_test.id('study'))
  -- New targets are a new plan version.
  and (select max(version) from public.experiment_revisions where experiment_id = wl_test.id('study')) = 3
  and (select bool_and(target_vwc_percent = 30) from public.experiment_assignments a join public.experiments e on e.current_revision_id = a.revision_id where e.id = wl_test.id('study')),
  'start watering did not create exactly one reviewed plan');
-- While that plan is open, nothing else may start.
select wl_test.as_service();
set local role service_role;
select wl_test.refused($$select * from wl_test.change('study', 'stop_watering', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', 30), wl_test.plan(array['Zone1-Pot1','Zone1-Pot2'], false, null, true, 30)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'This experiment changed');
-- A command that is not a step of the reviewed plan cannot be queued for it.
select wl_test.refused(format($$select * from public.enqueue_portal_control_command_v2(%L, 'wl-test-device', 'bulk_update_pairings',
  '{"pairing_names":["Zone1-Pot1"],"target_vwc":80,"open_time_seconds":120,"measurement_interval_seconds":600}'::jsonb, %L, now() + interval '10 minutes', false, null, gen_random_uuid(), null, %L, %L)$$,
  wl_test.id('project'), wl_test.id('researcher'), (select value->>'batch_id' from wl_test.memo where label = 'start'), wl_test.id('study')), 'does not match the reviewed plan');
select wl_test.must(wl_test.run_plan((select (value->>'plan_id')::uuid from wl_test.memo where label = 'start')) = 1, 'the reviewed plan did not queue the single change');
reset role;
select wl_test.must((select status = 'active' and watering_state = 'controller_managed' from public.experiments where id = wl_test.id('study'))
  and wl_test.events('study', 'activation_succeeded') = 1
  and (select count(*) from public.project_control_commands where experiment_id = wl_test.id('study')) = 1,
  'the confirmed plan did not turn watering on');
select wl_test.as_service();
set local role service_role;
select wl_test.refused($$select * from wl_test.change('study', 'start_watering', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1','Zone1-Pot2'], 30), wl_test.plan('{}', false, null, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Watering is already on');
-- Completing is refused while watering is on.
reset role;
select wl_test.act_as('researcher');
set local role authenticated;
select wl_test.refused(format('select * from public.complete_assistant_experiment(%L, %L)', wl_test.id('project'), wl_test.id('study')), 'Turn watering off');
reset role;

-- 4. Pause: watering off through a plan, recording untouched, and what was on is kept for Resume.
select wl_test.as_service();
set local role service_role;
insert into wl_test.memo select 'pause', to_jsonb(r) from wl_test.change('study', 'pause',
  wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', 30),
  wl_test.plan(array['Zone1-Pot1','Zone1-Pot2'], false, null, true, 30))
  as r(experiment_id uuid, experiment_slug text, plan_id uuid, batch_id uuid, command_count integer, watering_changed boolean, recording_state text);
select wl_test.must(wl_test.run_plan((select (value->>'plan_id')::uuid from wl_test.memo where label = 'pause')) = 1, 'pause did not queue its plan');
reset role;
select wl_test.must((select status = 'active' and watering_state = 'off' and recording_state = 'recording' and recording_pauses = '[]'::jsonb
      and watering_paused_at is not null and jsonb_array_length(watering_paused_policy) = 2
      and watering_paused_policy->0->>'pairing_name' = 'Zone1-Pot1' and (watering_paused_policy->0->>'target_vwc_percent')::numeric = 30
    from public.experiments where id = wl_test.id('study'))
  and wl_test.events('study', 'paused') = 1 and wl_test.events('study', 'activation_requested') = 2
  and wl_test.events('study', 'recording_paused') = 0
  -- Pausing is not a new plan version, and the pots stay reserved.
  and (select max(version) from public.experiment_revisions where experiment_id = wl_test.id('study')) = 3
  and wl_test.reserved('Zone1-Pot1'),
  'pause did not suspend watering while recording continued');
-- Resume restores exactly what Pause kept, nothing else.
select wl_test.as_service();
set local role service_role;
select wl_test.refused($$select * from wl_test.change('study', 'resume', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1','Zone1-Pot2'], 55), wl_test.plan(array['Zone1-Pot1','Zone1-Pot2'], true, 55, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Resume restores the paused watering only');
select wl_test.refused($$select * from wl_test.change('study', 'resume', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1'], 30), wl_test.plan(array['Zone1-Pot1'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'Resume restores the paused watering only');
insert into wl_test.memo select 'resume', to_jsonb(r) from wl_test.change('study', 'resume',
  wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1','Zone1-Pot2'], 30),
  wl_test.plan(array['Zone1-Pot1','Zone1-Pot2'], true, 30, false, null))
  as r(experiment_id uuid, experiment_slug text, plan_id uuid, batch_id uuid, command_count integer, watering_changed boolean, recording_state text);
select wl_test.must(wl_test.run_plan((select (value->>'plan_id')::uuid from wl_test.memo where label = 'resume')) = 1, 'resume did not queue its plan');
reset role;
select wl_test.must((select status = 'active' and watering_state = 'controller_managed' and watering_paused_at is null and watering_paused_policy is null
    from public.experiments where id = wl_test.id('study'))
  and wl_test.events('study', 'resumed') = 1
  and (select max(version) from public.experiment_revisions where experiment_id = wl_test.id('study')) = 3
  and public.experiment_watering_policy((select r.spec from public.experiment_revisions r join public.experiments e on e.current_revision_id = r.id where e.id = wl_test.id('study')))
    = '[{"pairing_name":"Zone1-Pot1","target_vwc_percent":30,"valve_open_seconds":2},{"pairing_name":"Zone1-Pot2","target_vwc_percent":30,"valve_open_seconds":2}]'::jsonb,
  'resume did not restore the paused watering');

-- 5. Recording-only Pause is a different thing: it changes no watering and makes no plan.
select wl_test.act_as('researcher');
set local role authenticated;
select * from public.set_experiment_recording(wl_test.id('project'), wl_test.id('study'), 'pause');
reset role;
select wl_test.must((select recording_state = 'paused' and watering_state = 'controller_managed' and watering_paused_at is null from public.experiments where id = wl_test.id('study'))
  and (select count(*) from public.experiment_control_plans where experiment_id = wl_test.id('study')) = 4,
  'pausing recording touched watering');

-- 6. Stop: watering off through a plan, and recording ends (at the open recording pause).
select wl_test.as_service();
set local role service_role;
insert into wl_test.memo select 'stop', to_jsonb(r) from wl_test.change('study', 'stop',
  wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', 30),
  wl_test.plan(array['Zone1-Pot1','Zone1-Pot2'], false, null, true, 30))
  as r(experiment_id uuid, experiment_slug text, plan_id uuid, batch_id uuid, command_count integer, watering_changed boolean, recording_state text);
select wl_test.must(wl_test.run_plan((select (value->>'plan_id')::uuid from wl_test.memo where label = 'stop')) = 1, 'stop did not queue its plan');
select wl_test.refused($$select * from wl_test.change('study', 'stop', wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], '{}', 30), wl_test.plan('{}', false, null, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, 'already stopped');
reset role;
select wl_test.must((select value->>'recording_state' = 'stopped' from wl_test.memo where label = 'stop')
  and (select status = 'active' and watering_state = 'off' and recording_state = 'stopped' and watering_paused_at is null
      and recording_stopped_at = (recording_pauses->0->>'from')::timestamptz and recording_pauses->0->>'to' is not null
    from public.experiments where id = wl_test.id('study'))
  and wl_test.events('study', 'stopped') = 1
  and (select details->>'recording_stopped' = 'true' and details->>'watering_after' = 'off' from public.experiment_audit_events where experiment_id = wl_test.id('study') and event_type = 'stopped')
  -- Stopped is not completed: the pots are still this study's.
  and wl_test.reserved('Zone1-Pot1') and wl_test.reserved('Zone1-Pot2'),
  'stop did not end watering and recording');

-- Stop on a study that is not watering sends nothing and still ends recording. Its pot name carries a prefix.
select wl_test.as_service();
set local role service_role;
select * from wl_test.change('quiet', 'stop', wl_test.spec('Quiet Test', 'controlled', array['Bench-Zone1-Pot5'], '{}', null), wl_test.plan('{}', false, null, false, null))
  as r(experiment_id uuid, experiment_slug text, plan_id uuid, batch_id uuid, command_count integer, watering_changed boolean, recording_state text);
reset role;
select wl_test.must((select recording_state = 'stopped' and watering_state = 'off' from public.experiments where id = wl_test.id('quiet'))
  and (select count(*) from public.experiment_control_plans where experiment_id = wl_test.id('quiet')) = 0
  and wl_test.events('quiet', 'activation_requested') = 0 and wl_test.events('quiet', 'stopped') = 1
  and (select details->>'command_count' = '0' and details->>'watering_changed' = 'false' from public.experiment_audit_events where experiment_id = wl_test.id('quiet') and event_type = 'stopped'),
  'stopping a study that was not watering recorded a watering request');

-- 7. Complete freezes the record and releases the pots.
select wl_test.act_as('researcher');
set local role authenticated;
select * from public.complete_assistant_experiment(wl_test.id('project'), wl_test.id('study'));
reset role;
insert into wl_test.memo select 'completed', to_jsonb(e) from public.experiments e where e.id = wl_test.id('study');
select wl_test.must((select status = 'completed' and ended_at is not null and recording_state = 'stopped' and watering_state = 'off' from public.experiments where id = wl_test.id('study'))
  and (select recording_stopped_at = (recording_pauses->0->>'from')::timestamptz from public.experiments where id = wl_test.id('study'))
  and not wl_test.reserved('Zone1-Pot1') and not wl_test.reserved('Zone1-Pot2'),
  'complete did not freeze the record and release its pots');
select wl_test.refused(format('update public.experiments set name = %L where id = %L', 'Edited', wl_test.id('study')), 'cannot be edited');
select wl_test.as_service();
set local role service_role;
select wl_test.refused(format($$select * from wl_test.change('study', %L, wl_test.spec('Calibration Test', 'calibration', array['Zone1-Pot1','Zone1-Pot2'], array['Zone1-Pot1','Zone1-Pot2'], 30), wl_test.plan(array['Zone1-Pot1','Zone1-Pot2'], true, 30, false, null)) as r(a uuid, b text, c uuid, d uuid, e integer, f boolean, g text)$$, action), 'A completed experiment is a record')
  from unnest(array['start_watering', 'resume', 'pause', 'stop', 'stop_watering']) action;
reset role;
select wl_test.act_as('researcher');
set local role authenticated;
select wl_test.refused(format('select * from public.restore_assistant_experiment(%L, %L)', wl_test.id('project'), wl_test.id('study')), 'Only an archived experiment can be restored');
select wl_test.refused(format('select * from public.set_experiment_recording(%L, %L, %L)', wl_test.id('project'), wl_test.id('study'), 'resume'), 'A completed experiment is a record');
reset role;
-- Completing a study that is still recording ends its record at that moment.
select wl_test.act_as('researcher');
set local role authenticated;
select * from public.set_experiment_recording(wl_test.id('project'), wl_test.id('sensing'), 'pause');
select * from public.complete_assistant_experiment(wl_test.id('project'), wl_test.id('sensing'));
reset role;
select wl_test.must((select status = 'completed' and recording_state = 'stopped' and recording_stopped_at = (recording_pauses->0->>'from')::timestamptz
    and recording_pauses->0->>'to' is not null from public.experiments where id = wl_test.id('sensing')), 'completing did not end the recording');

-- 8. Archive (as experiment-builder does it), then Restore: completed history, same completion time, pots stay free, no watering.
update public.experiments set status = 'archived', ended_at = coalesce(ended_at, now()), updated_at = now() where id = wl_test.id('study');
select wl_test.must(not exists (select from public.portal_experiment_catalog where id = wl_test.id('study'))
  and exists (select from public.portal_experiment_archive where id = wl_test.id('study')), 'the archived study is not in the archive');
select wl_test.act_as('other');
set local role authenticated;
select wl_test.refused(format('select * from public.restore_assistant_experiment(%L, %L)', wl_test.id('project'), wl_test.id('study')), 'Only the creator or an administrator');
-- Any researcher of the system can still find the archived and the completed record.
select wl_test.must((select count(*) from public.portal_experiment_lifecycle where project_id = wl_test.id('project') and status in ('completed', 'archived')) = 2
  and (select pot_count = 2 and status = 'archived' from public.portal_experiment_lifecycle where id = wl_test.id('study'))
  and not exists (select from public.portal_experiment_lifecycle where id = wl_test.id('hidden')), 'a researcher cannot list the system''s finished studies');
reset role;
select wl_test.act_as('outsider');
set local role authenticated;
select wl_test.refused(format('select * from public.restore_assistant_experiment(%L, %L)', wl_test.id('project'), wl_test.id('study')), 'Researcher or administrator access is required');
select wl_test.must((select count(*) from public.portal_experiment_lifecycle where project_id = wl_test.id('project')) = 0, 'an outsider can list studies');
reset role;
select wl_test.act_as('researcher');
set local role authenticated;
select wl_test.must((select experiment_status = 'completed' from public.restore_assistant_experiment(wl_test.id('project'), wl_test.id('study'))), 'restore did not report completed');
reset role;
select wl_test.must((select e.status = 'completed' and e.watering_state = 'off' and e.recording_state = 'stopped'
      and e.ended_at = (m.value->>'ended_at')::timestamptz and e.recording_stopped_at = (m.value->>'recording_stopped_at')::timestamptz
      and e.current_revision_id = (m.value->>'current_revision_id')::uuid and e.watering_paused_at is null
    from public.experiments e, wl_test.memo m where e.id = wl_test.id('study') and m.label = 'completed')
  and not wl_test.reserved('Zone1-Pot1') and not wl_test.reserved('Zone1-Pot2')
  and exists (select from public.portal_experiment_catalog where id = wl_test.id('study'))
  and (select details->>'status' = 'completed' and details->>'irrigation_changed' = 'false' from public.experiment_audit_events where experiment_id = wl_test.id('study') and event_type = 'restored')
  -- Restoring asked the controller for nothing: the same plans (the zero-change save, start, pause, resume, stop)
  -- and the same twelve commands as before.
  and (select count(*) from public.experiment_control_plans where experiment_id = wl_test.id('study')) = 5
  and (select count(*) from public.project_control_commands where experiment_id = wl_test.id('study')) = 4
  and wl_test.events('study', 'activation_requested') = 4,
  'restore did not return the study to completed history untouched');
-- The released pots can be taken by a new study, and restoring again changes nothing.
select wl_test.act_as('researcher');
set local role authenticated;
select wl_test.refused(format('select * from public.restore_assistant_experiment(%L, %L)', wl_test.id('project'), wl_test.id('study')), 'Only an archived experiment can be restored');
reset role;

-- 9. Walker has no valves: its study states are recording and record-keeping only, and never reach a controller.
do $walker$
declare
  walker constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  other_before public.walker_portal_experiments;
  study public.walker_portal_experiments;
  completed_at timestamptz;
  commands bigint;
  action text;
begin
  insert into public.walker_researcher_access(user_id) values (wl_test.id('researcher'));
  -- Two studies on the same probes.
  insert into public.walker_portal_experiments(id, name, sensor_ids, created_by)
    values (wl_test.id('walker_a'), 'Walker shared A', array[1, 2, 96], wl_test.id('researcher')),
           (wl_test.id('walker_b'), 'Walker shared B', array[2, 96], wl_test.id('researcher'));
  select * into other_before from public.walker_portal_experiments where id = wl_test.id('walker_b');
  select count(*) into commands from public.project_control_commands;
  perform wl_test.act_as('researcher');
  set local role authenticated;
  foreach action in array array['pause', 'resume', 'stop', 'complete', 'archive'] loop
    study := public.set_walker_study_state(wl_test.id('walker_a'), action);
    if action = 'complete' then completed_at := study.ended_at; end if;
  end loop;
  if study.status <> 'archived' or study.ended_at is distinct from completed_at then raise exception 'FAILED: Walker archive changed the completion time'; end if;
  study := public.set_walker_study_state(wl_test.id('walker_a'), 'restore');
  if study.status <> 'completed' or study.ended_at is distinct from completed_at or study.recording_state <> 'stopped' then
    raise exception 'FAILED: Walker restore did not return a completed, read-only record';
  end if;
  foreach action in array array['pause', 'resume', 'stop', 'complete', 'restore'] loop
    begin
      perform public.set_walker_study_state(wl_test.id('walker_a'), action);
      raise exception 'FAILED: a completed Walker study accepted %', action;
    exception when raise_exception then
      if sqlerrm like 'FAILED:%' then raise; end if;
    end;
  end loop;
  reset role;
  begin
    update public.walker_portal_experiments set name = 'Edited' where id = wl_test.id('walker_a');
    raise exception 'FAILED: a restored Walker study could be edited';
  exception when raise_exception then
    if sqlerrm like 'FAILED:%' then raise; end if;
  end;
  if (select w from public.walker_portal_experiments w where w.id = wl_test.id('walker_b')) is distinct from other_before then
    raise exception 'FAILED: another study on the same Walker probes changed';
  end if;
  if (select count(*) from public.project_control_commands) <> commands
     or exists (select from public.project_control_commands where project_id = walker)
     or exists (select from public.experiment_control_plans where project_id = walker) then
    raise exception 'FAILED: a Walker study action reached a controller';
  end if;
end $walker$;

select 'experiment_watering_lifecycle: all checks passed' as result;
rollback;
