-- Walker research is an observation workspace, independent of irrigation memberships.
alter table public.project_invites drop constraint project_invites_access_scope_check,
  add constraint project_invites_access_scope_check check (access_scope in ('project','gas_mixer','walker')),
  add constraint walker_invite_scope check (access_scope <> 'walker' or
    (project_id = '33333333-3333-4333-8333-333333333331' and role = 'member'));

create table public.walker_researcher_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_at timestamptz not null default now()
);
alter table public.walker_researcher_access enable row level security;
revoke all on public.walker_researcher_access from public, anon, authenticated;
grant select on public.walker_researcher_access to authenticated;
grant select,insert,delete on public.walker_researcher_access to service_role;
create policy "Researchers see their Walker grant" on public.walker_researcher_access
  for select to authenticated using (user_id = (select auth.uid()));

create function public.create_walker_researcher_invite(invitee_email text)
returns table(invite_id uuid,email text,invite_url text,expires_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
declare invitation record;
begin
  select * into strict invitation from public.create_project_invite(invitee_email,
    '33333333-3333-4333-8333-333333333331','member',now()+interval '14 days');
  update public.project_invites set access_scope='walker' where id=invitation.invite_id;
  return query select invitation.invite_id,invitation.email,invitation.invite_url,invitation.expires_at;
end;
$$;
revoke all on function public.create_walker_researcher_invite(text) from public,anon,authenticated;
grant execute on function public.create_walker_researcher_invite(text) to service_role;

create function public.accept_walker_researcher_grant() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.accepted_at is not null or old.expires_at <= now() or
    not exists (select from auth.users u where u.id=new.accepted_by and lower(u.email)=old.email) then
    raise exception 'Walker invitation is expired, already used or for a different account';
  end if;
  insert into public.walker_researcher_access (user_id) values(new.accepted_by)
    on conflict (user_id) do nothing;
  return new;
end;
$$;
revoke all on function public.accept_walker_researcher_grant() from public,anon,authenticated;

create or replace trigger project_invites_apply_membership_after_accept
  after update of accepted_at,accepted_by on public.project_invites for each row
  when (new.accepted_at is not null and new.accepted_by is not null and new.access_scope <> 'walker')
  execute function public.apply_project_invite_membership();
create trigger project_invites_apply_walker_after_accept
  after update of accepted_at,accepted_by on public.project_invites for each row
  when (new.accepted_at is not null and new.accepted_by is not null and new.access_scope = 'walker')
  execute function public.accept_walker_researcher_grant();

create function public.has_walker_observation_access(check_project_id uuid, check_device_id text, check_capability text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select coalesce(check_project_id = '33333333-3333-4333-8333-333333333331'
    and check_device_id = 'balena:a1c4ace2b367fbee8521f1aff6a6329b'
    and check_capability = 'observe'
    and (public.has_system_admin_installation_access(check_project_id,check_device_id,check_capability)
      or exists (select from public.walker_researcher_access a where a.user_id=(select auth.uid()))), false);
$$;
revoke all on function public.has_walker_observation_access(uuid,text,text) from public,anon;
grant execute on function public.has_walker_observation_access(uuid,text,text) to authenticated,service_role;

-- Change only the permission predicate in the four existing portal operations.
-- Keep their telemetry queries, observation limits and idempotent experiment creation intact.
do $$
declare
  operation regprocedure;
  definition text;
  old_check constant text := 'public.has_system_admin_installation_access(';
begin
  foreach operation in array array[
    'public.walker_live_observation_status(uuid,text)'::regprocedure,
    'public.walker_live_observation_snapshot(uuid,text,integer,integer)'::regprocedure,
    'public.walker_latest_recorded_snapshot(uuid,text,integer,integer)'::regprocedure,
    'public.create_walker_portal_experiment(text,integer[],uuid)'::regprocedure
  ] loop
    definition := pg_get_functiondef(operation);
    if array_length(string_to_array(definition,old_check),1) <> 2 then
      raise exception 'Unexpected Walker permission check in %',operation;
    end if;
    execute replace(definition,old_check,'public.has_walker_observation_access(');
  end loop;
end;
$$;

alter policy walker_portal_experiment_read on public.walker_portal_experiments
  using (public.has_walker_observation_access(project_id,device_id,'observe'));
alter policy "allowed system admins read Walker sensor metadata" on public.walker_observation_sensor_metadata
  using (public.has_walker_observation_access(project_id,device_id,'observe'));
