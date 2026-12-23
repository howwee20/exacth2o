-- Exercise the same invitation acceptance transition as the Edge Function.
begin;
do $$
declare
  researcher uuid := gen_random_uuid();
  invitation record;
  walker constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  address text := researcher || '@example.invalid';
begin
  insert into auth.users(id,email) values(researcher,address);
  select * into strict invitation from public.create_walker_researcher_invite(address);
  if not exists(select from public.project_invites where id=invitation.invite_id
      and email=address and project_id=walker and access_scope='walker' and role='member'
      and accepted_at is null and expires_at>now()
      and token_hash=encode(extensions.digest(split_part(invitation.invite_url,'invite=',2),'sha256'),'hex')) then
    raise exception 'Invalid Walker setup link';
  end if;
  perform set_config('request.jwt.claim.sub',researcher::text,true);
  if public.has_walker_observation_access(walker,device,'observe') then
    raise exception 'Pending invitation already activated';
  end if;
  update public.project_invites set accepted_at=now(),accepted_by=researcher where id=invitation.invite_id;
  if not exists(select from public.walker_researcher_access where user_id=researcher)
    or exists(select from public.project_members where user_id=researcher)
    -- The Walker grant now projects one project-scoped researcher role.
    or not exists(select from public.portal_access where user_id=researcher and project_id=walker
      and role='researcher' and access_scope='project')
    or exists(select from public.portal_access where user_id=researcher and project_id<>walker)
    or exists(select from public.machine_explicit_portal_grants where user_id=researcher)
    or exists(select from public.system_admin_installation_access where user_id=researcher) then
    raise exception 'Incorrect grant after invitation acceptance';
  end if;
end;
$$;

set local role authenticated;
do $$
declare
  walker constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  sensor integer;
  study public.walker_portal_experiments;
begin
  if not exists(select from public.walker_researcher_access where user_id=auth.uid())
    or not public.has_walker_observation_access(walker,device,'observe')
    or public.has_system_admin_installation_access(walker,device,'observe')
    or public.has_walker_observation_access(walker,device,'export')
    or (select array_agg(p) from public.portal_project_ids() p) is distinct from array[walker]
    or exists(select from public.portal_admin_project_ids())
    or public.walker_water_rules_admin()
    or has_table_privilege('authenticated','public.walker_researcher_access','insert')
    or has_function_privilege('authenticated','public.create_walker_researcher_invite(text)','execute') then
    raise exception 'Incorrect researcher permissions';
  end if;
  perform public.walker_live_observation_status(walker,device);
  perform public.walker_live_observation_snapshot(walker,device,1,64);
  perform public.walker_latest_recorded_snapshot(walker,device,1,64);
  select source_sensor_id into strict sensor from public.walker_observation_sensor_metadata limit 1;
  study := public.create_walker_portal_experiment('Walker researcher fixture',array[sensor],gen_random_uuid());
  perform set_config('walker_test.study_id',study.id::text,true);
  if public.walker_experiment_watering_status(study.id)->>'can_operate' is distinct from 'true'
     or not exists(select from public.walker_experiment_pot_reservations() where study_id=study.id) then
    raise exception 'Missing study watering status or reservation';
  end if;
  if not exists(select from public.walker_portal_experiments where id=study.id and created_by=auth.uid()) then
    raise exception 'Researcher cannot read the saved observation experiment';
  end if;
end;
$$;
reset role;
delete from public.walker_researcher_access where user_id=auth.uid();
do $$
begin
  if exists(select from public.portal_access where user_id=auth.uid()) then
    raise exception 'Removed Walker grant retained a projected role';
  end if;
  if public.has_walker_observation_access('33333333-3333-4333-8333-333333333331','balena:a1c4ace2b367fbee8521f1aff6a6329b','observe') then
    raise exception 'Removed researcher grant still active';
  end if;
end;
$$;
set local role authenticated;
do $$
begin
  if public.walker_experiment_watering_status(current_setting('walker_test.study_id')::uuid) is not null then
    raise exception 'Revoked researcher can still see watering status';
  end if;
end;
$$;
rollback;
