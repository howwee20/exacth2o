-- Sales pipeline, Phase 1. Additive only: new crm_* tables, one view and RPCs, a nullable display
-- name on the staff roster, one unique index on quote_requests and two triggers that record each
-- website quote request once in the intake queue. Existing Sales & Support behaviour is unchanged.
-- Rollback (keeps every record): supabase/rollbacks/20261219_crm_pipeline.sql.
-- Tests: supabase/tests/crm_pipeline.sql.
--
-- Access is the existing staff gate, public.is_sales_support_staff(project_id): project admin
-- and on the approved roster. Staff read through row level security. Every write goes through a
-- SECURITY DEFINER function, so an assignment, its completed task and the history line commit
-- together or not at all.
begin;

-- The business day. Calendar dates (due dates) are compared with this, never with UTC.
create function public.crm_business_timezone() returns text
language sql immutable set search_path = '' as $$ select 'America/Detroit'::text $$;

create function public.crm_business_today() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone public.crm_business_timezone())::date
$$;

-- A name to show for each approved account. Managed with the roster, by the service role only.
alter table public.sales_support_staff
  add column if not exists display_name text
    check (display_name is null or char_length(btrim(display_name)) between 1 and 80);

-- Lets a CRM row point at a quote request of the same project.
create unique index if not exists quote_requests_project_request_key
  on public.quote_requests (project_id, id);

create table public.crm_organizations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  unique (project_id, id)
);
create unique index crm_organizations_project_name_key
  on public.crm_organizations (project_id, lower(btrim(name)));

create table public.crm_labs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  organization_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  unique (project_id, organization_id, id),
  foreign key (project_id, organization_id)
    references public.crm_organizations (project_id, id) on delete cascade
);
create unique index crm_labs_organization_name_key
  on public.crm_labs (project_id, organization_id, lower(btrim(name)));

create table public.crm_contacts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  organization_id uuid not null,
  lab_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  email text check (email is null or char_length(email) between 3 and 240),
  phone text check (phone is null or char_length(phone) <= 60),
  title text check (title is null or char_length(title) <= 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  unique (project_id, id),
  foreign key (project_id, organization_id)
    references public.crm_organizations (project_id, id) on delete cascade,
  foreign key (project_id, organization_id, lab_id)
    references public.crm_labs (project_id, organization_id, id) on delete set null (lab_id)
);
create index crm_contacts_organization_idx on public.crm_contacts (project_id, organization_id);
create index crm_contacts_email_idx on public.crm_contacts (project_id, lower(email)) where email is not null;

-- One sales opportunity. A lab or a researcher can have several.
create table public.crm_opportunities (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  organization_id uuid not null,
  lab_id uuid,
  contact_id uuid,
  source text not null default 'other'
    check (source in ('website_quote', 'personal_contact', 'conference', 'referral', 'email', 'import', 'other')),
  product_interest text check (product_interest is null or char_length(product_interest) <= 400),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  -- The approved staff account responsible for the next step. Not a permission.
  owner_id uuid references auth.users(id) on delete set null,
  stage text not null default 'new'
    check (stage in ('new', 'contacted', 'qualified', 'quote_requested', 'quote_sent', 'written_into_grant', 'won', 'lost')),
  -- Funding is tracked apart from the stage: a sent quote can be waiting on a grant decision.
  funding_status text not null default 'unknown'
    check (funding_status in ('unknown', 'grant_pending', 'grant_awarded', 'budget_approved', 'other')),
  funding_note text check (funding_note is null or char_length(funding_note) <= 400),
  expected_purchase_on date,
  -- Estimates stay null until someone enters one. Nothing is derived from a catalog price.
  hardware_estimate numeric(12, 2) check (hardware_estimate is null or hardware_estimate >= 0),
  software_annual_estimate numeric(12, 2) check (software_annual_estimate is null or software_annual_estimate >= 0),
  closed_at timestamptz,
  close_reason text,
  -- Raised by every change. A save that names an older version is refused.
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  unique (project_id, id),
  check ((stage in ('won', 'lost')) = (closed_at is not null)),
  foreign key (project_id, organization_id)
    references public.crm_organizations (project_id, id),
  foreign key (project_id, organization_id, lab_id)
    references public.crm_labs (project_id, organization_id, id) on delete set null (lab_id),
  foreign key (project_id, contact_id)
    references public.crm_contacts (project_id, id) on delete set null (contact_id)
);
create index crm_opportunities_project_stage_idx on public.crm_opportunities (project_id, stage);
create index crm_opportunities_project_owner_idx on public.crm_opportunities (project_id, owner_id);
create index crm_opportunities_organization_idx on public.crm_opportunities (project_id, organization_id);

-- The next step. At most one open task per opportunity: the lead summary reads it directly.
create table public.crm_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  opportunity_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 300),
  due_on date not null,
  owner_id uuid references auth.users(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  outcome text,
  completed_at timestamptz,
  completed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  check (status <> 'done' or (outcome is not null and completed_at is not null)),
  foreign key (project_id, opportunity_id)
    references public.crm_opportunities (project_id, id) on delete cascade
);
create unique index crm_tasks_one_open_per_opportunity on public.crm_tasks (opportunity_id) where status = 'open';
create index crm_tasks_project_due_idx on public.crm_tasks (project_id, due_on) where status = 'open';

-- What happened, in order. Rows are only ever added.
create table public.crm_activities (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  opportunity_id uuid not null,
  kind text not null
    check (kind in ('created', 'imported', 'note', 'follow_up', 'updated', 'closed', 'reopened', 'quote_linked', 'quote_unlinked')),
  body text,
  -- Old and new stage, funding, owner and task, with the names as they were at the time.
  detail jsonb not null default '{}'::jsonb,
  actor_id uuid references auth.users(id) on delete set null,
  occurred_at timestamptz not null default now(),
  request_id uuid,
  foreign key (project_id, opportunity_id)
    references public.crm_opportunities (project_id, id) on delete cascade
);
create index crm_activities_opportunity_idx on public.crm_activities (opportunity_id, occurred_at desc, id);

-- One row per website quote request: the intake queue and, once assigned, the link to its
-- opportunity. Deleting the request removes the row; the opportunity and its history stay.
create table public.crm_quote_intake (
  project_id uuid not null,
  quote_request_id uuid not null,
  status text not null default 'unassigned' check (status in ('unassigned', 'assigned', 'dismissed')),
  opportunity_id uuid,
  received_at timestamptz not null default now(),
  handled_at timestamptz,
  handled_by uuid references auth.users(id) on delete set null,
  primary key (project_id, quote_request_id),
  check ((status = 'assigned') = (opportunity_id is not null)),
  foreign key (project_id, quote_request_id)
    references public.quote_requests (project_id, id) on delete cascade,
  foreign key (project_id, opportunity_id)
    references public.crm_opportunities (project_id, id) on delete cascade
);
-- The queue is read newest first; the request id settles two that arrive in the same instant.
create index crm_quote_intake_status_idx on public.crm_quote_intake (project_id, status, received_at desc, quote_request_id);
create index crm_quote_intake_opportunity_idx on public.crm_quote_intake (opportunity_id) where opportunity_id is not null;

-- A repeated save (a retry after a lost response) returns the first result and writes nothing.
create table public.crm_requests (
  project_id uuid not null,
  request_id uuid not null,
  actor_id uuid,
  action text not null,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (project_id, request_id)
);

-- ------------------------------------------------------------------ access

do $$
declare crm_table text;
begin
  foreach crm_table in array array['crm_organizations', 'crm_labs', 'crm_contacts', 'crm_opportunities',
    'crm_tasks', 'crm_activities', 'crm_quote_intake', 'crm_requests']
  loop
    execute format('alter table public.%I enable row level security', crm_table);
    execute format('revoke all on table public.%I from public, anon, authenticated', crm_table);
    execute format('grant select, insert, update, delete on table public.%I to service_role', crm_table);
    if crm_table <> 'crm_requests' then
      execute format('grant select on table public.%I to authenticated', crm_table);
      execute format('create policy "Sales staff can read %s" on public.%I for select to authenticated using ((select public.is_sales_support_staff(project_id)))',
        replace(crm_table, '_', ' '), crm_table);
    end if;
  end loop;
end $$;

-- One flat row per lead for the list, the board and export. Runs with the reader's own rights.
create view public.crm_leads with (security_invoker = true) as
select
  o.id, o.project_id, o.title, o.stage, (o.stage in ('won', 'lost')) as is_closed,
  o.funding_status, o.funding_note, o.source, o.product_interest, o.priority, o.owner_id,
  o.expected_purchase_on, o.hardware_estimate, o.software_annual_estimate,
  o.closed_at, o.close_reason, o.version, o.created_at, o.updated_at,
  o.organization_id, org.name as organization_name,
  o.lab_id, lab.name as lab_name,
  o.contact_id, contact.name as contact_name, contact.email as contact_email,
  contact.phone as contact_phone, contact.title as contact_title,
  task.id as task_id, task.title as next_action, task.due_on,
  lower(concat_ws(' ', org.name, lab.name, contact.name, contact.email, o.title, task.title)) as search_text
from public.crm_opportunities o
join public.crm_organizations org on org.id = o.organization_id
left join public.crm_labs lab on lab.id = o.lab_id
left join public.crm_contacts contact on contact.id = o.contact_id
left join public.crm_tasks task on task.opportunity_id = o.id and task.status = 'open';
revoke all on public.crm_leads from public, anon, authenticated;
grant select on public.crm_leads to authenticated, service_role;

-- ------------------------------------------------------------------ helpers (not callable from the API)

create function public.crm_is_eligible_owner(p_project_id uuid, p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.sales_support_staff staff
    join public.portal_access access
      on access.project_id = staff.project_id and access.user_id = staff.user_id and access.role = 'admin'
    where staff.project_id = p_project_id and staff.user_id = p_user_id
  )
$$;

create function public.crm_staff_name(p_project_id uuid, p_user_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when p_user_id is null then null else coalesce(
    (select nullif(btrim(staff.display_name), '') from public.sales_support_staff staff
      where staff.project_id = p_project_id and staff.user_id = p_user_id),
    (select initcap(split_part(access.email, '@', 1)) from public.portal_access access
      where access.project_id = p_project_id and access.user_id = p_user_id limit 1),
    'Former staff') end
$$;

create function public.crm_task_detail(p_project_id uuid, p_title text, p_due_on date, p_owner_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('title', p_title, 'due_on', p_due_on, 'owner_id', p_owner_id,
    'owner_name', public.crm_staff_name(p_project_id, p_owner_id))
$$;

-- Find or add the organization, lab and contact named in a lead. Names match without regard to case.
create function public.crm_resolve_customer(
  p_project_id uuid, p_actor uuid, p_lead jsonb,
  out organization_id uuid, out lab_id uuid, out contact_id uuid
) language plpgsql security definer set search_path = '' as $$
-- The results share their names with columns: a bare name below is the column, and the results
-- are always written as crm_resolve_customer.<name>.
#variable_conflict use_column
declare
  v_org text := nullif(btrim(p_lead->>'organization'), '');
  v_lab text := nullif(btrim(p_lead->>'lab'), '');
  v_contact jsonb := case when jsonb_typeof(p_lead->'contact') = 'object' then p_lead->'contact' else '{}'::jsonb end;
  v_name text := nullif(btrim(v_contact->>'name'), '');
  v_email text := nullif(lower(btrim(v_contact->>'email')), '');
begin
  if v_org is null then
    raise exception 'Enter an organization.' using errcode = '22023';
  end if;
  insert into public.crm_organizations as org (project_id, name, created_by, updated_by)
  values (p_project_id, v_org, p_actor, p_actor)
  on conflict (project_id, lower(btrim(name))) do update set updated_at = org.updated_at
  returning org.id into crm_resolve_customer.organization_id;

  if v_lab is not null then
    insert into public.crm_labs as lab (project_id, organization_id, name, created_by, updated_by)
    values (p_project_id, crm_resolve_customer.organization_id, v_lab, p_actor, p_actor)
    on conflict (project_id, organization_id, lower(btrim(name))) do update set updated_at = lab.updated_at
    returning lab.id into crm_resolve_customer.lab_id;
  end if;

  if v_name is null and v_email is null then
    return;
  end if;
  v_name := coalesce(v_name, v_email);
  select contact.id into crm_resolve_customer.contact_id
  from public.crm_contacts contact
  where contact.project_id = p_project_id and contact.organization_id = crm_resolve_customer.organization_id
    and ((v_email is not null and lower(contact.email) = v_email) or lower(btrim(contact.name)) = lower(v_name))
  order by (lower(btrim(contact.name)) = lower(v_name)) desc, contact.created_at
  limit 1;
  if found then
    update public.crm_contacts contact set
      name = v_name,
      email = case when v_contact ? 'email' then v_email else contact.email end,
      phone = case when v_contact ? 'phone' then nullif(btrim(v_contact->>'phone'), '') else contact.phone end,
      title = case when v_contact ? 'title' then nullif(btrim(v_contact->>'title'), '') else contact.title end,
      lab_id = coalesce(crm_resolve_customer.lab_id, contact.lab_id),
      updated_at = now(), updated_by = p_actor
    where contact.id = crm_resolve_customer.contact_id
      and (contact.name, contact.email, contact.phone, contact.title, contact.lab_id) is distinct from
        (v_name,
         case when v_contact ? 'email' then v_email else contact.email end,
         case when v_contact ? 'phone' then nullif(btrim(v_contact->>'phone'), '') else contact.phone end,
         case when v_contact ? 'title' then nullif(btrim(v_contact->>'title'), '') else contact.title end,
         coalesce(crm_resolve_customer.lab_id, contact.lab_id));
  else
    insert into public.crm_contacts (project_id, organization_id, lab_id, name, email, phone, title, created_by, updated_by)
    values (p_project_id, crm_resolve_customer.organization_id, crm_resolve_customer.lab_id, v_name, v_email,
      nullif(btrim(v_contact->>'phone'), ''), nullif(btrim(v_contact->>'title'), ''), p_actor, p_actor)
    returning id into crm_resolve_customer.contact_id;
  end if;
end $$;

-- Add one lead with its first task and history line. Shared by New lead, intake and CSV import.
create function public.crm_create_lead_internal(
  p_project_id uuid, p_actor uuid, p_lead jsonb, p_kind text, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_customer record;
  v_id uuid;
  v_stage text := coalesce(nullif(p_lead->>'stage', ''), 'new');
  v_funding text := coalesce(nullif(p_lead->>'funding_status', ''), 'unknown');
  v_closed boolean;
  v_owner uuid := nullif(p_lead->>'owner_id', '')::uuid;
  v_action text := nullif(btrim(p_lead->>'next_action'), '');
  v_due date := nullif(p_lead->>'due_on', '')::date;
  v_note text := nullif(btrim(p_lead->>'note'), '');
  v_quote uuid := nullif(p_lead->>'quote_request_id', '')::uuid;
  v_title text := nullif(btrim(p_lead->>'title'), '');
  v_detail jsonb;
  v_now timestamptz := now();
  v_linked uuid;
begin
  v_closed := v_stage in ('won', 'lost');
  if v_owner is not null and not public.crm_is_eligible_owner(p_project_id, v_owner) then
    raise exception 'Choose an owner from the sales team.' using errcode = '22023';
  end if;
  if not v_closed and (v_owner is null or v_action is null or v_due is null) then
    raise exception 'An open lead needs an owner, a next action and a due date.' using errcode = '22023';
  end if;
  select * into v_customer from public.crm_resolve_customer(p_project_id, p_actor, p_lead);

  insert into public.crm_opportunities (
    project_id, title, organization_id, lab_id, contact_id, source, product_interest, priority, owner_id,
    stage, funding_status, funding_note, expected_purchase_on, hardware_estimate, software_annual_estimate,
    closed_at, close_reason, created_by, updated_by
  ) values (
    p_project_id,
    coalesce(v_title, nullif(btrim(p_lead->>'product_interest'), ''), 'Sales opportunity'),
    v_customer.organization_id, v_customer.lab_id, v_customer.contact_id,
    coalesce(nullif(p_lead->>'source', ''), 'other'),
    nullif(btrim(p_lead->>'product_interest'), ''),
    coalesce(nullif(p_lead->>'priority', ''), 'normal'),
    v_owner, v_stage, v_funding,
    nullif(btrim(p_lead->>'funding_note'), ''),
    nullif(p_lead->>'expected_purchase_on', '')::date,
    nullif(p_lead->>'hardware_estimate', '')::numeric,
    nullif(p_lead->>'software_annual_estimate', '')::numeric,
    case when v_closed then v_now end,
    case when v_closed then coalesce(nullif(btrim(p_lead->>'close_reason'), ''), v_note) end,
    p_actor, p_actor
  ) returning id into v_id;

  v_detail := jsonb_build_object('stage', jsonb_build_object('to', v_stage),
    'funding', jsonb_build_object('to', v_funding),
    'actor_name', public.crm_staff_name(p_project_id, p_actor));
  if v_owner is not null then
    v_detail := v_detail || jsonb_build_object('owner', jsonb_build_object('to', v_owner,
      'to_name', public.crm_staff_name(p_project_id, v_owner)));
  end if;
  if not v_closed then
    insert into public.crm_tasks (project_id, opportunity_id, title, due_on, owner_id, created_by)
    values (p_project_id, v_id, v_action, v_due, v_owner, p_actor);
    v_detail := v_detail || jsonb_build_object('next_task', public.crm_task_detail(p_project_id, v_action, v_due, v_owner));
  end if;

  if v_quote is not null then
    select intake.opportunity_id into v_linked from public.crm_quote_intake intake
    where intake.project_id = p_project_id and intake.quote_request_id = v_quote for update;
    if v_linked is not null then
      raise exception 'That website request is already linked to a lead.' using errcode = '23505';
    end if;
    insert into public.crm_quote_intake as intake (project_id, quote_request_id, status, opportunity_id, handled_at, handled_by)
    values (p_project_id, v_quote, 'assigned', v_id, v_now, p_actor)
    on conflict (project_id, quote_request_id) do update
      set status = 'assigned', opportunity_id = excluded.opportunity_id, handled_at = v_now, handled_by = p_actor;
    v_detail := v_detail || jsonb_build_object('quote_request_id', v_quote);
  end if;

  insert into public.crm_activities (project_id, opportunity_id, kind, body, detail, actor_id, occurred_at, request_id)
  values (p_project_id, v_id, p_kind, v_note, v_detail, p_actor, v_now, p_request_id);
  return jsonb_build_object('opportunity_id', v_id, 'version', 1);
end $$;

-- ------------------------------------------------------------------ staff RPCs

-- The approved accounts that can own a lead, by name. The roster itself stays private.
create function public.crm_staff(p_project_id uuid)
returns table (user_id uuid, display_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.is_sales_support_staff(p_project_id), false) then
    raise exception 'Sales & Support access is required.' using errcode = '42501';
  end if;
  return query
    select staff.user_id, public.crm_staff_name(p_project_id, staff.user_id)
    from public.sales_support_staff staff
    where staff.project_id = p_project_id and public.crm_is_eligible_owner(p_project_id, staff.user_id)
    order by 2;
end $$;

-- Counts over every lead of the project, not just the page on screen. p_as_of lets a reviewer
-- look at another day's queue; it changes nothing that is stored.
create function public.crm_pipeline_summary(p_project_id uuid, p_as_of date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := coalesce(p_as_of, public.crm_business_today());
  v_result jsonb;
begin
  if auth.uid() is null or not coalesce(public.is_sales_support_staff(p_project_id), false) then
    raise exception 'Sales & Support access is required.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'today', v_today,
    'timezone', public.crm_business_timezone(),
    'open_leads', count(*) filter (where not lead.is_closed),
    'due_now', count(*) filter (where not lead.is_closed and lead.due_on <= v_today),
    'overdue', count(*) filter (where not lead.is_closed and lead.due_on < v_today),
    'due_today', count(*) filter (where not lead.is_closed and lead.due_on = v_today),
    'upcoming', count(*) filter (where not lead.is_closed and lead.due_on > v_today),
    'quotes_sent', count(*) filter (where not lead.is_closed and lead.stage = 'quote_sent'),
    'grant_pending', count(*) filter (where not lead.is_closed and lead.funding_status = 'grant_pending'),
    'closed', count(*) filter (where lead.is_closed),
    'won', count(*) filter (where lead.stage = 'won'),
    'lost', count(*) filter (where lead.stage = 'lost'),
    'won_customers', count(distinct lead.organization_id) filter (where lead.stage = 'won'),
    'open_hardware_total', sum(lead.hardware_estimate) filter (where not lead.is_closed),
    'open_hardware_known', count(lead.hardware_estimate) filter (where not lead.is_closed),
    'open_software_annual_total', sum(lead.software_annual_estimate) filter (where not lead.is_closed),
    'open_software_known', count(lead.software_annual_estimate) filter (where not lead.is_closed)
  ) into v_result
  from public.crm_leads lead
  where lead.project_id = p_project_id;
  return v_result || jsonb_build_object('intake_unassigned', (
    select count(*) from public.crm_quote_intake intake
    where intake.project_id = p_project_id and intake.status = 'unassigned'));
end $$;

-- New lead, Edit, Log follow-up, Reopen and Add note. One transaction per call.
create function public.crm_write_lead(
  p_project_id uuid, p_request_id uuid, p_action text,
  p_opportunity_id uuid default null, p_expected_version integer default null, p_lead jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_now timestamptz := now();
  v_opp public.crm_opportunities%rowtype;
  v_new public.crm_opportunities%rowtype;
  v_task public.crm_tasks%rowtype;
  v_has_task boolean;
  v_customer record;
  v_stage text;
  v_funding text;
  v_owner uuid;
  v_action text;
  v_due date;
  v_note text := nullif(btrim(p_lead->>'note'), '');
  v_was_closed boolean;
  v_closed boolean;
  v_edit boolean := p_action = 'edit';
  v_detail jsonb := '{}'::jsonb;
  v_fields text[] := '{}';
  v_kind text;
  v_result jsonb;
begin
  if v_actor is null or not coalesce(public.is_sales_support_staff(p_project_id), false) then
    raise exception 'Sales & Support access is required.' using errcode = '42501';
  end if;
  if p_request_id is null or p_action is null or p_action not in ('create', 'edit', 'follow_up', 'reopen', 'note') then
    raise exception 'Unsupported sales pipeline request.' using errcode = '22023';
  end if;
  p_lead := coalesce(p_lead, '{}'::jsonb);

  insert into public.crm_requests (project_id, request_id, actor_id, action)
  values (p_project_id, p_request_id, v_actor, p_action)
  on conflict do nothing;
  if not found then
    select request.result into v_result from public.crm_requests request
    where request.project_id = p_project_id and request.request_id = p_request_id;
    return coalesce(v_result, '{}'::jsonb) || jsonb_build_object('replayed', true);
  end if;

  if p_action = 'create' then
    v_result := public.crm_create_lead_internal(p_project_id, v_actor, p_lead, 'created', p_request_id);
    update public.crm_requests set result = v_result where project_id = p_project_id and request_id = p_request_id;
    return v_result;
  end if;

  select * into v_opp from public.crm_opportunities
  where id = p_opportunity_id and project_id = p_project_id for update;
  if not found then
    raise exception 'This lead no longer exists.' using errcode = 'P0002';
  end if;
  select * into v_task from public.crm_tasks where opportunity_id = v_opp.id and status = 'open' for update;
  v_has_task := found;
  v_was_closed := v_opp.stage in ('won', 'lost');

  if p_action = 'note' then
    if v_note is null then
      raise exception 'Write the note before saving.' using errcode = '22023';
    end if;
    insert into public.crm_activities (project_id, opportunity_id, kind, body, detail, actor_id, occurred_at, request_id)
    values (p_project_id, v_opp.id, 'note', v_note,
      jsonb_build_object('actor_name', public.crm_staff_name(p_project_id, v_actor)), v_actor, v_now, p_request_id);
    v_result := jsonb_build_object('opportunity_id', v_opp.id, 'version', v_opp.version);
    update public.crm_requests set result = v_result where project_id = p_project_id and request_id = p_request_id;
    return v_result;
  end if;

  if p_expected_version is distinct from v_opp.version then
    raise exception 'A teammate changed this lead after you opened it. Your draft is kept: review the latest details, then save again.'
      -- A 409 for the API. Not 40001: the API layer retries a serialization failure by itself.
      using errcode = 'PT409';
  end if;

  v_stage := coalesce(nullif(p_lead->>'stage', ''), v_opp.stage);
  v_funding := coalesce(nullif(p_lead->>'funding_status', ''), v_opp.funding_status);
  v_closed := v_stage in ('won', 'lost');
  v_owner := case when p_lead ? 'owner_id' then nullif(p_lead->>'owner_id', '')::uuid else v_opp.owner_id end;
  v_action := case when p_lead ? 'next_action' then nullif(btrim(p_lead->>'next_action'), '')
    when v_has_task then v_task.title end;
  v_due := case when p_lead ? 'due_on' then nullif(p_lead->>'due_on', '')::date
    when v_has_task then v_task.due_on end;

  if p_action = 'follow_up' then
    if v_was_closed or not v_has_task then
      raise exception 'This lead has no open follow-up to complete.' using errcode = '22023';
    end if;
    if v_note is null then
      raise exception 'Record the outcome of the follow-up.' using errcode = '22023';
    end if;
    if not v_closed and lower(v_action) = lower(v_task.title) and v_due = v_task.due_on then
      raise exception 'Set the next action or change its date, or mark this lead won or lost.' using errcode = '22023';
    end if;
  elsif p_action = 'reopen' then
    if not v_was_closed then
      raise exception 'This lead is already open.' using errcode = '22023';
    end if;
    if v_closed then
      raise exception 'Choose an open stage to reopen this lead.' using errcode = '22023';
    end if;
  end if;
  if v_owner is not null and v_owner is distinct from v_opp.owner_id
     and not public.crm_is_eligible_owner(p_project_id, v_owner) then
    raise exception 'Choose an owner from the sales team.' using errcode = '22023';
  end if;
  if not v_closed then
    if v_owner is null or not public.crm_is_eligible_owner(p_project_id, v_owner) then
      raise exception 'Choose an owner from the sales team.' using errcode = '22023';
    end if;
    if v_action is null or v_due is null then
      raise exception 'An open lead needs a next action and a due date.' using errcode = '22023';
    end if;
  end if;

  if v_edit and p_lead ? 'organization' then
    select * into v_customer from public.crm_resolve_customer(p_project_id, v_actor, p_lead);
  else
    select v_opp.organization_id as organization_id, v_opp.lab_id as lab_id, v_opp.contact_id as contact_id into v_customer;
  end if;

  update public.crm_opportunities o set
    organization_id = v_customer.organization_id,
    lab_id = v_customer.lab_id,
    contact_id = v_customer.contact_id,
    title = case when v_edit and p_lead ? 'title' then coalesce(nullif(btrim(p_lead->>'title'), ''), o.title) else o.title end,
    source = case when v_edit and p_lead ? 'source' then coalesce(nullif(p_lead->>'source', ''), o.source) else o.source end,
    product_interest = case when v_edit and p_lead ? 'product_interest' then nullif(btrim(p_lead->>'product_interest'), '') else o.product_interest end,
    priority = case when v_edit and p_lead ? 'priority' then coalesce(nullif(p_lead->>'priority', ''), o.priority) else o.priority end,
    funding_note = case when v_edit and p_lead ? 'funding_note' then nullif(btrim(p_lead->>'funding_note'), '') else o.funding_note end,
    expected_purchase_on = case when v_edit and p_lead ? 'expected_purchase_on' then nullif(p_lead->>'expected_purchase_on', '')::date else o.expected_purchase_on end,
    hardware_estimate = case when v_edit and p_lead ? 'hardware_estimate' then nullif(p_lead->>'hardware_estimate', '')::numeric else o.hardware_estimate end,
    software_annual_estimate = case when v_edit and p_lead ? 'software_annual_estimate' then nullif(p_lead->>'software_annual_estimate', '')::numeric else o.software_annual_estimate end,
    stage = v_stage,
    funding_status = v_funding,
    owner_id = v_owner,
    closed_at = case when v_closed then coalesce(o.closed_at, v_now) end,
    close_reason = case when v_closed then coalesce(nullif(btrim(p_lead->>'close_reason'), ''), v_note, o.close_reason) end
  where o.id = v_opp.id
  returning * into v_new;

  if v_new.stage <> v_opp.stage then
    v_detail := v_detail || jsonb_build_object('stage', jsonb_build_object('from', v_opp.stage, 'to', v_new.stage));
  end if;
  if v_new.funding_status <> v_opp.funding_status then
    v_detail := v_detail || jsonb_build_object('funding', jsonb_build_object('from', v_opp.funding_status, 'to', v_new.funding_status));
  end if;
  if v_new.owner_id is distinct from v_opp.owner_id then
    v_detail := v_detail || jsonb_build_object('owner', jsonb_build_object(
      'from', v_opp.owner_id, 'from_name', public.crm_staff_name(p_project_id, v_opp.owner_id),
      'to', v_new.owner_id, 'to_name', public.crm_staff_name(p_project_id, v_new.owner_id)));
  end if;
  if v_new.organization_id <> v_opp.organization_id then v_fields := array_append(v_fields, 'organization'); end if;
  if v_new.lab_id is distinct from v_opp.lab_id then v_fields := array_append(v_fields, 'lab'); end if;
  if v_new.contact_id is distinct from v_opp.contact_id then v_fields := array_append(v_fields, 'contact'); end if;
  if v_new.title <> v_opp.title then v_fields := array_append(v_fields, 'title'); end if;
  if v_new.source <> v_opp.source then v_fields := array_append(v_fields, 'source'); end if;
  if v_new.product_interest is distinct from v_opp.product_interest then v_fields := array_append(v_fields, 'product interest'); end if;
  if v_new.priority <> v_opp.priority then v_fields := array_append(v_fields, 'priority'); end if;
  if v_new.funding_note is distinct from v_opp.funding_note then v_fields := array_append(v_fields, 'funding note'); end if;
  if v_new.expected_purchase_on is distinct from v_opp.expected_purchase_on then v_fields := array_append(v_fields, 'expected purchase date'); end if;
  if v_new.hardware_estimate is distinct from v_opp.hardware_estimate then v_fields := array_append(v_fields, 'hardware estimate'); end if;
  if v_new.software_annual_estimate is distinct from v_opp.software_annual_estimate then v_fields := array_append(v_fields, 'annual software estimate'); end if;
  if cardinality(v_fields) > 0 then
    v_detail := v_detail || jsonb_build_object('fields', to_jsonb(v_fields));
  end if;

  if p_action = 'follow_up' then
    update public.crm_tasks set status = 'done', outcome = v_note, completed_at = v_now, completed_by = v_actor, updated_at = v_now
    where id = v_task.id;
    v_detail := v_detail || jsonb_build_object('completed_task',
      public.crm_task_detail(p_project_id, v_task.title, v_task.due_on, v_task.owner_id));
    v_has_task := false;
  end if;
  if v_closed then
    -- A closed lead keeps no pending reminder.
    if v_has_task then
      update public.crm_tasks set status = 'cancelled', completed_at = v_now, completed_by = v_actor, updated_at = v_now
      where id = v_task.id;
      v_detail := v_detail || jsonb_build_object('cancelled_task',
        public.crm_task_detail(p_project_id, v_task.title, v_task.due_on, v_task.owner_id));
    end if;
  elsif v_has_task then
    if v_task.title <> v_action or v_task.due_on <> v_due or v_task.owner_id is distinct from v_owner then
      update public.crm_tasks set title = v_action, due_on = v_due, owner_id = v_owner, updated_at = v_now
      where id = v_task.id;
      if v_task.title <> v_action or v_task.due_on <> v_due then
        v_detail := v_detail || jsonb_build_object('task_change', jsonb_build_object(
          'from', public.crm_task_detail(p_project_id, v_task.title, v_task.due_on, v_task.owner_id),
          'to', public.crm_task_detail(p_project_id, v_action, v_due, v_owner)));
      end if;
    end if;
  else
    insert into public.crm_tasks (project_id, opportunity_id, title, due_on, owner_id, created_by)
    values (p_project_id, v_opp.id, v_action, v_due, v_owner, v_actor);
    v_detail := v_detail || jsonb_build_object('next_task', public.crm_task_detail(p_project_id, v_action, v_due, v_owner));
  end if;

  if v_detail = '{}'::jsonb and v_note is null then
    -- Nothing changed: no history line and no new version.
    v_result := jsonb_build_object('opportunity_id', v_opp.id, 'version', v_opp.version, 'unchanged', true);
  else
    v_kind := case when p_action = 'follow_up' then 'follow_up'
      when v_closed and not v_was_closed then 'closed'
      when v_was_closed and not v_closed then 'reopened'
      else 'updated' end;
    update public.crm_opportunities set version = version + 1, updated_at = v_now, updated_by = v_actor where id = v_opp.id;
    insert into public.crm_activities (project_id, opportunity_id, kind, body, detail, actor_id, occurred_at, request_id)
    values (p_project_id, v_opp.id, v_kind, v_note,
      v_detail || jsonb_build_object('actor_name', public.crm_staff_name(p_project_id, v_actor)), v_actor, v_now, p_request_id);
    v_result := jsonb_build_object('opportunity_id', v_opp.id, 'version', v_opp.version + 1);
  end if;
  update public.crm_requests set result = v_result where project_id = p_project_id and request_id = p_request_id;
  return v_result;
end $$;

-- Intake queue: link a website request to an existing lead, set it aside, or bring it back.
create function public.crm_resolve_intake(
  p_project_id uuid, p_request_id uuid, p_quote_request_id uuid, p_action text, p_opportunity_id uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_intake public.crm_quote_intake%rowtype;
  v_result jsonb;
begin
  if v_actor is null or not coalesce(public.is_sales_support_staff(p_project_id), false) then
    raise exception 'Sales & Support access is required.' using errcode = '42501';
  end if;
  if p_request_id is null or p_action is null or p_action not in ('link', 'dismiss', 'restore') then
    raise exception 'Unsupported intake request.' using errcode = '22023';
  end if;
  insert into public.crm_requests (project_id, request_id, actor_id, action)
  values (p_project_id, p_request_id, v_actor, 'intake_' || p_action)
  on conflict do nothing;
  if not found then
    select request.result into v_result from public.crm_requests request
    where request.project_id = p_project_id and request.request_id = p_request_id;
    return coalesce(v_result, '{}'::jsonb) || jsonb_build_object('replayed', true);
  end if;

  select * into v_intake from public.crm_quote_intake
  where project_id = p_project_id and quote_request_id = p_quote_request_id for update;
  if not found then
    raise exception 'This website request is no longer in the queue.' using errcode = 'P0002';
  end if;
  if p_action = 'link' then
    if v_intake.status = 'assigned' then
      raise exception 'That website request is already linked to a lead.' using errcode = '23505';
    end if;
    perform 1 from public.crm_opportunities where id = p_opportunity_id and project_id = p_project_id;
    if not found then
      raise exception 'Choose a lead to link this request to.' using errcode = '22023';
    end if;
    update public.crm_quote_intake set status = 'assigned', opportunity_id = p_opportunity_id, handled_at = now(), handled_by = v_actor
    where project_id = p_project_id and quote_request_id = p_quote_request_id;
    insert into public.crm_activities (project_id, opportunity_id, kind, body, detail, actor_id, request_id)
    values (p_project_id, p_opportunity_id, 'quote_linked', null,
      jsonb_build_object('quote_request_id', p_quote_request_id, 'actor_name', public.crm_staff_name(p_project_id, v_actor)),
      v_actor, p_request_id);
  elsif v_intake.status = 'assigned' then
    raise exception 'That website request is already linked to a lead.' using errcode = '23505';
  else
    update public.crm_quote_intake set
      status = case when p_action = 'dismiss' then 'dismissed' else 'unassigned' end,
      handled_at = case when p_action = 'dismiss' then now() end,
      handled_by = case when p_action = 'dismiss' then v_actor end
    where project_id = p_project_id and quote_request_id = p_quote_request_id;
  end if;
  v_result := jsonb_build_object('quote_request_id', p_quote_request_id, 'opportunity_id', p_opportunity_id);
  update public.crm_requests set result = v_result where project_id = p_project_id and request_id = p_request_id;
  return v_result;
end $$;

-- CSV import: every reviewed row becomes a lead, or none do.
create function public.crm_import_leads(p_project_id uuid, p_request_id uuid, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_row jsonb;
  v_index integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_result jsonb;
  v_message text;
begin
  if v_actor is null or not coalesce(public.is_sales_support_staff(p_project_id), false) then
    raise exception 'Sales & Support access is required.' using errcode = '42501';
  end if;
  if p_request_id is null or jsonb_typeof(p_rows) is distinct from 'array'
     or jsonb_array_length(p_rows) not between 1 and 500 then
    raise exception 'Import between 1 and 500 rows at a time.' using errcode = '22023';
  end if;
  insert into public.crm_requests (project_id, request_id, actor_id, action)
  values (p_project_id, p_request_id, v_actor, 'import')
  on conflict do nothing;
  if not found then
    select request.result into v_result from public.crm_requests request
    where request.project_id = p_project_id and request.request_id = p_request_id;
    return coalesce(v_result, '{}'::jsonb) || jsonb_build_object('replayed', true);
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_index := v_index + 1;
    begin
      v_ids := v_ids || jsonb_build_array(
        public.crm_create_lead_internal(p_project_id, v_actor, v_row - 'quote_request_id', 'imported', p_request_id)->'opportunity_id');
    exception when others then
      get stacked diagnostics v_message = message_text;
      raise exception 'Row %: %', v_index, v_message using errcode = '22023';
    end;
  end loop;
  v_result := jsonb_build_object('created', jsonb_array_length(v_ids), 'opportunity_ids', v_ids);
  update public.crm_requests set result = v_result where project_id = p_project_id and request_id = p_request_id;
  return v_result;
end $$;

-- ------------------------------------------------------------------ website quote requests → intake

-- Safe to run any number of times for the same request: the primary key keeps one row.
-- The public quote form must never fail because of the pipeline. If the queue row cannot be
-- written, the request is still saved and still appears under Quotes; the problem is logged, and
-- the backfill statement at the end of this migration can be run again to queue what was missed.
create function public.crm_capture_quote_request() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    insert into public.crm_quote_intake (project_id, quote_request_id, received_at)
    values (new.project_id, new.id, new.created_at)
    on conflict do nothing;
  exception when others then
    raise warning 'Quote request % was saved but not added to the sales pipeline queue: %', new.id, sqlerrm;
  end;
  return new;
end $$;

create trigger crm_capture_quote_request
after insert on public.quote_requests
for each row execute function public.crm_capture_quote_request();

-- The link goes with the request (foreign key). The lead keeps a line saying why.
create function public.crm_note_deleted_quote_request() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.crm_activities (project_id, opportunity_id, kind, body, detail, actor_id)
  select intake.project_id, intake.opportunity_id, 'quote_unlinked', 'The linked website request was deleted.',
    jsonb_build_object('actor_name', public.crm_staff_name(intake.project_id, auth.uid())), auth.uid()
  from public.crm_quote_intake intake
  where intake.project_id = old.project_id and intake.quote_request_id = old.id and intake.opportunity_id is not null;
  return old;
end $$;

create trigger crm_note_deleted_quote_request
before delete on public.quote_requests
for each row execute function public.crm_note_deleted_quote_request();

-- Requests that arrived before this release: open ones wait in the queue, finished ones do not.
insert into public.crm_quote_intake (project_id, quote_request_id, status, received_at, handled_at)
select quote.project_id, quote.id,
  case when quote.status in ('won', 'lost', 'closed') then 'dismissed' else 'unassigned' end,
  quote.created_at,
  case when quote.status in ('won', 'lost', 'closed') then now() end
from public.quote_requests quote
on conflict do nothing;

-- ------------------------------------------------------------------ function grants

revoke all on function public.crm_business_timezone() from public, anon;
revoke all on function public.crm_business_today() from public, anon;
grant execute on function public.crm_business_timezone() to authenticated, service_role;
grant execute on function public.crm_business_today() to authenticated, service_role;

revoke all on function public.crm_is_eligible_owner(uuid, uuid) from public, anon, authenticated;
revoke all on function public.crm_staff_name(uuid, uuid) from public, anon, authenticated;
revoke all on function public.crm_task_detail(uuid, text, date, uuid) from public, anon, authenticated;
revoke all on function public.crm_resolve_customer(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.crm_create_lead_internal(uuid, uuid, jsonb, text, uuid) from public, anon, authenticated;
revoke all on function public.crm_capture_quote_request() from public, anon, authenticated;
revoke all on function public.crm_note_deleted_quote_request() from public, anon, authenticated;

revoke all on function public.crm_staff(uuid) from public, anon;
revoke all on function public.crm_pipeline_summary(uuid, date) from public, anon;
revoke all on function public.crm_write_lead(uuid, uuid, text, uuid, integer, jsonb) from public, anon;
revoke all on function public.crm_resolve_intake(uuid, uuid, uuid, text, uuid) from public, anon;
revoke all on function public.crm_import_leads(uuid, uuid, jsonb) from public, anon;
grant execute on function public.crm_staff(uuid) to authenticated;
grant execute on function public.crm_pipeline_summary(uuid, date) to authenticated;
grant execute on function public.crm_write_lead(uuid, uuid, text, uuid, integer, jsonb) to authenticated;
grant execute on function public.crm_resolve_intake(uuid, uuid, uuid, text, uuid) to authenticated;
grant execute on function public.crm_import_leads(uuid, uuid, jsonb) to authenticated;

-- A second signed-in session sees a teammate's change without reloading.
do $$
declare crm_table text;
begin
  foreach crm_table in array array['crm_opportunities', 'crm_tasks', 'crm_quote_intake'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', crm_table);
    exception when duplicate_object or undefined_object then null;
    end;
  end loop;
end $$;

commit;
