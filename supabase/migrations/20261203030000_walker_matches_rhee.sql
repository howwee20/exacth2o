-- Walker stays observation-only until commissioning. This defines its later access transfer.
-- Moves Walker's people to the standard pages. Refused until its Pi really runs the shared program,
-- so nobody loses the recording pages they have now for a machine that is not there yet.
create or replace function public.walker_join_portal() returns integer
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  added integer;
begin
  if not exists (select 1 from public.device_control_executor_status s
                 where s.project_id = project and s.device_id = device and s.observed_at > now() - interval '5 minutes')
    or not exists (select 1 from public.device_config_state c where c.project_id = project and c.device_id = device) then
    raise exception 'Walker Pi is not running the shared controller yet';
  end if;
  insert into public.portal_access (project_id, user_id, email, role)
  select project, u.id, lower(trim(u.email)), case when bool_or(m.is_admin) then 'admin' else 'researcher' end
  from (
    select w.user_id, false as is_admin from public.walker_researcher_access w
    union all
    select g.user_id, true from public.system_admin_installation_access g
    join public.portal_access pa on pa.project_id = g.portal_project_id and pa.user_id = g.user_id
    where g.project_id = project and g.device_id = device and g.capability = 'observe'
      and g.enabled and g.revoked_at is null and pa.role = 'admin' and pa.access_scope = 'project'
  ) m join auth.users u on u.id = m.user_id
  where u.email is not null and u.deleted_at is null
  group by u.id, u.email
  on conflict (project_id, user_id) do nothing;
  get diagnostics added = row_count;
  return added;
end $$;
revoke all on function public.walker_join_portal() from public, anon, authenticated;
grant execute on function public.walker_join_portal() to service_role;
