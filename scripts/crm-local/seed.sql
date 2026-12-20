-- Synthetic data for the disposable local sales pipeline backend (scripts/crm-local/start.sh).
-- Never applied to a shared or production database. Institutions are named as in the build
-- brief; every lab, person, address, message and amount below is made up.
-- Safe to run again: it resets the CRM rows of the two test projects to this starting point.

set search_path = public, extensions;

-- A second, unrelated project proves isolation. The greenhouse project comes from the baseline
-- fixture; one registered controller gives its Home page a machine to show.
insert into public.organizations (id, slug, name)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0'::uuid, 'crm-local-other', 'Other organisation (local test)')
on conflict (id) do nothing;
insert into public.projects (id, organization_id, slug, name)
values ('55555555-5555-4555-8555-555555555555'::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0'::uuid, 'crm-local-other', 'Other project (local test)')
on conflict (id) do nothing;
insert into public.devices (id, organization_id, project_id, name, status, last_seen_at)
values ('crm-local-controller', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee0'::uuid, '22222222-2222-4222-8222-222222222222'::uuid, 'Research controller', 'online', now())
on conflict (id) do nothing;

-- ---------------------------------------------------------------- accounts and roster

insert into public.portal_access (project_id, user_id, email, role)
select grants.project_id, u.id, u.email, grants.role
from (values
  ('ej@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'admin'),
  ('berkley@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'admin'),
  ('binod@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'admin'),
  ('jake@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'admin'),
  ('unlisted-admin@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'admin'),
  ('researcher@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'researcher'),
  ('viewer@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'viewer'),
  ('other-project@crm-local.invalid', '55555555-5555-4555-8555-555555555555'::uuid, 'admin')
) as grants(email, project_id, role)
join auth.users u on u.email = grants.email
on conflict do nothing;

insert into public.project_members (project_id, user_id, role)
select access.project_id, access.user_id, access.role
from public.portal_access access
where access.email like '%@crm-local.invalid'
  and access.project_id in ('22222222-2222-4222-8222-222222222222', '55555555-5555-4555-8555-555555555555')
on conflict do nothing;

-- The roster is exactly the four staff accounts, plus one approved account on the other project.
-- (The restore's password-less baseline admins were enrolled by the October snapshot; they are
-- not part of this walkthrough.)
delete from public.sales_support_staff
where project_id in ('22222222-2222-4222-8222-222222222222', '55555555-5555-4555-8555-555555555555');
insert into public.sales_support_staff (project_id, user_id, display_name)
select roster.project_id, u.id, roster.display_name
from (values
  ('ej@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'EJ'),
  ('berkley@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'Berkley'),
  ('binod@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'Binod'),
  ('jake@crm-local.invalid', '22222222-2222-4222-8222-222222222222'::uuid, 'Jake'),
  ('other-project@crm-local.invalid', '55555555-5555-4555-8555-555555555555'::uuid, 'Other project staff')
) as roster(email, project_id, display_name)
join auth.users u on u.email = roster.email;

-- ---------------------------------------------------------------- reset

delete from public.support_threads
where project_id in ('22222222-2222-4222-8222-222222222222', '55555555-5555-4555-8555-555555555555');
delete from public.quote_requests
where project_id in ('22222222-2222-4222-8222-222222222222', '55555555-5555-4555-8555-555555555555');
delete from public.crm_opportunities
where project_id in ('22222222-2222-4222-8222-222222222222', '55555555-5555-4555-8555-555555555555');
delete from public.crm_organizations
where project_id in ('22222222-2222-4222-8222-222222222222', '55555555-5555-4555-8555-555555555555');
delete from public.crm_requests
where project_id in ('22222222-2222-4222-8222-222222222222', '55555555-5555-4555-8555-555555555555');

-- ---------------------------------------------------------------- existing inbox (unchanged behaviour)

insert into public.quote_requests (id, project_id, created_at, updated_at, name, email, organization, application, timeline, message, status, notification_status)
values
  ('c1000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', '2026-12-18 10:25:00-05', '2026-12-18 10:25:00-05',
   'A. Lee', 'lee@example.invalid', 'Sample University', 'Greenhouse study', 'Spring 2027', 'Request for a 100-pot system', 'new', 'sent'),
  ('c1000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', '2026-12-17 10:25:00-05', '2026-12-17 10:25:00-05',
   'J. Taylor', 'taylor@example.invalid', 'Example Institute', 'Field trial', null, 'Pricing for a field study', 'open', 'sent'),
  ('c1000000-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', '2026-12-08 09:40:00-05', '2026-12-15 10:30:00-05',
   'Dr. Alex Morgan', 'alex.morgan@pennstate.example.invalid', 'Penn State', 'Greenhouse irrigation system', 'Early 2027', 'Quote for 48 pots with moisture control', 'quoted', 'sent');

insert into public.support_threads (id, project_id, created_at, updated_at, last_message_at, source, status, request_type, subject, customer_name, customer_email, customer_organization, quote_request_id, last_message_preview)
values
  ('c2000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', '2026-12-18 10:25:00-05', '2026-12-18 10:25:00-05', '2026-12-18 10:25:00-05',
   'quote', 'new', 'quote', 'Quote request: Greenhouse study', 'A. Lee', 'lee@example.invalid', 'Sample University', 'c1000000-0000-4000-8000-000000000001', 'Request for a 100-pot system'),
  ('c2000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', '2026-12-17 10:25:00-05', '2026-12-17 10:25:00-05', '2026-12-17 10:25:00-05',
   'quote', 'open', 'quote', 'Quote request: Field trial', 'J. Taylor', 'taylor@example.invalid', 'Example Institute', 'c1000000-0000-4000-8000-000000000002', 'Pricing for a field study'),
  ('c2000000-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', '2026-12-16 10:25:00-05', '2026-12-16 10:25:00-05', '2026-12-16 10:25:00-05',
   'email', 'open', 'support', 'Calibration question', 'K. Morgan', 'morgan@example.invalid', 'Example College', null, 'Sensor setup for a new study');

insert into public.support_messages (thread_id, project_id, created_at, direction, channel, from_email, from_name, subject, body_text)
values ('c2000000-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', '2026-12-16 10:25:00-05',
  'inbound', 'email', 'morgan@example.invalid', 'K. Morgan', 'Calibration question', 'Sensor setup for a new study');

-- ---------------------------------------------------------------- the two leads, as of Dec 19, 2026

insert into public.crm_organizations (id, project_id, name) values
  ('c3000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'Penn State'),
  ('c3000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'UMass Amherst'),
  ('c3000000-0000-4000-8000-000000000009', '55555555-5555-4555-8555-555555555555', 'Isolation Check University');

insert into public.crm_labs (id, project_id, organization_id, name) values
  ('c4000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'c3000000-0000-4000-8000-000000000001', 'Controlled Environment Lab'),
  ('c4000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'c3000000-0000-4000-8000-000000000002', 'Plant Stress Physiology Lab');

insert into public.crm_contacts (id, project_id, organization_id, lab_id, name, email, phone, title) values
  ('c5000000-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'c3000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001',
   'Dr. Alex Morgan', 'alex.morgan@pennstate.example.invalid', '555-0101', 'Associate Professor'),
  ('c5000000-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'c3000000-0000-4000-8000-000000000002', 'c4000000-0000-4000-8000-000000000002',
   'Dr. Jamie Rivera', 'jamie.rivera@umass.example.invalid', '555-0102', 'Principal Investigator');

with staff as (
  select (select id from auth.users where email = 'berkley@crm-local.invalid') as berkley,
         (select id from auth.users where email = 'other-project@crm-local.invalid') as other
), leads as (
  insert into public.crm_opportunities (id, project_id, title, organization_id, lab_id, contact_id, source, product_interest,
    owner_id, stage, funding_status, hardware_estimate, software_annual_estimate, version, created_at, updated_at, created_by, updated_by)
  select lead.id, lead.project_id, lead.title, lead.organization_id, lead.lab_id, lead.contact_id, lead.source, lead.product_interest,
    case when lead.project_id = '22222222-2222-4222-8222-222222222222' then staff.berkley else staff.other end,
    lead.stage, lead.funding_status, lead.hardware_estimate, lead.software_annual_estimate, lead.version, lead.created_at, lead.updated_at,
    case when lead.project_id = '22222222-2222-4222-8222-222222222222' then staff.berkley else staff.other end,
    case when lead.project_id = '22222222-2222-4222-8222-222222222222' then staff.berkley else staff.other end
  from staff, (values
    ('c6000000-0000-4000-8000-000000000001'::uuid, '22222222-2222-4222-8222-222222222222'::uuid, 'Greenhouse irrigation system',
     'c3000000-0000-4000-8000-000000000001'::uuid, 'c4000000-0000-4000-8000-000000000001'::uuid, 'c5000000-0000-4000-8000-000000000001'::uuid,
     'website_quote', '48 pots with moisture control', 'quote_sent', 'unknown', 18500::numeric, 2400::numeric, 2,
     '2026-12-08 09:55:00-05'::timestamptz, '2026-12-15 10:30:00-05'::timestamptz),
    ('c6000000-0000-4000-8000-000000000002'::uuid, '22222222-2222-4222-8222-222222222222'::uuid, 'Grant-funded drought study system',
     'c3000000-0000-4000-8000-000000000002'::uuid, 'c4000000-0000-4000-8000-000000000002'::uuid, 'c5000000-0000-4000-8000-000000000002'::uuid,
     'personal_contact', 'Sensors and irrigation for a drought study', 'quote_sent', 'grant_pending', null::numeric, null::numeric, 1,
     '2026-12-15 11:05:00-05'::timestamptz, '2026-12-15 11:05:00-05'::timestamptz),
    ('c6000000-0000-4000-8000-000000000009'::uuid, '55555555-5555-4555-8555-555555555555'::uuid, 'Other project lead',
     'c3000000-0000-4000-8000-000000000009'::uuid, null::uuid, null::uuid,
     'other', null, 'new', 'unknown', null::numeric, null::numeric, 1,
     '2026-12-10 09:00:00-05'::timestamptz, '2026-12-10 09:00:00-05'::timestamptz)
  ) as lead(id, project_id, title, organization_id, lab_id, contact_id, source, product_interest, stage, funding_status,
    hardware_estimate, software_annual_estimate, version, created_at, updated_at)
  returning id, project_id, owner_id
), tasks as (
  insert into public.crm_tasks (project_id, opportunity_id, title, due_on, owner_id, status, outcome, completed_at, completed_by, created_at, created_by)
  select leads.project_id, leads.id, task.title, task.due_on, leads.owner_id, task.status, task.outcome, task.completed_at,
    case when task.status = 'done' then leads.owner_id end, task.created_at, leads.owner_id
  from leads join (values
    ('c6000000-0000-4000-8000-000000000001'::uuid, 'Prepare and send the quote', '2026-12-15'::date, 'done',
     'Quote sent. Check whether the lab has questions about pricing or installation.', '2026-12-15 10:30:00-05'::timestamptz, '2026-12-08 09:55:00-05'::timestamptz),
    ('c6000000-0000-4000-8000-000000000001'::uuid, 'Follow up on the quote', '2027-01-06'::date, 'open', null, null, '2026-12-15 10:30:00-05'::timestamptz),
    ('c6000000-0000-4000-8000-000000000002'::uuid, 'Check on the grant application', '2027-01-15'::date, 'open', null, null, '2026-12-15 11:05:00-05'::timestamptz),
    ('c6000000-0000-4000-8000-000000000009'::uuid, 'Introduce the system', '2026-12-30'::date, 'open', null, null, '2026-12-10 09:00:00-05'::timestamptz)
  ) as task(opportunity_id, title, due_on, status, outcome, completed_at, created_at) on task.opportunity_id = leads.id
  returning 1
)
insert into public.crm_activities (project_id, opportunity_id, kind, body, detail, actor_id, occurred_at)
select leads.project_id, leads.id, activity.kind, activity.body,
  activity.detail || jsonb_build_object('actor_name', public.crm_staff_name(leads.project_id, leads.owner_id))
    || case when activity.detail ? 'owner' then jsonb_build_object('owner', jsonb_build_object('to', leads.owner_id, 'to_name', public.crm_staff_name(leads.project_id, leads.owner_id))) else '{}'::jsonb end,
  leads.owner_id, activity.occurred_at
from leads join (values
  ('c6000000-0000-4000-8000-000000000001'::uuid, 'created', 'Website quote request for a greenhouse irrigation system.',
   '{"stage":{"to":"quote_requested"},"funding":{"to":"unknown"},"owner":{},"quote_request_id":"c1000000-0000-4000-8000-000000000003","next_task":{"title":"Prepare and send the quote","due_on":"2026-12-15","owner_name":"Berkley"}}'::jsonb,
   '2026-12-08 09:55:00-05'::timestamptz),
  ('c6000000-0000-4000-8000-000000000001'::uuid, 'follow_up', 'Quote sent. Check whether the lab has questions about pricing or installation.',
   '{"stage":{"from":"quote_requested","to":"quote_sent"},"completed_task":{"title":"Prepare and send the quote","due_on":"2026-12-15","owner_name":"Berkley"},"next_task":{"title":"Follow up on the quote","due_on":"2027-01-06","owner_name":"Berkley"}}'::jsonb,
   '2026-12-15 10:30:00-05'::timestamptz),
  ('c6000000-0000-4000-8000-000000000002'::uuid, 'created', 'Quote requested for a grant application. Ask about the funding timeline at the next check-in.',
   '{"stage":{"to":"quote_sent"},"funding":{"to":"grant_pending"},"owner":{},"next_task":{"title":"Check on the grant application","due_on":"2027-01-15","owner_name":"Berkley"}}'::jsonb,
   '2026-12-15 11:05:00-05'::timestamptz),
  ('c6000000-0000-4000-8000-000000000009'::uuid, 'created', null,
   '{"stage":{"to":"new"},"funding":{"to":"unknown"},"owner":{},"next_task":{"title":"Introduce the system","due_on":"2026-12-30"}}'::jsonb,
   '2026-12-10 09:00:00-05'::timestamptz)
) as activity(opportunity_id, kind, body, detail, occurred_at) on activity.opportunity_id = leads.id;

-- The Penn State request is already a lead; the other two wait in the intake queue.
update public.crm_quote_intake
set status = 'assigned', opportunity_id = 'c6000000-0000-4000-8000-000000000001',
    handled_at = '2026-12-08 09:55:00-05',
    handled_by = (select id from auth.users where email = 'berkley@crm-local.invalid')
where quote_request_id = 'c1000000-0000-4000-8000-000000000003';
