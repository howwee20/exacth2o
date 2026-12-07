-- Explicit grants remain the source of truth. Project the effective role into the
-- existing portal_access table so RLS, the portal and the native workers agree.
create table public.machine_explicit_portal_grants (
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null,
  role text not null, access_scope text not null,
  primary key(user_id,project_id)
);
alter table public.machine_explicit_portal_grants enable row level security;
revoke all on public.machine_explicit_portal_grants from public,anon,authenticated,service_role;
insert into public.machine_explicit_portal_grants
select p.user_id,p.project_id,p.role,p.access_scope from public.portal_access p
where not (p.project_id='ef09cfa5-2efe-49bb-b628-3272300092f7' and p.role='admin' and p.access_scope='project'
 and exists(select from public.portal_access a where a.user_id=p.user_id and a.role='admin' and a.access_scope='project' and a.project_id='22222222-2222-4222-8222-222222222222'));
-- Existing testbed copies required a Rhee admin grant. They must not outlive it.

create function public.refresh_machine_operator_roles(who uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare prior text:=current_setting('exacth2o.projecting_roles',true);
begin
 perform pg_advisory_xact_lock(hashtextextended('exacth2o.machine_operator_roles',0));
 perform set_config('exacth2o.projecting_roles','on',true);
 with admins as (
   select distinct g.user_id from public.machine_explicit_portal_grants g where g.role='admin' and g.access_scope='project' and (who is null or g.user_id=who)
 ), candidates as (
   select g.user_id,g.project_id,g.role,g.access_scope,2 as priority from public.machine_explicit_portal_grants g where who is null or g.user_id=who
   union all select a.user_id,d.project_id,'admin','project',1 from admins a cross join (select distinct project_id from public.devices) d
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
revoke all on function public.refresh_machine_operator_roles(uuid) from public,anon,authenticated,service_role;

create function public.machine_role_source_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare who uuid;
begin
 if current_setting('exacth2o.projecting_roles',true)='on' then return null; end if;
 if tg_table_name='devices' then perform public.refresh_machine_operator_roles();return null;end if;
 if tg_table_name='portal_access' then
   if tg_op='UPDATE' and (old.project_id,old.user_id) is distinct from (new.project_id,new.user_id) then
     delete from public.machine_explicit_portal_grants g where (g.user_id,g.project_id)=(old.user_id,old.project_id);
   end if;
   if tg_op='UPDATE' and (old.user_id,old.project_id,old.role,old.access_scope)=(new.user_id,new.project_id,new.role,new.access_scope) then return null;end if;
   if tg_op='DELETE' then delete from public.machine_explicit_portal_grants g where (g.user_id,g.project_id)=(old.user_id,old.project_id);
   else insert into public.machine_explicit_portal_grants as g values(new.user_id,new.project_id,new.role,new.access_scope)
      on conflict(user_id,project_id) do update set role=excluded.role,access_scope=excluded.access_scope;
   end if;
 end if;
 who:=case when tg_op='DELETE' then old.user_id else new.user_id end;
 if tg_op='UPDATE' and old.user_id<>new.user_id then perform public.refresh_machine_operator_roles(old.user_id);end if;
 perform public.refresh_machine_operator_roles(who);
 return null;
end $$;
revoke all on function public.machine_role_source_changed() from public,anon,authenticated,service_role;
create trigger machine_role_source_change after insert or update of project_id,user_id,role,access_scope or delete on public.portal_access for each row execute function public.machine_role_source_changed();
create trigger walker_researcher_role_change after insert or delete on public.walker_researcher_access for each row execute function public.machine_role_source_changed();
create trigger machine_registration_role_change after insert or update of project_id or delete on public.devices for each statement execute function public.machine_role_source_changed();

-- An older per-testbed trigger names four people. Accept effective fleet admins
-- in that trigger, and keep the original checks on other invitations/members.
do $$
declare oldfn text; updated text;
begin
 if to_regprocedure('public.guard_jake_testbed_admin_membership()') is not null then
 oldfn:=pg_get_functiondef('public.guard_jake_testbed_admin_membership()'::regprocedure);
 updated:=replace(oldfn,'  if target_user is null or target_user <> all(array[',$insert$  if exists(select from public.machine_explicit_portal_grants g where g.user_id=target_user and g.role='admin' and g.access_scope='project') then return new; end if;
  if target_user is null or target_user <> all(array[$insert$);
 if updated=oldfn then raise exception 'Unexpected testbed membership trigger';end if;
 execute updated;
 end if;
end $$;

select public.refresh_machine_operator_roles();

create or replace function public.has_system_admin_installation_access(check_project_id uuid,check_device_id text,check_capability text default 'observe')
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.devices d join public.portal_access a on a.project_id=d.project_id
   where d.project_id=check_project_id and d.id=check_device_id and a.user_id=(select auth.uid()) and a.role='admin' and a.access_scope='project' and
   (check_capability in ('observe','export') or (check_capability in ('remote_view','remote_control') and d.id in ('lighting:beagle','gas-mixer:b827eb548a44'))))
 or exists(select from public.system_admin_installation_access g join public.portal_access a on a.project_id=g.portal_project_id and a.user_id=g.user_id and a.role='admin' and a.access_scope='project'
   where g.project_id=check_project_id and g.device_id=check_device_id and g.user_id=(select auth.uid()) and g.capability=check_capability and g.enabled and g.revoked_at is null)
$$;
create or replace function public.has_walker_observation_access(check_project_id uuid,check_device_id text,check_capability text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(check_project_id='33333333-3333-4333-8333-333333333331'::uuid and check_device_id='balena:a1c4ace2b367fbee8521f1aff6a6329b' and check_capability='observe'
 and (public.has_system_admin_installation_access(check_project_id,check_device_id,check_capability)
 or exists(select from public.portal_access a where a.project_id=check_project_id and a.user_id=(select auth.uid()) and a.role in ('researcher','admin') and a.access_scope='project')
 or exists(select from public.walker_researcher_access w where w.user_id=(select auth.uid()))),false)
$$;

do $$
declare def text:=pg_get_functiondef('public.walker_study_setup_access()'::regprocedure); changed text;
begin
 changed:=replace(def,'''autopair_ready'',reason is null', $field$'can_open_autopair',exists(select from public.portal_access a where a.project_id=project and a.user_id=auth.uid() and a.access_scope='project' and a.role in ('admin','researcher')),
      'autopair_ready',reason is null$field$);
 changed:=replace(changed,'AutoPair requires a connected controller, a probe reader and confirmed valve routes.', 'Check the controller connection, probe reader and confirmed outlets.');
 changed:=replace(changed,'  elsif machine.reader_secret', $reason$  elsif not exists(select from public.manual_valve_routes r where r.project_id=project and r.device_id=device and r.status='confirmed') then
    reason:='No confirmed outlets on Walker Pi.';
  elsif machine.reader_secret$reason$);
 if def=changed then raise exception 'Unexpected Walker readiness function';end if; execute changed;
end $$;
