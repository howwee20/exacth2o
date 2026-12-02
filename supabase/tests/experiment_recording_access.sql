begin;
do $test$
declare
  project constant uuid := '22222222-2222-4222-8222-222222222222';
  researcher uuid := gen_random_uuid();
  administrator uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  shared_study uuid := gen_random_uuid();
  private_study uuid := gen_random_uuid();
  action text;
  resulting_state text;
  command_count bigint;
begin
  insert into auth.users(id, email)
    select id, id::text || '@example.invalid' from unnest(array[researcher, administrator, outsider]) id;
  insert into public.portal_access(project_id, user_id, email, role, access_scope)
    values (project, researcher, researcher::text || '@example.invalid', 'researcher', 'project'),
           (project, administrator, administrator::text || '@example.invalid', 'admin', 'project');
  insert into public.experiments(id, project_id, slug, name, mode, visible_to_roles)
    values (shared_study, project, 'shared-' || shared_study, 'Shared study', 'observation', array['admin','researcher']),
           (private_study, project, 'private-' || private_study, 'Private study', 'observation', array['admin']);
  select count(*) into command_count from public.project_control_commands;

  perform set_config('request.jwt.claim.sub', researcher::text, true);
  set local role authenticated;
  if exists(select from public.portal_experiment_catalog where id = private_study)
     or not exists(select from public.portal_experiment_catalog where id = shared_study) then
    raise exception 'Fixture visibility does not match the expected catalog access';
  end if;
  foreach action in array array['pause','resume','stop'] loop
    begin
      perform public.set_experiment_recording(project, private_study, action);
      raise exception 'Hidden study accepted %', action;
    exception when raise_exception then
      if sqlerrm <> 'Experiment not found' then raise; end if;
    end;
    select state into strict resulting_state from public.set_experiment_recording(project, shared_study, action);
    if resulting_state <> (case action when 'pause' then 'paused' when 'resume' then 'recording' else 'stopped' end) then
      raise exception 'Unexpected shared study state after %', action;
    end if;
  end loop;

  perform set_config('request.jwt.claim.sub', outsider::text, true);
  begin
    perform public.set_experiment_recording(project, private_study, 'pause');
    raise exception 'A nonmember was allowed to change recording';
  exception when insufficient_privilege then null;
  end;

  reset role;
  if exists(select from public.experiment_audit_events where experiment_id = private_study)
     or not exists(select from public.experiments where id = private_study and recording_state = 'recording'
                   and recording_pauses = '[]'::jsonb and recording_stopped_at is null) then
    raise exception 'A denied action changed the private study';
  end if;
  perform set_config('request.jwt.claim.sub', administrator::text, true);
  set local role authenticated;
  select state into strict resulting_state from public.set_experiment_recording(project, private_study, 'pause');
  if resulting_state <> 'paused' then raise exception 'Administrator could not pause the private study'; end if;
  reset role;
  if (select count(*) from public.project_control_commands) <> command_count or
     exists(select from public.experiments where id in (shared_study,private_study) and watering_state <> 'off') then
    raise exception 'Recording controls affected irrigation';
  end if;
end $test$;
rollback;
