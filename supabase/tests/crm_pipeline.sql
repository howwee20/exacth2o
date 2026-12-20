-- Sales pipeline: real row-level security and SECURITY DEFINER paths, with synthetic identities
-- and content only. Everything happens in one transaction that is rolled back.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/crm_pipeline.sql
begin;
create schema crm_test;
create table crm_test.users(label text primary key, id uuid not null);
insert into crm_test.users values
 ('berkley','c2121212-1212-4121-8121-121212121201'),
 ('ej','c2121212-1212-4121-8121-121212121202'),
 ('unlisted_admin','c2121212-1212-4121-8121-121212121203'),
 ('researcher','c2121212-1212-4121-8121-121212121204'),
 ('viewer','c2121212-1212-4121-8121-121212121205'),
 ('other','c2121212-1212-4121-8121-121212121206'),
 ('nobody','c2121212-1212-4121-8121-121212121207');
create table crm_test.ids(label text primary key, id uuid not null);
grant usage on schema crm_test to authenticated, anon;
grant select on crm_test.users, crm_test.ids to authenticated, anon;

-- Start from an empty pipeline for the test project, whatever a local seed put there.
delete from public.crm_quote_intake where project_id in ('22222222-2222-4222-8222-222222222222');
delete from public.crm_opportunities where project_id = '22222222-2222-4222-8222-222222222222';
delete from public.crm_contacts where project_id = '22222222-2222-4222-8222-222222222222';
delete from public.crm_labs where project_id = '22222222-2222-4222-8222-222222222222';
delete from public.crm_organizations where project_id = '22222222-2222-4222-8222-222222222222';
delete from public.crm_requests where project_id = '22222222-2222-4222-8222-222222222222';
delete from public.sales_support_staff where project_id = '22222222-2222-4222-8222-222222222222';

insert into auth.users(id,email) select id,label||'@crm-test.invalid' from crm_test.users;
insert into public.projects(id,organization_id,slug,name)
 select 'c2121212-1212-4121-8121-121212121299',organization_id,'crm-test-other','CRM test other'
 from public.projects where id='22222222-2222-4222-8222-222222222222';
insert into public.portal_access(project_id,user_id,email,role)
 select '22222222-2222-4222-8222-222222222222',id,label||'@crm-test.invalid',
 case when label in ('berkley','ej','unlisted_admin') then 'admin' else label end
 from crm_test.users where label in ('berkley','ej','unlisted_admin','researcher','viewer');
insert into public.portal_access(project_id,user_id,email,role)
 select 'c2121212-1212-4121-8121-121212121299',id,label||'@crm-test.invalid','admin'
 from crm_test.users where label='other';
insert into public.sales_support_staff(project_id,user_id,display_name) values
 ('22222222-2222-4222-8222-222222222222','c2121212-1212-4121-8121-121212121201','Berkley'),
 ('22222222-2222-4222-8222-222222222222','c2121212-1212-4121-8121-121212121202','EJ'),
 ('c2121212-1212-4121-8121-121212121299','c2121212-1212-4121-8121-121212121206','Other staff');
-- A website request arrives: the intake row is made by the trigger, once.
insert into public.quote_requests(id,name,email,organization,application,message) values
 ('c2121212-1212-4121-8121-121212121210','Dr. Alex Morgan','alex.morgan@crm-test.invalid','Penn State','Greenhouse irrigation system','Synthetic request');

create function crm_test.act_as(label text) returns void language plpgsql as $$
declare subject uuid;
begin
 select id into subject from crm_test.users u where u.label=act_as.label;
 perform set_config('request.jwt.claim.sub',subject::text,true);
 perform set_config('request.jwt.claims',json_build_object('sub',subject,'role','authenticated')::text,true);
 execute 'set local role authenticated';
end $$;
create function crm_test.uid(label text) returns uuid language sql stable as $$ select id from crm_test.users u where u.label=uid.label $$;
create function crm_test.fails(statement text, code text) returns void language plpgsql as $$
declare got text; said text;
begin
 begin
  execute statement;
 exception when others then
  got := sqlstate; said := sqlerrm;
 end;
 if got is null then raise exception 'Expected % but the statement succeeded: %', code, statement; end if;
 if got <> code then raise exception 'Expected % but got % (%): %', code, got, said, statement; end if;
end $$;
create function crm_test.same(actual text, expected text, what text) returns void language plpgsql as $$
begin
 if actual is distinct from expected then raise exception '%: expected %, got %', what, coalesce(expected,'null'), coalesce(actual,'null'); end if;
end $$;
create function crm_test.lead(organization text) returns public.crm_leads language sql stable as $$
 select lead from public.crm_leads lead
 where lead.project_id='22222222-2222-4222-8222-222222222222' and lead.organization_name=lead.organization order by lead.created_at limit 1
$$;
create function crm_test.write(action text, organization text, lead jsonb, request uuid default gen_random_uuid(), expected integer default null) returns jsonb language plpgsql as $$
declare current public.crm_leads;
begin
 if action <> 'create' then
  select * into current from public.crm_leads l where l.project_id='22222222-2222-4222-8222-222222222222' and l.organization_name=write.organization order by l.created_at limit 1;
 end if;
 return public.crm_write_lead('22222222-2222-4222-8222-222222222222', request, action, current.id, coalesce(expected, current.version), lead);
end $$;
create function crm_test.summary(as_of date, field text) returns text language sql stable as $$
 select public.crm_pipeline_summary('22222222-2222-4222-8222-222222222222', as_of)->>field
$$;
-- Everything a signed-in account without Sales & Support access is refused.
create function crm_test.assert_blocked() returns void language plpgsql as $$
declare crm_object text;
begin
 if public.is_sales_support_staff('22222222-2222-4222-8222-222222222222') then raise exception 'Unapproved identity has capability'; end if;
 foreach crm_object in array array['crm_leads','crm_organizations','crm_labs','crm_contacts','crm_opportunities','crm_tasks','crm_activities','crm_quote_intake'] loop
  if (select (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I where project_id=%L', crm_object, '22222222-2222-4222-8222-222222222222'), false, true, '')))[1]::text::integer) <> 0
  then raise exception 'Pipeline data leaked from %', crm_object; end if;
 end loop;
 perform crm_test.fails($q$select * from public.crm_requests$q$, '42501');
 perform crm_test.fails($q$select * from public.crm_staff('22222222-2222-4222-8222-222222222222')$q$, '42501');
 perform crm_test.fails($q$select public.crm_pipeline_summary('22222222-2222-4222-8222-222222222222')$q$, '42501');
 perform crm_test.fails(format($q$select public.crm_write_lead('22222222-2222-4222-8222-222222222222', gen_random_uuid(), 'create', null, null,
  jsonb_build_object('organization','Denied University','owner_id',%L,'next_action','Call','due_on','2027-01-06'))$q$, crm_test.uid('berkley')), '42501');
 perform crm_test.fails(format($q$select public.crm_write_lead('22222222-2222-4222-8222-222222222222', gen_random_uuid(), 'note', %L, null, '{"note":"Denied note"}')$q$,
  (select id from crm_test.ids where label='penn')), '42501');
 perform crm_test.fails(format($q$select public.crm_write_lead('22222222-2222-4222-8222-222222222222', gen_random_uuid(), 'follow_up', %L, 1, '{"note":"Denied","stage":"won"}')$q$,
  (select id from crm_test.ids where label='penn')), '42501');
 perform crm_test.fails($q$select public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', gen_random_uuid(), 'c2121212-1212-4121-8121-121212121210', 'dismiss')$q$, '42501');
 perform crm_test.fails($q$select public.crm_import_leads('22222222-2222-4222-8222-222222222222', gen_random_uuid(), '[{"organization":"Denied import"}]')$q$, '42501');
 perform crm_test.fails($q$insert into public.crm_organizations(project_id,name) values ('22222222-2222-4222-8222-222222222222','Denied direct')$q$, '42501');
 perform crm_test.fails($q$update public.crm_opportunities set stage='won'$q$, '42501');
 perform crm_test.fails($q$delete from public.crm_activities$q$, '42501');
 perform crm_test.fails($q$update public.crm_tasks set status='done'$q$, '42501');
 perform crm_test.fails($q$select public.crm_create_lead_internal('22222222-2222-4222-8222-222222222222', auth.uid(), '{}', 'created', gen_random_uuid())$q$, '42501');
end $$;
grant execute on all functions in schema crm_test to authenticated, anon;

-- ---------------------------------------------------------------- the business day
do $$ begin
 perform crm_test.same(public.crm_business_timezone(), 'America/Detroit', 'Business time zone');
 perform crm_test.same(public.crm_business_today()::text, ((now() at time zone 'America/Detroit')::date)::text, 'Business day');
end $$;

-- ---------------------------------------------------------------- approved staff: the walkthrough
select crm_test.act_as('berkley');
do $$
declare result jsonb; penn public.crm_leads; umass public.crm_leads; request uuid := gen_random_uuid();
begin
 if not public.is_sales_support_staff('22222222-2222-4222-8222-222222222222') then raise exception 'Approved staff lost access'; end if;
 perform crm_test.same((select string_agg(display_name, ',' order by display_name) from public.crm_staff('22222222-2222-4222-8222-222222222222')), 'Berkley,EJ', 'Owners offered');
 perform crm_test.same(crm_test.summary(null,'open_leads'), '0', 'Empty pipeline');
 perform crm_test.same(crm_test.summary(null,'open_hardware_total'), null, 'Empty pipeline has no estimate, not zero');
 perform crm_test.same(crm_test.summary(null,'intake_unassigned'), '1', 'Website request waiting');

 -- An open lead needs an owner from the roster, a next action and a date.
 perform crm_test.fails($q$select crm_test.write('create', null, '{"organization":" "}')$q$, '22023');
 perform crm_test.fails(format($q$select crm_test.write('create', null, jsonb_build_object('organization','No Step University','owner_id',%L))$q$, crm_test.uid('berkley')), '22023');
 perform crm_test.fails(format($q$select crm_test.write('create', null, jsonb_build_object('organization','Wrong Owner University','owner_id',%L,'next_action','Call','due_on','2027-01-06'))$q$, crm_test.uid('unlisted_admin')), '22023');
 perform crm_test.fails(format($q$select crm_test.write('create', null, jsonb_build_object('organization','Bad Stage University','stage','negotiating','owner_id',%L,'next_action','Call','due_on','2027-01-06'))$q$, crm_test.uid('berkley')), '23514');
 perform crm_test.same((select count(*)::text from public.crm_organizations), '0', 'A refused save leaves nothing behind');

 -- Penn State, from the website request. Sending the same save twice makes one lead.
 result := crm_test.write('create', null, jsonb_build_object('organization','Penn State','lab','Controlled Environment Lab',
  'contact', jsonb_build_object('name','Dr. Alex Morgan','email','Alex.Morgan@crm-test.invalid'), 'title','Greenhouse irrigation system',
  'source','website_quote','stage','quote_sent','owner_id',crm_test.uid('berkley'),'hardware_estimate',18500,'software_annual_estimate',2400,
  'next_action','Follow up on the quote','due_on','2027-01-06','note','Quote sent.','quote_request_id','c2121212-1212-4121-8121-121212121210'), request);
 perform crm_test.same(result->>'version', '1', 'New lead version');
 result := crm_test.write('create', null, jsonb_build_object('organization','Penn State'), request);
 perform crm_test.same(result->>'replayed', 'true', 'Repeated create is a replay');
 perform crm_test.same((select count(*)::text from public.crm_opportunities), '1', 'One lead from one request');
 perform crm_test.same(crm_test.summary(null,'intake_unassigned'), '0', 'Request left the queue');
 perform crm_test.same((select status||':'||(opportunity_id is not null) from public.crm_quote_intake where quote_request_id='c2121212-1212-4121-8121-121212121210'), 'assigned:true', 'Request linked');
 -- A second lead cannot claim the same request, and the refusal saves nothing.
 perform crm_test.fails(format($q$select crm_test.write('create', null, jsonb_build_object('organization','Second Claim University','owner_id',%L,'next_action','Call','due_on','2027-01-06','quote_request_id','c2121212-1212-4121-8121-121212121210'))$q$, crm_test.uid('berkley')), '23505');
 perform crm_test.same((select count(*)::text from public.crm_organizations), '1', 'Refused claim left no organization');

 perform crm_test.write('create', null, jsonb_build_object('organization','UMass Amherst','lab','Plant Stress Physiology Lab',
  'contact', jsonb_build_object('name','Dr. Jamie Rivera'), 'source','personal_contact','stage','quote_sent','funding_status','grant_pending',
  'owner_id',crm_test.uid('berkley'),'next_action','Check on the grant application','due_on','2027-01-15'));

 -- As of Dec 19, 2026: two open, none due, two quotes sent, one grant pending, both Berkley's.
 perform crm_test.same(crm_test.summary('2026-12-19','today'), '2026-12-19', 'As-of day');
 perform crm_test.same(crm_test.summary('2026-12-19','open_leads'), '2', 'Open leads');
 perform crm_test.same(crm_test.summary('2026-12-19','due_now'), '0', 'Due now on Dec 19');
 perform crm_test.same(crm_test.summary('2026-12-19','quotes_sent'), '2', 'Quotes sent');
 perform crm_test.same(crm_test.summary('2026-12-19','grant_pending'), '1', 'Grant pending');
 perform crm_test.same(crm_test.summary('2026-12-19','open_hardware_total'), '18500.00', 'Hardware total covers only known estimates');
 perform crm_test.same(crm_test.summary('2026-12-19','open_hardware_known'), '1', 'Leads with a hardware estimate');
 perform crm_test.same((select count(*)::text from public.crm_leads where owner_id=crm_test.uid('berkley') and not is_closed), '2', 'Both owned by Berkley');
 -- The day before, the day, and the day after.
 perform crm_test.same(crm_test.summary('2027-01-05','due_now')||'/'||crm_test.summary('2027-01-05','upcoming'), '0/2', 'Jan 5');
 perform crm_test.same(crm_test.summary('2027-01-06','due_today')||'/'||crm_test.summary('2027-01-06','due_now')||'/'||crm_test.summary('2027-01-06','upcoming'), '1/1/1', 'Jan 6');
 perform crm_test.same(crm_test.summary('2027-01-07','overdue')||'/'||crm_test.summary('2027-01-07','due_today'), '1/0', 'Jan 7');
 perform crm_test.same((select string_agg(organization_name, ',' order by due_on, organization_name, id) from public.crm_leads where not is_closed), 'Penn State,UMass Amherst', 'Queue order');

 -- Penn State on Jan 6: the outcome is required, and a refused save changes nothing.
 perform crm_test.fails(format($q$select crm_test.write('follow_up','Penn State', jsonb_build_object('owner_id',%L,'next_action','Send the revised quote','due_on','2027-01-20'))$q$, crm_test.uid('ej')), '22023');
 perform crm_test.fails($q$select crm_test.write('follow_up','Penn State', '{"note":"Spoke, nothing new."}')$q$, '22023');
 penn := crm_test.lead('Penn State');
 perform crm_test.same(penn.version::text||'/'||penn.owner_id::text||'/'||penn.due_on::text, '1/'||crm_test.uid('berkley')::text||'/2027-01-06', 'Unchanged after refusals');

 request := gen_random_uuid();
 result := crm_test.write('follow_up','Penn State', jsonb_build_object('note','Spoke with Dr. Morgan. They want a revised quote for 64 pots.',
  'owner_id',crm_test.uid('ej'),'next_action','Send the revised quote','due_on','2027-01-20'), request);
 perform crm_test.same(result->>'version', '2', 'Follow-up version');
 penn := crm_test.lead('Penn State');
 perform crm_test.same(penn.owner_id::text||'/'||penn.next_action||'/'||penn.due_on::text||'/'||penn.stage, crm_test.uid('ej')::text||'/Send the revised quote/2027-01-20/quote_sent', 'After the follow-up');
 perform crm_test.same((select count(*)::text from public.crm_tasks where opportunity_id=penn.id and status='open'), '1', 'One open task');
 perform crm_test.same((select outcome||'/'||owner_id::text||'/'||completed_by::text from public.crm_tasks where opportunity_id=penn.id and status='done'),
  'Spoke with Dr. Morgan. They want a revised quote for 64 pots./'||crm_test.uid('berkley')::text||'/'||crm_test.uid('berkley')::text, 'The finished task keeps its owner and outcome');
 perform crm_test.same((select detail->'owner'->>'from_name'||'→'||(detail->'owner'->>'to_name')||'|'||(detail->'completed_task'->>'title')||'|'||(detail->'next_task'->>'owner_name')||'|'||(detail->>'actor_name')
  from public.crm_activities where opportunity_id=penn.id and kind='follow_up'), 'Berkley→EJ|Follow up on the quote|EJ|Berkley', 'History names both owners');
 perform crm_test.same((select detail->'owner'->>'to_name' from public.crm_activities where opportunity_id=penn.id and kind='created'), 'Berkley', 'Earlier history untouched');
 -- The same save again (a retry after a lost answer): one history line, same version, not stale.
 result := crm_test.write('follow_up','Penn State', jsonb_build_object('note','Spoke with Dr. Morgan. They want a revised quote for 64 pots.',
  'owner_id',crm_test.uid('ej'),'next_action','Send the revised quote','due_on','2027-01-20'), request, 1);
 perform crm_test.same((result->>'replayed')||'/'||(result->>'version'), 'true/2', 'Retried follow-up');
 perform crm_test.same((select count(*)::text from public.crm_activities where opportunity_id=penn.id and kind='follow_up'), '1', 'One follow-up recorded');
 -- A save made from the copy opened before that change.
 perform crm_test.fails(format($q$select crm_test.write('edit','Penn State', jsonb_build_object('owner_id',%L), gen_random_uuid(), 1)$q$, crm_test.uid('berkley')), 'PT409');
 perform crm_test.same((crm_test.lead('Penn State')).owner_id::text, crm_test.uid('ej')::text, 'Stale save did not overwrite');
 perform crm_test.same(crm_test.summary('2027-01-06','due_now')||'/'||crm_test.summary('2027-01-06','upcoming'), '0/2', 'Jan 6 after the follow-up');

 -- UMass on Jan 15: funding moves, the stage does not.
 perform crm_test.same(crm_test.summary('2027-01-15','due_today'), '1', 'UMass due on Jan 15');
 perform crm_test.write('follow_up','UMass Amherst', '{"note":"Award letter expected in March.","funding_status":"grant_awarded","next_action":"Confirm the purchase order","due_on":"2027-03-15"}');
 umass := crm_test.lead('UMass Amherst');
 perform crm_test.same(umass.stage||'/'||umass.funding_status||'/'||umass.due_on::text||'/'||umass.owner_id::text, 'quote_sent/grant_awarded/2027-03-15/'||crm_test.uid('berkley')::text, 'UMass after the check-in');
 perform crm_test.same((select detail->'funding'->>'from'||'→'||(detail->'funding'->>'to') from public.crm_activities where opportunity_id=umass.id and kind='follow_up'), 'grant_pending→grant_awarded', 'Funding change recorded');
 perform crm_test.same(crm_test.summary('2027-01-15','grant_pending')||'/'||crm_test.summary('2027-01-15','quotes_sent'), '0/2', 'Counts after funding change');

 -- A note and an edit that changes nothing.
 perform crm_test.fails($q$select crm_test.write('note','UMass Amherst','{"note":"  "}')$q$, '22023');
 perform crm_test.write('note','UMass Amherst','{"note":"Prefers email."}');
 result := crm_test.write('edit','UMass Amherst','{"stage":"quote_sent"}');
 perform crm_test.same((result->>'unchanged')||'/'||(result->>'version'), 'true/2', 'Edit with no change');
 -- An edit that corrects the contact and adds an estimate.
 perform crm_test.write('edit','UMass Amherst','{"organization":"UMass Amherst","lab":"Plant Stress Physiology Lab","contact":{"name":"Dr. Jamie Rivera","email":"jamie.rivera@crm-test.invalid"},"hardware_estimate":9200}');
 umass := crm_test.lead('UMass Amherst');
 perform crm_test.same(umass.contact_email||'/'||umass.hardware_estimate::text||'/'||umass.version::text, 'jamie.rivera@crm-test.invalid/9200.00/3', 'Edited lead');
 perform crm_test.same((select count(*)::text from public.crm_contacts where organization_id=umass.organization_id), '1', 'Contact corrected, not duplicated');

 -- Won: no reminder is left pending.
 perform crm_test.write('follow_up','Penn State','{"note":"Purchase order received.","stage":"won"}');
 penn := crm_test.lead('Penn State');
 perform crm_test.same(penn.stage||'/'||(penn.closed_at is not null)||'/'||penn.close_reason||'/'||coalesce(penn.next_action,'none'), 'won/true/Purchase order received./none', 'Won lead');
 perform crm_test.same((select count(*)::text from public.crm_tasks where opportunity_id=penn.id and status='open'), '0', 'No open task on a won lead');
 perform crm_test.same(crm_test.summary('2027-01-20','open_leads')||'/'||crm_test.summary('2027-01-20','won')||'/'||crm_test.summary('2027-01-20','won_customers')||'/'||crm_test.summary('2027-01-20','due_now'), '1/1/1/0', 'Counts after the win');
 perform crm_test.same(crm_test.summary('2027-01-20','open_hardware_total'), '9200.00', 'A closed lead leaves the open estimate');
 perform crm_test.fails($q$select crm_test.write('follow_up','Penn State','{"note":"Again","stage":"lost"}')$q$, '22023');
 -- Lost by an edit: the open reminder is cancelled.
 perform crm_test.write('edit','UMass Amherst','{"stage":"lost","close_reason":"Grant not funded"}');
 umass := crm_test.lead('UMass Amherst');
 perform crm_test.same((select string_agg(status, ',' order by created_at) from public.crm_tasks where opportunity_id=umass.id), 'done,cancelled', 'Lost lead tasks');
 perform crm_test.same(crm_test.summary('2027-01-20','open_leads')||'/'||crm_test.summary('2027-01-20','closed')||'/'||crm_test.summary('2027-01-20','lost'), '0/2/1', 'Counts after the loss');
 -- Reopen needs a new next step.
 perform crm_test.fails($q$select crm_test.write('reopen','Penn State','{"stage":"qualified"}')$q$, '22023');
 perform crm_test.fails($q$select crm_test.write('reopen','Penn State','{"stage":"lost","next_action":"x","due_on":"2027-02-01"}')$q$, '22023');
 perform crm_test.same((crm_test.lead('Penn State')).stage, 'won', 'Still won after refused reopen');
 perform crm_test.write('reopen','Penn State','{"stage":"qualified","note":"Second greenhouse approved.","next_action":"Scope the second system","due_on":"2027-02-01"}');
 penn := crm_test.lead('Penn State');
 perform crm_test.same(penn.stage||'/'||(penn.closed_at is null)||'/'||penn.next_action||'/'||penn.owner_id::text, 'qualified/true/Scope the second system/'||crm_test.uid('ej')::text, 'Reopened lead');
 -- One history line per save. (Every save in this file shares one transaction time, so the test counts kinds instead of reading their order.)
 perform crm_test.same((select string_agg(kind||'×'||n, ',' order by kind) from (select kind, count(*) as n from public.crm_activities where opportunity_id=penn.id group by kind) kinds),
  'created×1,follow_up×2,reopened×1', 'Penn State history');
 perform crm_test.same((select count(*)::text from public.crm_tasks where opportunity_id=penn.id and status='open'), '1', 'One open task after reopening');
 -- Staff read through the API role but cannot write the tables directly.
 perform crm_test.fails($q$update public.crm_opportunities set stage='won'$q$, '42501');
 perform crm_test.fails($q$insert into public.crm_tasks(project_id,opportunity_id,title,due_on) select project_id,id,'Second reminder','2027-02-02' from public.crm_opportunities limit 1$q$, '42501');
 perform crm_test.fails($q$delete from public.crm_activities$q$, '42501');
 perform crm_test.fails($q$select * from public.crm_requests$q$, '42501');
 perform crm_test.fails($q$select public.crm_staff_name('22222222-2222-4222-8222-222222222222', auth.uid())$q$, '42501');
end $$;
reset role;
insert into crm_test.ids select 'penn', id from public.crm_opportunities where title='Greenhouse irrigation system';
-- The schema itself allows one open task per lead, whoever writes.
select crm_test.fails($q$insert into public.crm_tasks(project_id,opportunity_id,title,due_on) select project_id,id,'Second reminder','2027-02-02' from public.crm_opportunities where title='Greenhouse irrigation system'$q$, '23505');
select crm_test.fails($q$update public.crm_opportunities set stage='won' where title='Greenhouse irrigation system'$q$, '23514');

-- ---------------------------------------------------------------- everyone else is refused
select crm_test.act_as('unlisted_admin');
do $$ begin
 if not public.is_portal_admin('22222222-2222-4222-8222-222222222222') then raise exception 'Reproduction lacks the admin role'; end if;
end $$;
select crm_test.assert_blocked(); reset role;
select crm_test.act_as('researcher'); select crm_test.assert_blocked(); reset role;
select crm_test.act_as('viewer'); select crm_test.assert_blocked(); reset role;
select crm_test.act_as('nobody'); select crm_test.assert_blocked(); reset role;
-- Staff of another project: blocked here, and their own pipeline is separate.
select crm_test.act_as('other'); select crm_test.assert_blocked();
do $$ declare result jsonb; begin
 result := public.crm_write_lead('c2121212-1212-4121-8121-121212121299', gen_random_uuid(), 'create', null, null,
  jsonb_build_object('organization','Penn State','owner_id',crm_test.uid('other'),'next_action','Call','due_on','2027-01-06'));
 perform crm_test.same((select count(*)::text from public.crm_leads), '1', 'Other project sees only its own lead');
 perform crm_test.same(public.crm_pipeline_summary('c2121212-1212-4121-8121-121212121299','2027-01-06')->>'open_leads', '1', 'Other project count');
 -- A lead id from the first project is not reachable through this project.
 perform crm_test.fails(format($q$select public.crm_write_lead('c2121212-1212-4121-8121-121212121299', gen_random_uuid(), 'note', %L, null, '{"note":"Cross-project"}')$q$,
  (select id from crm_test.ids where label='penn')), 'P0002');
 -- Nor can its staff be made owners here.
 perform crm_test.fails(format($q$select public.crm_write_lead('c2121212-1212-4121-8121-121212121299', gen_random_uuid(), 'create', null, null,
  jsonb_build_object('organization','Borrowed Owner University','owner_id',%L,'next_action','Call','due_on','2027-01-06'))$q$, crm_test.uid('berkley')), '22023');
end $$;
reset role;
select crm_test.act_as('berkley');
do $$ begin
 perform crm_test.same((select count(*)::text from public.crm_leads), '2', 'First project sees only its own leads');
 perform crm_test.same((select count(*)::text from public.crm_organizations where name='Penn State'), '1', 'Same organization name in two projects stays separate');
end $$;
reset role;
-- Signed out: nothing is granted at all.
set local role anon;
select crm_test.fails($q$select * from public.crm_leads$q$, '42501');
select crm_test.fails($q$select * from public.crm_opportunities$q$, '42501');
select crm_test.fails($q$select public.crm_pipeline_summary('22222222-2222-4222-8222-222222222222')$q$, '42501');
select crm_test.fails($q$select public.crm_write_lead('22222222-2222-4222-8222-222222222222', gen_random_uuid(), 'create', null, null, '{"organization":"Anonymous"}')$q$, '42501');
select crm_test.fails($q$select public.crm_business_today()$q$, '42501');
reset role;
-- A session with no identity.
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
set local role authenticated;
select crm_test.fails($q$select public.crm_pipeline_summary('22222222-2222-4222-8222-222222222222')$q$, '42501');
do $$ begin perform crm_test.same((select count(*)::text from public.crm_leads), '0', 'Empty identity reads nothing'); end $$;
reset role;

-- ---------------------------------------------------------------- website requests are captured once
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $$
declare first record; second record;
 submission jsonb := jsonb_build_object('project_id','22222222-2222-4222-8222-222222222222','name','A. Lee','email','lee@crm-test.invalid',
  'organization','Sample University','application','Greenhouse study','message','Synthetic request for a 100-pot system');
begin
 select * into first from public.save_public_quote_submission(submission, repeat('c', 40), 'sales@crm-test.invalid');
 select * into second from public.save_public_quote_submission(submission, repeat('c', 40), 'sales@crm-test.invalid');
 perform crm_test.same(second.request_id::text||'/'||second.duplicate, first.request_id::text||'/true', 'Same submission returns the same request');
 perform crm_test.same((select count(*)::text from public.crm_quote_intake where quote_request_id=first.request_id), '1', 'One intake row for one request');
 perform crm_test.same((select status from public.crm_quote_intake where quote_request_id=first.request_id), 'unassigned', 'New request waits in the queue');
 -- Running the capture again for the same request adds nothing.
 insert into public.crm_quote_intake(project_id, quote_request_id) values ('22222222-2222-4222-8222-222222222222', first.request_id) on conflict do nothing;
 perform crm_test.same((select count(*)::text from public.crm_quote_intake where project_id='22222222-2222-4222-8222-222222222222' and status='unassigned'), '1', 'Queue length');
 insert into crm_test.ids values ('lee', first.request_id);
end $$;

-- The public quote form never fails because of the pipeline. With the queue unable to take a row,
-- the request is still saved with its inbox thread, and it can be queued afterwards.
alter table public.crm_quote_intake add constraint crm_test_queue_refuses_rows check (status <> 'unassigned') not valid;
do $$
declare saved record; threads integer;
begin
 select * into saved from public.save_public_quote_submission(jsonb_build_object('project_id','22222222-2222-4222-8222-222222222222','name','Q. Unqueued',
  'email','unqueued@crm-test.invalid','application','Field trial','message','Synthetic request while the queue is unavailable'), repeat('d', 40), 'sales@crm-test.invalid');
 if saved.request_id is null or saved.duplicate then raise exception 'A queue failure stopped the public quote request'; end if;
 select count(*) into threads from public.support_threads where quote_request_id = saved.request_id;
 perform crm_test.same(threads::text, '1', 'The inbox thread is still created');
 perform crm_test.same((select count(*)::text from public.crm_quote_intake where quote_request_id = saved.request_id), '0', 'Nothing was queued while the queue refused rows');
 insert into crm_test.ids values ('unqueued', saved.request_id);
end $$;
alter table public.crm_quote_intake drop constraint crm_test_queue_refuses_rows;
-- The migration's backfill statement, run again for this test's requests, queues what was missed and nothing twice.
insert into public.crm_quote_intake (project_id, quote_request_id, status, received_at, handled_at)
select quote.project_id, quote.id, case when quote.status in ('won', 'lost', 'closed') then 'dismissed' else 'unassigned' end, quote.created_at,
  case when quote.status in ('won', 'lost', 'closed') then now() end
from public.quote_requests quote where quote.email like '%@crm-test.invalid' on conflict do nothing;
do $$
declare missed uuid := (select id from crm_test.ids where label='unqueued');
begin
 perform crm_test.same((select status from public.crm_quote_intake where quote_request_id = missed), 'unassigned', 'The missed request is queued by the backfill');
 perform crm_test.same((select count(*)::text from public.crm_quote_intake where project_id='22222222-2222-4222-8222-222222222222' and status='unassigned'), '2', 'The backfill queued nothing twice');
 -- Keep the rest of this test on the two requests it expects.
 delete from public.quote_requests where id = missed;
end $$;

insert into public.quote_requests(id,name,email,application,message) values
 ('c2121212-1212-4121-8121-121212121211','J. Taylor','taylor@crm-test.invalid','Field trial','Synthetic request');
insert into crm_test.ids values ('taylor','c2121212-1212-4121-8121-121212121211');

select crm_test.act_as('ej');
do $$
declare lee uuid := (select id from crm_test.ids where label='lee'); taylor uuid := (select id from crm_test.ids where label='taylor');
 penn uuid := (select id from crm_test.ids where label='penn'); request uuid := gen_random_uuid(); result jsonb;
begin
 perform crm_test.same(crm_test.summary(null,'intake_unassigned'), '2', 'Two requests waiting');
 perform crm_test.same((select string_agg(q.name, ',' order by q.name) from public.crm_quote_intake i join public.quote_requests q on q.id=i.quote_request_id where i.status='unassigned'), 'A. Lee,J. Taylor', 'Queue shows the requests');
 -- Set aside, bring back, then link to an existing lead; the same click twice links once.
 perform public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', gen_random_uuid(), taylor, 'dismiss');
 perform crm_test.same(crm_test.summary(null,'intake_unassigned'), '1', 'Set aside leaves the queue');
 perform public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', gen_random_uuid(), taylor, 'restore');
 perform public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', request, taylor, 'link', penn);
 result := public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', request, taylor, 'link', penn);
 perform crm_test.same(result->>'replayed', 'true', 'Repeated link is a replay');
 perform crm_test.same((select count(*)::text from public.crm_activities where opportunity_id=penn and kind='quote_linked'), '1', 'Linked once');
 perform crm_test.fails(format($q$select public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', gen_random_uuid(), %L, 'link', %L)$q$, taylor, penn), '23505');
 perform crm_test.fails(format($q$select public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', gen_random_uuid(), %L, 'dismiss')$q$, taylor), '23505');
 perform crm_test.fails(format($q$select public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', gen_random_uuid(), %L, 'link', gen_random_uuid())$q$, lee), '22023');
 perform crm_test.fails($q$select public.crm_resolve_intake('22222222-2222-4222-8222-222222222222', gen_random_uuid(), gen_random_uuid(), 'dismiss')$q$, 'P0002');
 perform crm_test.same((select count(*)::text from public.crm_quote_intake where opportunity_id=penn), '2', 'Two requests on Penn State');

 -- Deleting a website request takes its link away and leaves the lead and its history.
 if not public.delete_quote_request('22222222-2222-4222-8222-222222222222', taylor) then raise exception 'Approved deletion failed'; end if;
 perform crm_test.same((select count(*)::text from public.crm_quote_intake where quote_request_id=taylor), '0', 'Link removed with the request');
 perform crm_test.same((select count(*)::text from public.crm_opportunities where id=penn), '1', 'Lead kept');
 perform crm_test.same((select count(*)::text from public.crm_activities where opportunity_id=penn and kind in ('created','follow_up','reopened','quote_linked')), '5', 'History kept');
 perform crm_test.same((select body||'/'||(detail->>'actor_name') from public.crm_activities where opportunity_id=penn and kind='quote_unlinked'), 'The linked website request was deleted./EJ', 'Deletion noted on the lead');
 -- Deleting a request nobody assigned changes no lead.
 if not public.delete_quote_request('22222222-2222-4222-8222-222222222222', lee) then raise exception 'Approved deletion failed'; end if;
 perform crm_test.same(crm_test.summary(null,'intake_unassigned'), '0', 'Queue empty');
end $$;

-- ---------------------------------------------------------------- import, and leads past the first page
do $$
declare result jsonb; request uuid := gen_random_uuid(); n integer;
 rows jsonb := (select jsonb_agg(jsonb_build_object('organization', 'Imported Org '||lpad(i::text, 2, '0'), 'source', 'import',
   'owner_id', crm_test.uid(case when i % 2 = 0 then 'ej' else 'berkley' end), 'next_action', 'Introduce ExactH2O',
   'due_on', (date '2027-02-01' + (i % 20))::text, 'hardware_estimate', case when i % 3 = 0 then 1000 end) order by i) from generate_series(1, 58) i);
begin
 perform crm_test.fails($q$select public.crm_import_leads('22222222-2222-4222-8222-222222222222', gen_random_uuid(), '[]')$q$, '22023');
 -- One bad row stops the whole file and names the row.
 begin
  perform public.crm_import_leads('22222222-2222-4222-8222-222222222222', gen_random_uuid(), rows || '[{"organization":"No Next Step University"}]'::jsonb);
  raise exception 'A file with a bad row was imported';
 exception when invalid_parameter_value then
  if sqlerrm not like 'Row 59: %' then raise exception 'Unexpected import refusal: %', sqlerrm; end if;
 end;
 perform crm_test.same((select count(*)::text from public.crm_leads), '2', 'Nothing imported from the refused file');
 result := public.crm_import_leads('22222222-2222-4222-8222-222222222222', request, rows);
 perform crm_test.same(result->>'created', '58', 'Imported rows');
 result := public.crm_import_leads('22222222-2222-4222-8222-222222222222', request, rows);
 perform crm_test.same((result->>'replayed')||'/'||(result->>'created'), 'true/58', 'Repeated import is a replay');
 -- Counts cover every lead, not a page of them. Penn State was reopened above, UMass is lost.
 perform crm_test.same(crm_test.summary('2026-12-19','open_leads')||'/'||crm_test.summary('2026-12-19','closed'), '59/1', 'Counts past the first page');
 perform crm_test.same(crm_test.summary('2026-12-19','open_hardware_total')||'/'||crm_test.summary('2026-12-19','open_hardware_known'), '37500.00/20', 'Estimates over every open lead');
 perform crm_test.same((select count(*)::text from public.crm_leads where not is_closed), '59', 'Every open lead is readable');
 -- The second page of the list as the portal reads it: 40 rows in, in due-date order, no repeats.
 select count(*) into n from (select id from public.crm_leads where not is_closed order by due_on, organization_name, id offset 40 limit 40) page;
 perform crm_test.same(n::text, '19', 'Rows after the first 40');
 perform crm_test.same((select (min(due_on) >= (select max(due_on) from (select due_on from public.crm_leads where not is_closed order by due_on, organization_name, id limit 40) first))::text
  from (select due_on from public.crm_leads where not is_closed order by due_on, organization_name, id offset 40 limit 40) rest), 'true', 'Pages continue the same order');
 perform crm_test.same((select organization_name from public.crm_leads where search_text like '%imported org 57%'), 'Imported Org 57', 'Search reaches a lead past the first page');
 perform crm_test.same((select count(*)::text from public.crm_activities where kind='imported'), '58', 'Each imported lead has its first history line');
 perform crm_test.same((select count(*)::text from public.crm_leads where owner_id=crm_test.uid('ej') and not is_closed), '30', 'Owner filter over every lead');
end $$;
reset role;

-- ---------------------------------------------------------------- access follows the role and the roster
update public.portal_access set role='researcher' where user_id=crm_test.uid('berkley') and project_id='22222222-2222-4222-8222-222222222222';
select crm_test.act_as('berkley'); select crm_test.assert_blocked(); reset role;
select crm_test.act_as('ej');
do $$ begin
 -- A demoted account is no longer offered as an owner; the leads and history it had are still there.
 perform crm_test.same((select string_agg(display_name, ',') from public.crm_staff('22222222-2222-4222-8222-222222222222')), 'EJ', 'Owners after a demotion');
 perform crm_test.same((select count(*)::text from public.crm_leads where owner_id=crm_test.uid('berkley')), '30', 'Leads keep their owner');
 perform crm_test.fails(format($q$select crm_test.write('create', null, jsonb_build_object('organization','Demoted Owner University','owner_id',%L,'next_action','Call','due_on','2027-01-06'))$q$, crm_test.uid('berkley')), '22023');
end $$;
reset role;
update public.portal_access set role='admin' where user_id=crm_test.uid('berkley') and project_id='22222222-2222-4222-8222-222222222222';
delete from public.sales_support_staff where user_id=crm_test.uid('berkley');
select crm_test.act_as('berkley'); select crm_test.assert_blocked(); reset role;
select crm_test.act_as('ej');
do $$ begin
 -- Off the roster: the history still names who did the work.
 perform crm_test.same((select detail->>'actor_name' from public.crm_activities where opportunity_id=(select id from crm_test.ids where label='penn') and kind='created'), 'Berkley', 'History keeps the name it was written with');
end $$;
reset role;

do $$
declare crm_object text; crm_function text;
begin
 foreach crm_object in array array['crm_organizations','crm_labs','crm_contacts','crm_opportunities','crm_tasks','crm_activities','crm_quote_intake','crm_requests'] loop
  if has_table_privilege('authenticated','public.'||crm_object,'insert') or has_table_privilege('authenticated','public.'||crm_object,'update')
   or has_table_privilege('authenticated','public.'||crm_object,'delete') or has_table_privilege('anon','public.'||crm_object,'select')
   or not has_table_privilege('service_role','public.'||crm_object,'insert')
   or not (select relrowsecurity from pg_class where oid=('public.'||crm_object)::regclass)
  then raise exception 'Grants on % are unsafe', crm_object; end if;
 end loop;
 if has_table_privilege('anon','public.crm_leads','select') or has_table_privilege('authenticated','public.crm_leads','insert') then raise exception 'Grants on crm_leads are unsafe'; end if;
 for crm_function in select p.oid::regprocedure::text from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'crm\_%' loop
  if has_function_privilege('anon', crm_function, 'execute') then raise exception 'anon can execute %', crm_function; end if;
  if crm_function ~ 'crm_(is_eligible_owner|staff_name|task_detail|resolve_customer|create_lead_internal|capture_quote_request|note_deleted_quote_request)\('
   and has_function_privilege('authenticated', crm_function, 'execute') then raise exception 'authenticated can execute %', crm_function; end if;
 end loop;
end $$;
rollback;
