begin;
do $test$
declare
  portal constant uuid := '22222222-2222-4222-8222-222222222222';
  walker constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  admin_id uuid := gen_random_uuid();
  researcher_id uuid := gen_random_uuid();
  owned uuid := gen_random_uuid();
  admins_only uuid := gen_random_uuid();
  unowned uuid := gen_random_uuid();
  walker_study uuid := gen_random_uuid();
  separate_project uuid := gen_random_uuid();
  writes_before bigint;
begin
  -- Every registered irrigation device now inherits fleet admins. Use a
  -- separate project without a machine to exercise cross-project refusal.
  insert into public.projects(id,organization_id,name,slug)
    select separate_project,organization_id,'Isolated project','isolated-'||separate_project from public.projects where id=portal;
  insert into auth.users(id,email) values (admin_id, 'Owner-Admin-' || admin_id::text || '@Example.invalid'),
    (researcher_id, researcher_id::text || '@example.invalid');
  insert into public.portal_access(project_id,user_id,email,role,access_scope) values
    (portal,admin_id,'owner-admin-' || admin_id::text || '@example.invalid','admin','project'),
    (portal,researcher_id,researcher_id::text || '@example.invalid','researcher','project');
  insert into public.system_admin_installation_access(project_id,device_id,portal_project_id,user_id,capability,revoked_at)
    values (walker,device,portal,admin_id,'observe',null);
  insert into public.experiments(id,project_id,slug,name,mode,visible_to_roles,created_by) values
    (owned,portal,'owner-link-' || left(owned::text,8),'Owner link','observation',array['admin','researcher'],researcher_id),
    (admins_only,portal,'owner-link-' || left(admins_only::text,8),'Owner link admins','observation',array['admin'],admin_id),
    (unowned,portal,'owner-link-' || left(unowned::text,8),'Owner link legacy','observation',array['admin','researcher'],null);
  insert into public.walker_portal_experiments(id,name,sensor_ids,created_by) values (walker_study,'Owner link Walker',array[1],researcher_id);
  select count(*) into writes_before from public.experiments;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',researcher_id::text,true);
  begin
    perform public.portal_study_owners(portal);
    raise exception 'A researcher could read study owners';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.walker_study_owners();
    raise exception 'A Walker non-administrator could read study owners';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  begin
    perform public.portal_study_owners(separate_project);
    raise exception 'An administrator of one project could read another project''s owners';
  exception when insufficient_privilege then null;
  end;
  -- The same actor has a projected Walker administrator role.
  perform public.portal_study_owners(walker);
  if not exists(select from public.portal_study_owners(portal) o where o.study_id=owned and o.owner_email=researcher_id::text || '@example.invalid' and o.visible_to_roles @> array['researcher'])
    or not exists(select from public.portal_study_owners(portal) o where o.study_id=admins_only and o.owner_email='owner-admin-' || admin_id::text || '@example.invalid' and o.visible_to_roles = array['admin'])
    or not exists(select from public.portal_study_owners(portal) o where o.study_id=unowned and o.owner_email is null)
    or (select count(*) from public.portal_study_owners(portal) o where o.study_id in (owned,admins_only,unowned)) <> 3 then
    raise exception 'Study owners do not match the recorded creators';
  end if;
  if not exists(select from public.walker_study_owners() o where o.study_id=walker_study and o.owner_email=researcher_id::text || '@example.invalid')
    or (select count(*) from public.walker_study_owners() o where o.study_id=walker_study) <> 1 then
    raise exception 'Walker study owners do not match the recorded creators';
  end if;
  reset role;
  if (select count(*) from public.experiments) <> writes_before then raise exception 'Reading owners changed the experiments'; end if;
end $test$;
rollback;
