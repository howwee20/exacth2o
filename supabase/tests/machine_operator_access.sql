-- Always rolls back temporary role changes, including when run directly.
begin;
-- Run with psql in an explicit rollback-only transaction as postgres after the migration.
-- No commands, experiments or measurements are written.
do $$
declare u uuid; p constant uuid:='22222222-2222-4222-8222-222222222222'; e text; total int; actual int; d record;
begin
 select count(distinct project_id) into total from public.devices where project_id <> '44444444-4444-4444-8444-444444444441'::uuid;
 select user_id into strict u from public.walker_researcher_access where user_id not in (select user_id from public.portal_access where role='admin') limit 1;
 select lower(email) into strict e from auth.users where id=u;
 perform set_config('request.jwt.claim.sub',u::text,true);
 if public.walker_water_rules_admin() then raise exception 'researcher gained rules access';end if;
 insert into public.portal_access(user_id,project_id,email,role,access_scope) values(u,p,e,'admin','project')
 on conflict(user_id,project_id) do update set role='admin',access_scope='project';
 select count(*) into actual from public.portal_access a where a.user_id=u and a.role='admin' and a.project_id in (select project_id from public.devices);
 if actual<>total or not public.walker_water_rules_admin() then raise exception 'incomplete grants';end if;
 for d in select * from public.devices where project_id <> '44444444-4444-4444-8444-444444444441'::uuid loop
 if not public.has_system_admin_installation_access(d.project_id,d.id,'export') then raise exception 'missing machine admin';end if;
 end loop;
 update public.portal_access set role='viewer' where project_id=p and user_id=u;
 if exists(select from public.portal_access where user_id=u and role='admin') or public.walker_water_rules_admin() then raise exception 'inherited privilege survived demotion';end if;
 if not exists(select from public.portal_access where user_id=u and project_id=p and role='viewer') then raise exception 'viewer not retained';end if;
 if not (public.walker_study_setup_access()->>'can_open_autopair')::boolean then raise exception 'independent Walker researcher grant lost';end if;
 delete from public.walker_researcher_access where user_id=u;
 if exists(select from public.portal_access where user_id=u and project_id='33333333-3333-4333-8333-333333333331') then raise exception 'researcher access survived revocation';end if;
end $$;

rollback;
