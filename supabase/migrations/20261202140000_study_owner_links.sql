-- The admin graph draws who owns each study. Two administrator-only reads; nothing is written.
-- A person is linked to a study only through the account recorded as its creator, never by name.
create or replace function public.portal_study_owners(requested_project_id uuid)
returns table(study_id uuid, owner_email text, visible_to_roles text[])
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.portal_access pa where pa.project_id = requested_project_id
      and pa.user_id = auth.uid() and pa.role = 'admin' and pa.access_scope = 'project'
  ) then
    raise exception 'Project administrator access required' using errcode = '42501';
  end if;
  return query
    select e.id, lower(u.email)::text, e.visible_to_roles
    from public.experiments e
    left join auth.users u on u.id = e.created_by and u.deleted_at is null
    where e.project_id = requested_project_id
    order by e.created_at, e.id;
end $$;
revoke all on function public.portal_study_owners(uuid) from public, anon;
grant execute on function public.portal_study_owners(uuid) to authenticated;

create or replace function public.walker_study_owners()
returns table(study_id uuid, owner_email text)
language plpgsql stable security definer set search_path = '' as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
begin
  if not public.has_system_admin_installation_access(project, device, 'observe') then
    raise exception 'Walker administrator access is required' using errcode = '42501';
  end if;
  return query
    select e.id, lower(u.email)::text
    from public.walker_portal_experiments e
    left join auth.users u on u.id = e.created_by and u.deleted_at is null
    where e.project_id = project and e.device_id = device
    order by e.created_at, e.id;
end $$;
revoke all on function public.walker_study_owners() from public, anon;
grant execute on function public.walker_study_owners() to authenticated;
