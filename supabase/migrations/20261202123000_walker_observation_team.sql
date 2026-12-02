-- The admin graph lists people who can open Walker, using its existing installation grants.
create function public.walker_observation_team()
returns table(email text, role text)
language plpgsql stable security definer set search_path = '' as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
begin
  if not public.has_system_admin_installation_access(project, device, 'observe') then
    raise exception 'Walker administrator access is required' using errcode = '42501';
  end if;
  return query
    with memberships as (
      select w.user_id, false as is_admin from public.walker_researcher_access w
      union all
      select g.user_id, true from public.system_admin_installation_access g
      join public.portal_access pa on pa.project_id = g.portal_project_id and pa.user_id = g.user_id
      where g.project_id = project and g.device_id = device and g.capability = 'observe'
        and g.enabled and g.revoked_at is null and pa.role = 'admin' and pa.access_scope = 'project'
    )
    select lower(u.email)::text, case when bool_or(m.is_admin) then 'admin' else 'researcher' end
    from memberships m join auth.users u on u.id = m.user_id
    where u.email is not null and u.deleted_at is null
    group by lower(u.email) order by lower(u.email);
end $$;
revoke all on function public.walker_observation_team() from public, anon;
grant execute on function public.walker_observation_team() to authenticated;
