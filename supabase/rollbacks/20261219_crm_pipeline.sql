-- Rollback for supabase/migrations/20261219120000_create_crm_pipeline.sql (Sales pipeline, Phase 1).
--
-- This rollback deletes nothing. It takes the pipeline out of service and keeps every record:
--   1. The two triggers on quote_requests are removed, so the public quote form and the Quotes
--      inbox run exactly as they did before the pipeline existed.
--   2. The pipeline's functions and view are removed, so no API call can read or write it.
--   3. The crm_* tables move, with every row, into the schema crm_rollback_20261219, which the
--      API does not expose and no API role may use.
-- Left in place because removing them would lose data or serve no purpose: the roster's
-- display_name column and the unique index quote_requests_project_request_key (the kept tables
-- still point at quote requests through it).
-- Quote requests, support threads, the staff roster and every access rule are untouched.
--
-- Order: put the portal back to a build without the Sales pipeline tile first. With this applied
-- and the tile still published, the tile shows "—" and the pipeline says it could not be loaded.
-- Afterwards, so the migration can be applied again later:
--   supabase migration repair --status reverted 20261219120000
--
-- To bring the records back after applying the migration again, copy each table in this order,
-- then drop the emptied schema:
--   crm_organizations, crm_labs, crm_contacts, crm_opportunities, crm_tasks, crm_activities,
--   crm_requests:   insert into public.<table> select * from crm_rollback_20261219.<table>;
--   crm_quote_intake (the new migration has already queued every request as unassigned):
--     insert into public.crm_quote_intake select * from crm_rollback_20261219.crm_quote_intake
--     on conflict (project_id, quote_request_id) do update set status = excluded.status,
--       opportunity_id = excluded.opportunity_id, handled_at = excluded.handled_at, handled_by = excluded.handled_by;
-- Deleting the kept records for good is a separate decision: drop schema crm_rollback_20261219 cascade.
begin;

do $$
begin
  if to_regnamespace('crm_rollback_20261219') is not null then
    raise exception 'crm_rollback_20261219 already holds records from an earlier rollback. Restore or remove it first.';
  end if;
end $$;

drop trigger if exists crm_capture_quote_request on public.quote_requests;
drop trigger if exists crm_note_deleted_quote_request on public.quote_requests;

do $$
declare crm_table text;
begin
  foreach crm_table in array array['crm_opportunities', 'crm_tasks', 'crm_quote_intake'] loop
    if exists (select 1 from pg_publication_tables
               where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = crm_table) then
      execute format('alter publication supabase_realtime drop table public.%I', crm_table);
    end if;
  end loop;
end $$;

drop function if exists public.crm_import_leads(uuid, uuid, jsonb);
drop function if exists public.crm_resolve_intake(uuid, uuid, uuid, text, uuid);
drop function if exists public.crm_write_lead(uuid, uuid, text, uuid, integer, jsonb);
drop function if exists public.crm_pipeline_summary(uuid, date);
drop function if exists public.crm_staff(uuid);
drop function if exists public.crm_create_lead_internal(uuid, uuid, jsonb, text, uuid);
drop function if exists public.crm_resolve_customer(uuid, uuid, jsonb);
drop function if exists public.crm_task_detail(uuid, text, date, uuid);
drop function if exists public.crm_staff_name(uuid, uuid);
drop function if exists public.crm_is_eligible_owner(uuid, uuid);
drop function if exists public.crm_capture_quote_request();
drop function if exists public.crm_note_deleted_quote_request();
drop view if exists public.crm_leads;

-- Keep every record, out of the API's reach.
create schema crm_rollback_20261219;
revoke all on schema crm_rollback_20261219 from public, anon, authenticated;
do $$
declare crm_table text; policy record;
begin
  foreach crm_table in array array['crm_organizations', 'crm_labs', 'crm_contacts', 'crm_opportunities',
    'crm_tasks', 'crm_activities', 'crm_quote_intake', 'crm_requests'] loop
    if to_regclass('public.' || crm_table) is not null then
      -- The read policies call a staff check that stays in place; with no grant and no usage on
      -- the schema they can never apply, so they go rather than linger.
      for policy in select policyname from pg_policies where schemaname = 'public' and tablename = crm_table loop
        execute format('drop policy %I on public.%I', policy.policyname, crm_table);
      end loop;
      execute format('revoke all on public.%I from public, anon, authenticated', crm_table);
      execute format('alter table public.%I set schema crm_rollback_20261219', crm_table);
    end if;
  end loop;
end $$;

drop function if exists public.crm_business_today();
drop function if exists public.crm_business_timezone();

commit;
