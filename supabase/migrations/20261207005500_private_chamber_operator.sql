-- Chamber is a private installation. Its scoped operator remains independent of fleet administrators.
create or replace function public.refresh_machine_operator_roles(who uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare prior text:=current_setting('exacth2o.projecting_roles',true);
begin
 perform pg_advisory_xact_lock(hashtextextended('exacth2o.machine_operator_roles',0));
 perform set_config('exacth2o.projecting_roles','on',true);
 with admins as (
   select distinct g.user_id from public.machine_explicit_portal_grants g where g.role='admin' and g.access_scope='project' and (who is null or g.user_id=who)
 ), candidates as (
   select g.user_id,g.project_id,g.role,g.access_scope,2 as priority from public.machine_explicit_portal_grants g where who is null or g.user_id=who
   union all select a.user_id,d.project_id,'admin','project',1 from admins a cross join (select distinct project_id from public.devices where project_id <> '44444444-4444-4444-8444-444444444441'::uuid) d
   union all select w.user_id,'33333333-3333-4333-8333-333333333331'::uuid,'researcher','project',3 from public.walker_researcher_access w where who is null or w.user_id=who
 ), wanted as materialized (
   select distinct on (c.user_id,c.project_id) c.user_id,c.project_id,c.role,c.access_scope,lower(u.email) as email
   from candidates c join auth.users u on u.id=c.user_id where u.deleted_at is null and u.email is not null
   order by c.user_id,c.project_id,c.priority
 ), changed as (
   insert into public.portal_access as a (user_id,project_id,email,role,access_scope)
   select w.user_id,w.project_id,w.email,w.role,w.access_scope from wanted w
   left join public.portal_access x using(user_id,project_id)
   where x.id is null or (x.role,x.access_scope) is distinct from (w.role,w.access_scope)
   on conflict (project_id,user_id) do update set role=excluded.role,access_scope=excluded.access_scope,updated_at=now()
   returning 1
 )
 delete from public.portal_access a where (who is null or a.user_id=who)
   and not exists(select from wanted w where (w.user_id,w.project_id)=(a.user_id,a.project_id))
   and not exists(select from public.machine_explicit_portal_grants g where (g.user_id,g.project_id)=(a.user_id,a.project_id));
 perform set_config('exacth2o.projecting_roles',coalesce(prior,''),true);
end $$;

select public.refresh_machine_operator_roles();
create or replace function public.has_system_admin_installation_access(check_project_id uuid,check_device_id text,check_capability text default 'observe')
returns boolean language sql stable security definer set search_path='' as $$
 select check_project_id <> '44444444-4444-4444-8444-444444444441'::uuid and (exists(select from public.devices d join public.portal_access a on a.project_id=d.project_id
   where d.project_id=check_project_id and d.id=check_device_id and a.user_id=(select auth.uid()) and a.role='admin' and a.access_scope='project' and
   (check_capability in ('observe','export') or (check_capability in ('remote_view','remote_control') and d.id in ('lighting:beagle','gas-mixer:b827eb548a44'))))
 or exists(select from public.system_admin_installation_access g join public.portal_access a on a.project_id=g.portal_project_id and a.user_id=g.user_id and a.role='admin' and a.access_scope='project'
   where g.project_id=check_project_id and g.device_id=check_device_id and g.user_id=(select auth.uid()) and g.capability=check_capability and g.enabled and g.revoked_at is null))
$$;

create or replace function public.chamber_schedule_access(who uuid,requested_capability text default 'remote_control')
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(who='3f3338d4-c3c1-4dcb-ad75-6932c9036c2f'::uuid and requested_capability in ('remote_view','remote_control')
 and exists(select from public.gas_mixer_researcher_access a
   join public.portal_access pa on pa.user_id=a.user_id and pa.project_id='44444444-4444-4444-8444-444444444441'::uuid and pa.access_scope='gas_mixer'
   join auth.users u on u.id=a.user_id
   where a.user_id=who and a.enabled and a.revoked_at is null and (requested_capability='remote_view' or a.can_control)
   and u.deleted_at is null and (u.banned_until is null or u.banned_until<now())),false)
$$;
create or replace function public.has_gas_mixer_module_access(check_project_id uuid,check_device_id text,check_capability text default 'remote_view')
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(check_project_id='44444444-4444-4444-8444-444444444441'::uuid and check_device_id in ('lighting:beagle','gas-mixer:b827eb548a44')
 and public.chamber_schedule_access(auth.uid(),check_capability),false)
$$;
create or replace function public.has_gas_mixer_native_access(check_project_id uuid,check_device_id text,check_capability text default 'remote_view')
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(check_device_id='gas-mixer:b827eb548a44' and public.has_gas_mixer_module_access(check_project_id,check_device_id,check_capability),false)
$$;

-- Retain the audit trail for old control grants. Device agents use separate credentials.
update public.gas_mixer_researcher_access set enabled=false, revoked_at=coalesce(revoked_at,now()) where user_id<>'3f3338d4-c3c1-4dcb-ad75-6932c9036c2f'::uuid and enabled;
update public.system_admin_installation_access set enabled=false,revoked_at=coalesce(revoked_at,now()) where project_id='44444444-4444-4444-8444-444444444441'::uuid and enabled;
alter table public.portal_access add constraint chamber_scoped_operator_only check(project_id<>'44444444-4444-4444-8444-444444444441'::uuid or (user_id='3f3338d4-c3c1-4dcb-ad75-6932c9036c2f'::uuid and access_scope='gas_mixer' and role='researcher'));
alter table public.project_members add constraint chamber_has_no_general_project_members check(project_id<>'44444444-4444-4444-8444-444444444441'::uuid or user_id='3f3338d4-c3c1-4dcb-ad75-6932c9036c2f'::uuid);
