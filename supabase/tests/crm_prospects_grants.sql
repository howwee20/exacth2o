-- Run against a disposable database after all migrations. No real contacts or outbound actions.
begin;
insert into auth.users(id,email) values
 ('d2121212-1212-4121-8121-121212121201','staff@research-test.invalid'),
 ('d2121212-1212-4121-8121-121212121202','outsider@research-test.invalid');
insert into public.portal_access(project_id,user_id,email,role)
 select '22222222-2222-4222-8222-222222222222',id,email,'admin' from auth.users where email in ('staff@research-test.invalid','outsider@research-test.invalid');
insert into public.sales_support_staff(project_id,user_id) values ('22222222-2222-4222-8222-222222222222','d2121212-1212-4121-8121-121212121201');
insert into public.crm_prospects(project_id,id,source,row_num,source_url,name,institution,fields,headline,search_text)
 values ('22222222-2222-4222-8222-222222222222','contacts:99101','contacts',99101,'https://example.org','Example PI','Demo lab','{}','Water use','example pi demo lab water use'),
 ('22222222-2222-4222-8222-222222222222','awards:99101','awards',99101,'https://example.org','Example PI','Demo lab','{}','Award','example pi demo lab award');
set local role authenticated;
do $test$
declare
  p uuid:='22222222-2222-4222-8222-222222222222';
  actor uuid:='d2121212-1212-4121-8121-121212121201';
  req uuid:=gen_random_uuid(); g uuid:=gen_random_uuid(); r jsonb; d jsonb; start_count int;
begin
  perform set_config('request.jwt.claim.sub','d2121212-1212-4121-8121-121212121202',true);
  begin perform public.crm_prospect_page(p,'','','',0); raise exception 'Unlisted admin can see contacts'; exception when insufficient_privilege then null; end;
  begin perform public.crm_save_proposal(p,g,0,'{}'); raise exception 'Unlisted admin can write'; exception when insufficient_privilege then null; end;
  begin perform 1 from public.crm_prospects; raise exception 'Direct table access'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  begin perform public.crm_grant_options(gen_random_uuid(),''); raise exception 'Wrong project'; exception when insufficient_privilege then null; end;
  assert (public.crm_prospect_page(p,'pi example','contacts','',0)->>'total')::int>=1;
  assert public.crm_prospect_detail(p,'contacts:99101')->>'name'='Example PI';
  perform public.crm_review_prospect(p,'contacts:99101',1,'shortlist','Test only');
  begin perform public.crm_review_prospect(p,'contacts:99101',1,'hold',''); raise exception 'Stale write'; exception when serialization_failure then null; end;
  r:=public.crm_prospect_lead(p,'contacts:99101',2,req,jsonb_build_object('organization','Demo lab','title','Pilot',
    'owner_id',actor,'next_action','Follow up','due_on',current_date,'source','import'));
  assert public.crm_prospect_lead(p,'contacts:99101',2,req,'{}')->>'opportunity_id'=r->>'opportunity_id';
  begin perform public.crm_prospect_lead(p,'contacts:99101',2,gen_random_uuid(),'{}'); raise exception 'Second lead'; exception when serialization_failure then null; end;
  start_count:=(public.crm_grant_page(p,'','',false,0)->>'confirmed')::int;
  d:=jsonb_build_object('title','Demo project','sponsor','Foundation','cycle','2027','institution','Demo lab',
    'reference','TEST-99101','owner_id',actor,'status','draft','links',jsonb_build_array(
      jsonb_build_object('kind','prospect','id','contacts:99101'),jsonb_build_object('kind','lead','id',r->>'opportunity_id')));
  perform public.crm_save_proposal(p,g,0,d);
  assert (public.crm_grant_page(p,'','',false,0)->>'confirmed')::int=start_count;
  begin perform public.crm_save_proposal(p,g,1,d||jsonb_build_object('confirmed_on',public.crm_business_today())); raise exception 'Missing evidence'; exception when invalid_parameter_value then null; end;
  d:=d||jsonb_build_object('confirmed_on',public.crm_business_today(),'evidence','Test email','status','submitted');
  perform public.crm_save_proposal(p,g,1,d);
  begin perform public.crm_save_proposal(p,g,1,d); raise exception 'Stale proposal'; exception when serialization_failure then null; end;
  begin perform public.crm_save_proposal(p,gen_random_uuid(),0,d); raise exception 'Reused reference'; exception when unique_violation then null; end;
  begin perform public.crm_save_proposal(p,gen_random_uuid(),0,d||'{"reference":"other"}'::jsonb); raise exception 'Duplicate identity'; exception when unique_violation then null; end;
  perform public.crm_save_proposal(p,g,2,d||'{"status":"awarded"}'::jsonb);
  assert (public.crm_grant_page(p,'','',false,0)->>'confirmed')::int=start_count+1;
  assert jsonb_array_length(public.crm_grant_page(p,'TEST-99101','awarded',true,0)->'rows'->0->'links')=2;
  assert jsonb_array_length(public.crm_grant_options(p,'Example PI'))>0;
  assert public.crm_prospect_detail(p,'contacts:99101')->'proposals'->>0='TEST-99101';
end $test$;
rollback;
