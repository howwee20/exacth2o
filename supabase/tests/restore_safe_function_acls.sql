-- Wire into scripts/verify-database-baseline.sh after the existing psql -f lines, e.g.
--   psql "$db_url" -v ON_ERROR_STOP=1 -f "$repo_root/supabase/tests/restore_safe_function_acls.sql" >/dev/null
--
-- Purpose: the disposable restore (baseline + newer migrations on a stock local Supabase)
-- must expose exactly the reviewed SECURITY DEFINER surface. Without 20261103040004_restore_safe_function_acls this test fails in
-- the restore because anon/authenticated inherit EXECUTE from stock default privileges
-- (47 baseline functions; 4 of them have no internal role check). It assumes fixes 01 and 03
-- (03 removes PUBLIC/anon EXECUTE from is_project_member and the staff-name helpers).
-- New SECURITY DEFINER RPCs must be added to the allowlists deliberately.
-- Runs in one transaction and rolls back.
begin;

do $$
declare
  -- Token-authenticated controller RPCs are the only SECURITY DEFINER entry points for anon.
  anon_allowed text[] := array[
    'device_claim_control_command(text, text)',
    'device_complete_control_command(text, uuid, text, jsonb, text)',
    'device_ingest(text, jsonb)',
    'device_publish_configuration(text, jsonb)', -- Scoped ingestion token; verified by device_push_configuration.sql.
    'device_quarantine_control_command(text, uuid, text)',
    'device_renew_control_command_lease(text, uuid)',
    'device_report_control_executor_status(text, text, boolean, boolean, boolean, boolean, text, text)'
  ];
  -- Reviewed signed-in surface (each body checks auth.uid() / membership / token itself).
  scoped_rpcs text[] := array[
    -- Sales roster required. See crm_prospects_grants.sql for authorized and cross-project calls.
    'crm_grant_options(uuid, text)',
    'crm_grant_page(uuid, text, text, boolean, integer)',
    'crm_prospect_detail(uuid, text)',
    'crm_prospect_lead(uuid, text, integer, uuid, jsonb)',
    'crm_prospect_page(uuid, text, text, text, integer)',
    'crm_review_prospect(uuid, text, integer, text, text)',
    'crm_save_proposal(uuid, uuid, integer, jsonb)',
    -- Project membership or Walker observation for history. Identity edits require a project operator.
    'machine_probe_history(uuid, text, integer)',
    'set_machine_identity(uuid, text, text)',
    -- Observation and watering administration have separate checks.
    'has_walker_observation_access(uuid, text, text)',
    'walker_experiment_pot_reservations()',
    'walker_experiment_watering_status(uuid)',
    'walker_water_rule_catalog()',
    'walker_water_rules_admin()'
  ];
  authenticated_allowed text[] := anon_allowed || scoped_rpcs || array[
    'chamber_schedule_delete(uuid, integer)',
    'chamber_schedule_overview()',
    'chamber_schedule_pause(uuid)',
    'chamber_schedule_resume(uuid, integer)',
    'chamber_schedule_save(uuid, jsonb)',
    'claim_commissioning_run(uuid, text, text, uuid, integer, integer)',
    'complete_assistant_experiment(uuid, uuid)',
    'confirm_autocalibration_delivery(uuid, text, text, text[], text)',
    'create_walker_portal_experiment(text, integer[], uuid)',
    'current_portal_role(uuid)',
    'delete_quote_request(uuid, uuid)',
    'crm_import_leads(uuid, uuid, jsonb)', -- Sales roster required inside; one transaction, replay-safe. Tested by crm_pipeline.sql.
    'crm_pipeline_summary(uuid, date)', -- Sales roster required inside; counts for one project only.
    'crm_resolve_intake(uuid, uuid, uuid, text, uuid)', -- Sales roster required inside; the request and the lead must be in the same project.
    'crm_staff(uuid)', -- Sales roster required inside; returns roster names for that project only.
    'crm_write_lead(uuid, uuid, text, uuid, integer, jsonb)', -- Sales roster required inside; refuses a stale version and a repeated request id.
    'edge_usage_budget()',
    'experiment_moisture_alerts(uuid)', -- Account and experiment visibility checked inside.
    'gas_mixer_native_status(uuid, text)',
    'gas_mixer_remote_status(uuid, text)',
    'has_gas_mixer_module_access(uuid, text, text)',
    'has_gas_mixer_native_access(uuid, text, text)',
    'has_portal_access(uuid)',
    'has_portal_project_role(uuid, text[])',
    'has_rd_system_admin_access(uuid)',
    'has_system_admin_installation_access(uuid, text, text)',
    'is_portal_admin(uuid)',
    'is_project_member(uuid)',
    'is_sales_support_staff(uuid)',
    'lighting_native_status(uuid, text)',
    'member_organization_ids()',
    'member_project_ids()',
    'portal_admin_project_ids()',
    'portal_project_ids()',
    'portal_study_owners(uuid)', -- Only project administrators can read study owners.
    'portal_team_snapshot(uuid)',
    'publish_sensing_experiment(uuid, jsonb, timestamp with time zone, text, text, text)',
    'reconcile_autocalibration_bindings(uuid, text, text, jsonb)',
    'request_alert_test_email(uuid)', -- Sends fixed content only to the confirmed address of a project member.
    'restore_assistant_experiment(uuid, uuid)',
    'renew_commissioning_run(uuid, text, text, uuid)',
    'save_commissioning_session(uuid, text, text, jsonb, uuid)',
    'save_experiment_moisture_alerts(uuid, text, boolean, boolean, numeric, numeric, timestamp with time zone, boolean)', -- Shared changes also require a project researcher.
    'save_walker_observation_plan(uuid, integer, text, jsonb)', -- Scope, ownership and optimistic concurrency tested by walker_study_plans.sql.
    'set_experiment_recording(uuid, uuid, text)', -- Project role and study visibility required.
    'set_notification_preference(uuid, text, boolean, text, text[])',
    'set_walker_study_state(uuid, text)', -- Walker access plus study ownership or installation admin required.
    'parked_autopair_reviews(uuid, text)', -- Only the operator's reviews or their installation administrator.
    'set_autopair_review_aside(uuid, text, uuid, boolean)', -- Project operator, idle review only; resuming checks ownership.
    'fleet_status()', -- Reference machine's project administrators only; everyone else is refused inside.
    'walker_latest_bench_reading(text)', -- Walker installation observation grant required.
    'walker_study_setup_access()', -- Walker observe grant required. Returns only readiness and edit capability.
    'walker_study_owners()', -- Requires the Walker installation administrator grant.
    'walker_export_readings(text[], timestamp with time zone, timestamp with time zone, timestamp with time zone, bigint)', -- Checks the Walker observe grant.
    'walker_latest_recorded_snapshot(uuid, text, integer, integer)',
    'walker_live_observation_snapshot(uuid, text, integer, integer)',
    'walker_live_observation_status(uuid, text)',
    'walker_observation_overview(uuid, text)',
    'walker_observation_team()', -- Requires the active Walker installation admin grant.
    'walker_observation_trace_page(uuid, text, integer[], timestamp with time zone, timestamp with time zone, integer)'
  ];
  unexpected text;
begin
  select string_agg(signature, '; ' order by signature)
  into unexpected
  from (
    select p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as signature
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prosecdef
      and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
      and has_function_privilege('anon', p.oid, 'EXECUTE')
  ) exposed
  where signature <> all (anon_allowed);
  if unexpected is not null then
    raise exception 'anon can execute unreviewed SECURITY DEFINER functions: %', unexpected;
  end if;

  select string_agg(signature, '; ' order by signature)
  into unexpected
  from (
    select p.proname || '(' || oidvectortypes(p.proargtypes) || ')' as signature
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prosecdef
      and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
      and has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) exposed
  where signature <> all (authenticated_allowed);
  if unexpected is not null then
    raise exception 'authenticated can execute unreviewed SECURITY DEFINER functions: %', unexpected;
  end if;

  -- The behavioral checks below must exercise each RPC's internal authorization.
  select string_agg(signature, '; ' order by signature) into unexpected
    from unnest(scoped_rpcs) as rpc(signature)
    where not has_function_privilege('authenticated', ('public.' || signature)::regprocedure, 'EXECUTE');
  if unexpected is not null then
    raise exception 'Missing signed-in RPC grants: %', unexpected;
  end if;

  if not has_function_privilege('service_role',
       'public.create_project_invite(text,uuid,text,timestamptz)', 'EXECUTE') then
    raise exception 'service_role lost create_project_invite';
  end if;
end;
$$;

-- Behaviour: API roles cannot mint invite tokens or trigger outbound Edge calls.
create schema acl_snapshot_test;
create function acl_snapshot_test.expect_denied(statement text) returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when insufficient_privilege then
    return;
  end;
  raise exception 'Expected an authorization denial: %', statement;
end;
$$;
grant usage on schema acl_snapshot_test to anon, authenticated;
grant execute on function acl_snapshot_test.expect_denied(text) to anon, authenticated;

select set_config('request.jwt.claims', '{"role":"anon"}', true);
select set_config('request.jwt.claim.role', 'anon', true);
set local role anon;
select acl_snapshot_test.expect_denied($q$select * from public.create_project_invite('acl-test@example.invalid', '22222222-2222-4222-8222-222222222222', 'owner', now() + interval '1 day')$q$);
select acl_snapshot_test.expect_denied($q$select public.invoke_owner_health_sync()$q$);
select acl_snapshot_test.expect_denied($q$select public.portal_role_for_email('acl-test@example.invalid')$q$);
reset role;

select set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.role', 'authenticated', true);
set local role authenticated;
select acl_snapshot_test.expect_denied($q$select public.crm_grant_options('22222222-2222-4222-8222-222222222222', null)$q$);
select acl_snapshot_test.expect_denied($q$select public.crm_grant_page('22222222-2222-4222-8222-222222222222', null, null, false, 5)$q$);
select acl_snapshot_test.expect_denied($q$select public.crm_prospect_detail('22222222-2222-4222-8222-222222222222', 'test')$q$);
select acl_snapshot_test.expect_denied($q$select public.crm_prospect_lead('22222222-2222-4222-8222-222222222222', 'test', 1, gen_random_uuid(), '{}')$q$);
select acl_snapshot_test.expect_denied($q$select public.crm_prospect_page('22222222-2222-4222-8222-222222222222', null, null, null, 5)$q$);
select acl_snapshot_test.expect_denied($q$select public.crm_review_prospect('22222222-2222-4222-8222-222222222222', 'test', 1, 'test', null)$q$);
select acl_snapshot_test.expect_denied($q$select public.crm_save_proposal('22222222-2222-4222-8222-222222222222', gen_random_uuid(), 1, '{}')$q$);
select acl_snapshot_test.expect_denied($q$select public.machine_probe_history('22222222-2222-4222-8222-222222222222', 'test', 6)$q$);
select acl_snapshot_test.expect_denied($q$select public.set_machine_identity('22222222-2222-4222-8222-222222222222', 'test', 'Test')$q$);
select acl_snapshot_test.expect_denied($q$select public.walker_experiment_pot_reservations()$q$);
select acl_snapshot_test.expect_denied($q$select public.walker_water_rule_catalog()$q$);
do $$
begin
  if public.has_walker_observation_access('33333333-3333-4333-8333-333333333331',
      'balena:a1c4ace2b367fbee8521f1aff6a6329b','observe') is distinct from false
    or public.walker_water_rules_admin() is distinct from false then
    raise exception 'Unrelated user gained Walker access';
  end if;
end;
$$;
select acl_snapshot_test.expect_denied($q$select * from public.create_project_invite('acl-test@example.invalid', '22222222-2222-4222-8222-222222222222', 'owner', now() + interval '1 day')$q$);
select acl_snapshot_test.expect_denied($q$select * from public.set_experiment_recording('22222222-2222-4222-8222-222222222222', null, 'pause')$q$);
select acl_snapshot_test.expect_denied($q$select * from public.set_walker_study_state(null, 'pause')$q$);
select acl_snapshot_test.expect_denied($q$select * from public.walker_observation_team()$q$);
select acl_snapshot_test.expect_denied($q$select public.invoke_assistant_automation_runner()$q$);
select acl_snapshot_test.expect_denied($q$select public.claim_moisture_push(null)$q$);
reset role;

rollback;
