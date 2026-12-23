begin;
do $test$
declare
  portal constant uuid := '22222222-2222-4222-8222-222222222222';
  walker constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  admin_id uuid := gen_random_uuid();
  researcher_id uuid := gen_random_uuid();
  revoked_id uuid := gen_random_uuid();
begin
  insert into auth.users(id,email)
    select id,id::text || '@example.invalid' from unnest(array[admin_id,researcher_id,revoked_id]) id;
  insert into public.portal_access(project_id,user_id,email,role,access_scope)
    select portal,id,id::text || '@example.invalid','admin','project' from unnest(array[admin_id,revoked_id]) id;
  insert into public.system_admin_installation_access(project_id,device_id,portal_project_id,user_id,capability,revoked_at)
    values (walker,device,portal,admin_id,'observe',null),(walker,device,portal,revoked_id,'observe',now());
  insert into public.walker_researcher_access(user_id) values(researcher_id),(admin_id);
  -- Revoking the installation grant alone leaves an independent fleet grant.
  -- Remove the source admin role too and verify its derived Walker role disappears.
  if not exists(select from public.portal_access where project_id=walker and user_id=revoked_id and role='admin')
  then raise exception 'Fleet administrator was not projected onto Walker'; end if;
  delete from public.portal_access where project_id=portal and user_id=revoked_id;
  if exists(select from public.portal_access where project_id=walker and user_id=revoked_id)
  then raise exception 'Demoted administrator retained a Walker role'; end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',researcher_id::text,true);
  begin
    perform public.walker_observation_team();
    raise exception 'Walker researcher could read the admin directory';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',revoked_id::text,true);
  begin
    perform public.walker_observation_team();
    raise exception 'Revoked admin could read the Walker directory';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  if not exists(select from public.walker_observation_team() where email=researcher_id::text || '@example.invalid' and role='researcher')
    or not exists(select from public.walker_observation_team() where email=admin_id::text || '@example.invalid' and role='admin')
    or (select count(*) from public.walker_observation_team() where email=admin_id::text || '@example.invalid') <> 1
    or exists(select from public.walker_observation_team() where email=revoked_id::text || '@example.invalid') then
    raise exception 'Walker graph membership does not match active observation grants';
  end if;
  reset role;
end $test$;
rollback;
