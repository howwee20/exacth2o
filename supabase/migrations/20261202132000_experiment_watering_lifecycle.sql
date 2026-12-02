-- The experiment lifecycle, on every system.
--
--   Pause     suspends watering and keeps recording.
--   Resume    restores the watering the experiment had when it was paused.
--   Stop      ends watering and ends the experiment's recording.
--   Complete  freezes the record and releases the pots.
--   Archive   keeps the record findable, read only.
--   Restore   returns an archived record to completed history. It never restarts watering,
--             keeps the completion time and leaves the pots released.
--
-- Recording-only Pause, Resume and Stop (set_experiment_recording) are unchanged.
-- Start and Stop automatic watering use the same path as Pause and Resume.
--
-- Every watering change is a reviewed controller plan: request_experiment_watering_change attaches
-- the plan through attach_experiment_control_plan (or revise_and_attach_experiment when targets
-- change), and commands are then queued one by one against that plan by create-control-command.
-- Nothing here writes a controller command. A plan with no command records no watering request.
-- Forward-only and safe to apply twice. Existing experiments are not changed.

alter table public.experiments
  add column if not exists watering_paused_at timestamptz,
  add column if not exists watering_paused_policy jsonb;
alter table public.experiments drop constraint if exists experiments_watering_pause_check;
alter table public.experiments add constraint experiments_watering_pause_check
  check ((watering_paused_at is null and watering_paused_policy is null)
    or (watering_paused_at is not null and jsonb_typeof(watering_paused_policy) = 'array'));

alter table public.experiment_audit_events drop constraint if exists experiment_audit_events_event_type_check;
alter table public.experiment_audit_events add constraint experiment_audit_events_event_type_check
  check (event_type = any (array['legacy_imported', 'published_sensing', 'revision_created', 'activation_requested',
    'activation_succeeded', 'activation_failed', 'completed', 'archived', 'restored',
    'recording_paused', 'recording_resumed', 'recording_stopped',
    'watering_started', 'watering_stopped', 'paused', 'resumed', 'stopped']));

-- The pots a plan waters, with their targets: [{"pairing_name", "target_vwc_percent", "valve_open_seconds"}].
create or replace function public.experiment_watering_policy(spec jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('pairing_name', a.value->>'pairing_name',
      'target_vwc_percent', a.value->'target_vwc_percent', 'valve_open_seconds', a.value->'valve_open_seconds')
    order by a.value->>'pairing_name'), '[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(spec->'assignments') = 'array' then spec->'assignments' else '[]'::jsonb end) a
  where a.value->>'watering_enabled' = 'true'
$$;
revoke all on function public.experiment_watering_policy(jsonb) from public, anon;
grant execute on function public.experiment_watering_policy(jsonb) to authenticated, service_role;

create or replace function public.attach_experiment_control_plan(
  requested_experiment_id uuid,
  requested_actor_id uuid,
  reviewed_spec jsonb,
  compiled_plan jsonb,
  expected_inventory_updated_at timestamptz,
  expected_config_hash text
)
returns table (plan_id uuid, batch_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  experiment_record public.experiments%rowtype;
  config_record public.device_config_state%rowtype;
  created_plan_id uuid := gen_random_uuid();
  created_batch_id uuid := gen_random_uuid();
  commands jsonb;
  command_count integer;
  command_item jsonb;
  command_index integer := 0;
  selected_pairings text[];
  command_pairing text;
  final_watering text;
  requested_mode text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only service_role may attach a controller plan';
  end if;
  if not exists (
    select 1 from public.portal_access access
    where access.project_id = (
      select project_id from public.experiments where id = requested_experiment_id
    )
      and access.user_id = requested_actor_id
      and access.role in ('admin', 'researcher')
  ) then
    raise exception 'Experiment settings access is required';
  end if;

  select *
  into experiment_record
  from public.experiments
  where id = requested_experiment_id
    and status in ('published_sensing', 'active', 'activation_failed')
  for update;
  if experiment_record.id is null then
    raise exception 'The experiment is not available for activation';
  end if;
  if exists (
    select 1
    from public.experiment_control_plans plan
    where plan.experiment_id = experiment_record.id
      and plan.status in ('prepared', 'queued', 'executing')
  ) then
    raise exception 'The experiment already has controller changes in progress';
  end if;

  select *
  into config_record
  from public.device_config_state
  where project_id = experiment_record.project_id
  order by updated_at desc
  limit 1;
  if config_record.project_id is null
    or config_record.updated_at is distinct from expected_inventory_updated_at
    or config_record.config_hash is distinct from expected_config_hash then
    raise exception 'Controller configuration changed before activation';
  end if;

  requested_mode := coalesce(reviewed_spec->>'mode', 'observation');
  if requested_mode not in ('controlled', 'observation', 'calibration') then
    raise exception 'Experiment mode is invalid';
  end if;
  if jsonb_typeof(reviewed_spec->'assignments') <> 'array'
    or jsonb_array_length(reviewed_spec->'assignments') < 1 then
    raise exception 'Experiment assignments are required';
  end if;

  select array_agg(item->>'pairing_name' order by item->>'pairing_name')
  into selected_pairings
  from jsonb_array_elements(reviewed_spec->'assignments') item;
  if array_length(selected_pairings, 1) is distinct from (
    select count(distinct item->>'pairing_name')
    from jsonb_array_elements(reviewed_spec->'assignments') item
  ) then
    raise exception 'Experiment pairings must be unique';
  end if;

  commands := compiled_plan->'commands';
  if jsonb_typeof(commands) <> 'array' then
    raise exception 'Controller plan commands are required';
  end if;
  command_count := jsonb_array_length(commands);
  if command_count > 60 then
    raise exception 'Controller plan is too large';
  end if;
  if command_count > 0 then
    if commands->0->>'command_type' <> 'update_system_state'
      or commands->0->'payload'->>'state' <> 'stopped'
      or commands->(command_count - 1)->>'command_type' <> 'update_system_state'
      or commands->(command_count - 1)->'payload'->>'state' <> 'running' then
      raise exception 'Controller plans must stop before editing and resume last';
    end if;
  end if;

  for command_item in select value from jsonb_array_elements(commands)
  loop
    command_index := command_index + 1;
    if command_item->>'command_type' not in (
      'update_system_state',
      'bulk_update_pairings'
    ) then
      raise exception 'Controller plan contains an unsupported command';
    end if;
    if (command_item->>'client_request_id')::uuid is null then
      raise exception 'Controller plan command ID is invalid';
    end if;

    if command_item->>'command_type' = 'bulk_update_pairings' then
      if jsonb_typeof(command_item->'payload'->'pairing_names') <> 'array' then
        raise exception 'Controller update pairings are invalid';
      end if;
      for command_pairing in
        select jsonb_array_elements_text(command_item->'payload'->'pairing_names')
      loop
        if not command_pairing = any(selected_pairings) then
          raise exception 'Controller plan includes an unreviewed pairing %', command_pairing;
        end if;
      end loop;
      if (command_item->'payload' ? 'target_vwc')
        and (
          (command_item->'payload'->>'target_vwc')::double precision < 0
          or (command_item->'payload'->>'target_vwc')::double precision > 80
        ) then
        raise exception 'Controller plan target is outside 0-80 percent';
      end if;
      if (command_item->'payload' ? 'open_time_seconds')
        and (
          (command_item->'payload'->>'open_time_seconds')::double precision < 1
          or (command_item->'payload'->>'open_time_seconds')::double precision > 120
        ) then
        raise exception 'Controller plan valve time is outside 1-120 seconds';
      end if;
      if not (command_item->'payload' ? 'measurement_interval_seconds')
        or (command_item->'payload'->>'measurement_interval_seconds')::double precision < 30
        or (command_item->'payload'->>'measurement_interval_seconds')::double precision > 3600 then
        raise exception 'Controller plan interval is outside 30-3600 seconds';
      end if;
    end if;
  end loop;

  select case when exists (
    select 1
    from jsonb_array_elements(reviewed_spec->'assignments') assignment
    where coalesce((assignment->>'watering_enabled')::boolean, false)
  ) then 'controller_managed' else 'off' end
  into final_watering;

  insert into public.experiment_control_plans (
    id, experiment_id, project_id, batch_id, status, expected_step_count,
    expected_inventory_updated_at, expected_config_hash, final_watering_state,
    created_by, confirmed_at
  ) values (
    created_plan_id, experiment_record.id, experiment_record.project_id,
    created_batch_id, case when command_count = 0 then 'active' else 'prepared' end,
    command_count, expected_inventory_updated_at, expected_config_hash,
    final_watering, requested_actor_id, now()
  );

  command_index := 0;
  for command_item in select value from jsonb_array_elements(commands)
  loop
    command_index := command_index + 1;
    insert into public.experiment_control_plan_steps (
      plan_id, project_id, sequence, label, command_type, payload, confirm,
      client_request_id
    ) values (
      created_plan_id,
      experiment_record.project_id,
      command_index,
      left(coalesce(nullif(command_item->>'label', ''), 'Controller update'), 160),
      command_item->>'command_type',
      command_item->'payload',
      coalesce((command_item->>'confirm')::boolean, false),
      (command_item->>'client_request_id')::uuid
    );
  end loop;

  update public.experiments
  set mode = requested_mode,
      status = case when command_count = 0 then 'active' else 'activating' end,
      watering_state = case when command_count = 0 then final_watering else 'off' end,
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = experiment_record.id;

  update public.experiment_revisions
  set spec = reviewed_spec || jsonb_build_object(
    'control_plan_id', created_plan_id,
    'control_batch_id', created_batch_id
  )
  where id = experiment_record.current_revision_id;

  -- A plan with no controller command asks the controller for nothing, so it records no request.
  if command_count > 0 then
    insert into public.experiment_audit_events (
      experiment_id, project_id, revision_id, event_type, actor_id, details
    ) values (
      experiment_record.id,
      experiment_record.project_id,
      experiment_record.current_revision_id,
      'activation_requested',
      requested_actor_id,
      jsonb_build_object(
        'plan_id', created_plan_id,
        'batch_id', created_batch_id,
        'command_count', command_count,
        'config_hash', expected_config_hash,
        'final_watering_state', final_watering
      )
    );
  end if;

  if command_count = 0 then
    perform public.reconcile_experiment_control_plan(created_plan_id);
  end if;
  return query select created_plan_id, created_batch_id;
end;
$$;

revoke all on function public.attach_experiment_control_plan(
  uuid, uuid, jsonb, jsonb, timestamptz, text
) from public, anon, authenticated;
grant execute on function public.attach_experiment_control_plan(
  uuid, uuid, jsonb, jsonb, timestamptz, text
) to service_role;

-- A new plan version could not be saved for a pot whose name carries a prefix ("Huiqiao-Zone3-Pot65"): the
-- revision step accepted only bare "Zone3-Pot65" names, while the inventory and the plan compiler accept both.
-- Starting watering with new targets saves a plan version, so the revision step now reads the same names.
-- Narrow and repeatable: only that one pattern changes, and only if it is still the original.
do $$
declare
  definition text;
  strict_name constant text := E'regexp_match(assignment_name, \'^Zone([0-9]+)-Pot([0-9]+)$\', \'i\')';
  any_name constant text := E'regexp_match(assignment_name, \'^(?:[A-Za-z][A-Za-z0-9 _]*-)?Zone([0-9]+)-Pot([0-9]+)$\', \'i\')';
begin
  select pg_get_functiondef('public.revise_and_attach_experiment(uuid,uuid,uuid,jsonb,jsonb,timestamptz,text,text,text,text)'::regprocedure)
  into definition;
  if position(strict_name in definition) > 0 then
    execute replace(definition, strict_name, any_name);
  end if;
end;
$$;

-- One reviewed watering change for an experiment. Only the experiment-builder Edge Function calls it,
-- after the person has reviewed the plan it compiled from the experiment's own pots.
--   start_watering  turns on the reviewed targets            stop_watering  turns every pot off
--   pause           turns every pot off and keeps what was on, for Resume
--   resume          turns back on exactly what Pause kept     stop           turns every pot off and ends recording
-- The pots, name and type cannot change here. Pause, Stop and Stop watering can only ever disable watering.
create or replace function public.request_experiment_watering_change(
  requested_experiment_id uuid,
  requested_actor_id uuid,
  expected_revision_id uuid,
  requested_action text,
  reviewed_spec jsonb,
  compiled_plan jsonb,
  expected_inventory_updated_at timestamptz,
  expected_config_hash text
)
returns table (experiment_id uuid, experiment_slug text, plan_id uuid, batch_id uuid,
  command_count integer, watering_changed boolean, recording_state text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  study public.experiments%rowtype;
  actor_role text;
  current_spec jsonb;
  has_spec boolean;
  policy_before jsonb;
  policy_after jsonb;
  kept jsonb;
  commands jsonb;
  command_total integer;
  command_item jsonb;
  targets_changed boolean := false;
  changed boolean;
  made record;
  made_plan uuid;
  made_batch uuid;
  moment timestamptz := now();
  next_recording text;
  pauses jsonb;
  stopped timestamptz;
  ends_recording boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Only service_role may change experiment watering';
  end if;
  if requested_action is null
    or requested_action not in ('start_watering', 'stop_watering', 'pause', 'resume', 'stop') then
    raise exception 'Unknown watering action' using errcode = '22023';
  end if;

  select e.* into study from public.experiments e where e.id = requested_experiment_id for update;
  if study.id is null then raise exception 'Experiment not found'; end if;
  select access.role into actor_role
  from public.portal_access access
  where access.project_id = study.project_id
    and access.user_id = requested_actor_id
    and access.access_scope = 'project';
  if coalesce(actor_role, '') not in ('admin', 'researcher')
    or (actor_role <> 'admin' and not actor_role = any(study.visible_to_roles)) then
    raise exception 'Researcher or administrator access is required' using errcode = '42501';
  end if;
  if study.status in ('completed', 'archived') then
    raise exception 'A completed experiment is a record and cannot change';
  end if;
  if study.status not in ('published_sensing', 'active', 'activation_failed')
    or study.current_revision_id is distinct from expected_revision_id then
    raise exception 'This experiment changed. Review it again';
  end if;
  if exists (
    select 1 from public.experiment_control_plans plan
    where plan.experiment_id = study.id and plan.status in ('prepared', 'queued', 'executing')
  ) then
    raise exception 'Controller changes are already in progress';
  end if;

  -- The reviewed plan must be this experiment, unchanged apart from watering.
  if jsonb_typeof(reviewed_spec) <> 'object' or jsonb_typeof(reviewed_spec->'assignments') <> 'array'
    or reviewed_spec->>'name' is distinct from study.name
    or reviewed_spec->>'mode' is distinct from study.mode
    or (select coalesce(array_agg(item->>'pairing_name' order by item->>'pairing_name'), '{}'::text[])
        from jsonb_array_elements(reviewed_spec->'assignments') item)
      is distinct from
       (select coalesce(array_agg(a.pairing_name order by a.pairing_name), '{}'::text[])
        from public.experiment_assignments a where a.revision_id = study.current_revision_id) then
    raise exception 'Only watering can change here';
  end if;

  commands := compiled_plan->'commands';
  if jsonb_typeof(commands) <> 'array' then
    raise exception 'Controller plan commands are required';
  end if;
  command_total := jsonb_array_length(commands);

  select revision.spec into current_spec
  from public.experiment_revisions revision where revision.id = study.current_revision_id;
  has_spec := jsonb_typeof(current_spec->'assignments') = 'array';
  policy_before := case when has_spec then public.experiment_watering_policy(current_spec) end;
  policy_after := public.experiment_watering_policy(reviewed_spec);

  if requested_action in ('stop_watering', 'pause', 'stop') then
    if policy_after <> '[]'::jsonb then
      raise exception 'This action can only turn watering off';
    end if;
    for command_item in select value from jsonb_array_elements(commands) loop
      if command_item->>'command_type' = 'bulk_update_pairings'
        and (command_item->'payload'->>'disable_watering' is distinct from 'true'
          or command_item->'payload' ? 'target_vwc') then
        raise exception 'This action can only turn watering off';
      end if;
    end loop;
  else
    if study.mode = 'observation' then
      raise exception 'A sensing-only experiment cannot water';
    end if;
    if policy_after = '[]'::jsonb then
      raise exception 'Set a target before watering';
    end if;
  end if;

  if requested_action = 'pause' then
    -- What Resume will restore: the experiment's own plan, and for a pot the plan does not describe, what the
    -- controller had on for it.
    select coalesce(jsonb_agg(entry.value order by entry.key), '[]'::jsonb) into kept
    from (
      select distinct on (source.item->>'pairing_name') source.item->>'pairing_name' as key,
        jsonb_build_object('pairing_name', source.item->>'pairing_name',
          'target_vwc_percent', source.item->'target_vwc_percent',
          'valve_open_seconds', source.item->'valve_open_seconds') as value
      from (
        select previous.value as item, 2 as rank
        from jsonb_array_elements(case when jsonb_typeof(compiled_plan->'changes') = 'array'
            then compiled_plan->'changes' else '[]'::jsonb end) change
        cross join lateral jsonb_array_elements(case when jsonb_typeof(change.value->'previous') = 'array'
            then change.value->'previous' else '[]'::jsonb end) previous
        where previous.value->>'watering_enabled' = 'true'
        union all
        select planned.value, 1 from jsonb_array_elements(coalesce(policy_before, '[]'::jsonb)) planned
      ) source
      where jsonb_typeof(source.item->'target_vwc_percent') = 'number'
      order by source.item->>'pairing_name', source.rank
    ) entry;
    if kept = '[]'::jsonb then
      raise exception 'Watering is off';
    end if;
  elsif requested_action = 'resume' then
    if study.watering_paused_at is null then
      raise exception 'Watering is not paused';
    end if;
    if policy_after is distinct from study.watering_paused_policy then
      raise exception 'Resume restores the paused watering only';
    end if;
  end if;

  if requested_action = 'start_watering' then
    select exists (
      select 1
      from jsonb_array_elements(reviewed_spec->'assignments') item
      join public.experiment_assignments a
        on a.revision_id = study.current_revision_id and a.pairing_name = item->>'pairing_name'
      where (case when jsonb_typeof(item->'target_vwc_percent') = 'number'
          then (item->>'target_vwc_percent')::double precision end) is distinct from a.target_vwc_percent
    ) into targets_changed;
  end if;

  changed := command_total > 0 or targets_changed or requested_action = 'pause'
    or (has_spec and policy_after is distinct from policy_before);
  if not changed and requested_action = 'start_watering' then
    raise exception 'Watering is already on';
  elsif not changed and requested_action = 'stop_watering' then
    raise exception 'Watering is already off';
  elsif not changed and requested_action = 'stop' and study.recording_state = 'stopped' then
    raise exception 'This experiment has already stopped';
  end if;

  if targets_changed then
    -- New targets are a new plan version, with its controller plan, in one step.
    select revised.plan_id, revised.batch_id into made
    from public.revise_and_attach_experiment(study.id, requested_actor_id, expected_revision_id,
      reviewed_spec, compiled_plan, expected_inventory_updated_at, expected_config_hash, 'manual', null, null) revised;
    made_plan := made.plan_id; made_batch := made.batch_id;
  elsif changed then
    select attached.plan_id, attached.batch_id into made
    from public.attach_experiment_control_plan(study.id, requested_actor_id,
      reviewed_spec, compiled_plan, expected_inventory_updated_at, expected_config_hash) attached;
    made_plan := made.plan_id; made_batch := made.batch_id;
  end if;

  next_recording := study.recording_state;
  pauses := study.recording_pauses;
  stopped := study.recording_stopped_at;
  if requested_action = 'stop' and study.recording_state <> 'stopped' then
    ends_recording := true;
    next_recording := 'stopped';
    stopped := public.recording_end(pauses, moment);
    pauses := public.close_recording_pause(pauses, moment);
  end if;

  update public.experiments e
  set watering_paused_at = case when requested_action = 'pause' then moment end,
      watering_paused_policy = case when requested_action = 'pause' then kept end,
      recording_state = next_recording,
      recording_pauses = pauses,
      recording_stopped_at = stopped,
      updated_at = moment
  where e.id = study.id;

  insert into public.experiment_audit_events (experiment_id, project_id, revision_id, event_type, actor_id, details)
  select study.id, study.project_id, e.current_revision_id,
    case requested_action when 'start_watering' then 'watering_started' when 'stop_watering' then 'watering_stopped'
      when 'pause' then 'paused' when 'resume' then 'resumed' else 'stopped' end,
    requested_actor_id,
    jsonb_build_object('source', 'portal', 'plan_id', made_plan, 'batch_id', made_batch,
      'command_count', case when made_plan is null then 0 else command_total end,
      'watering_changed', changed, 'watering_before', study.watering_state,
      'watering_after', case when policy_after = '[]'::jsonb then 'off' else 'controller_managed' end,
      'policy', case when requested_action = 'pause' then kept else policy_after end,
      'recording_stopped', ends_recording)
  from public.experiments e where e.id = study.id;

  return query select study.id, study.slug, made_plan, made_batch,
    case when made_plan is null then 0 else command_total end, changed, next_recording;
end;
$$;
revoke all on function public.request_experiment_watering_change(uuid, uuid, uuid, text, jsonb, jsonb, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.request_experiment_watering_change(uuid, uuid, uuid, text, jsonb, jsonb, timestamptz, text)
  to service_role;

-- Complete freezes the record: recording ends at that moment and a paused hold is closed.
-- Completing still requires watering to be off, so it never leaves a pot watering without an experiment.
create or replace function public.complete_assistant_experiment(
  requested_project_id uuid,
  requested_experiment_id uuid
)
returns table(experiment_id uuid, experiment_slug text, experiment_status text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller_id uuid := auth.uid();
  caller_role text;
  experiment public.experiments%rowtype;
  moment timestamptz := now();
begin
  select public.current_portal_role(requested_project_id) into caller_role;
  if caller_id is null or coalesce(caller_role, '') not in ('admin', 'researcher') then
    raise exception 'Researcher or administrator access is required';
  end if;

  select * into experiment
  from public.experiments
  where id = requested_experiment_id
    and project_id = requested_project_id
  for update;
  if experiment.id is null then raise exception 'Experiment not found'; end if;
  if experiment.watering_state <> 'off' then
    raise exception 'Turn watering off through a reviewed settings plan before completion';
  end if;
  if experiment.status not in ('published_sensing', 'active', 'activation_failed') then
    raise exception 'This experiment cannot be completed from its current state';
  end if;
  if exists (
    select 1
    from public.project_control_commands command
    where command.experiment_id = experiment.id
      and command.status in ('queued', 'accepted', 'running')
  ) then
    raise exception 'Wait for active experiment commands to finish';
  end if;

  update public.experiments
  set status = 'completed',
      ended_at = moment,
      recording_state = 'stopped',
      recording_stopped_at = case when experiment.recording_state = 'stopped' then experiment.recording_stopped_at
        else public.recording_end(experiment.recording_pauses, moment) end,
      recording_pauses = public.close_recording_pause(experiment.recording_pauses, moment),
      watering_paused_at = null,
      watering_paused_policy = null,
      updated_at = moment
  where id = experiment.id;

  insert into public.experiment_audit_events (
    experiment_id, project_id, revision_id, event_type, actor_id, details
  ) values (
    experiment.id,
    experiment.project_id,
    experiment.current_revision_id,
    'completed',
    caller_id,
    jsonb_build_object('source', 'portal_assistant', 'watering_state', experiment.watering_state,
      'recording_before', experiment.recording_state)
  );

  return query select experiment.id, experiment.slug, 'completed'::text;
end;
$$;

-- Restore returns an archived record to completed history. It used to return it to published_sensing,
-- which reserved its pots again and cleared its completion time. It now changes nothing but the status.
create or replace function public.restore_assistant_experiment(
  requested_project_id uuid,
  requested_experiment_id uuid
)
returns table(experiment_id uuid, experiment_slug text, experiment_status text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller_id uuid := auth.uid();
  caller_role text;
  experiment public.experiments%rowtype;
  revision_source text;
begin
  select public.current_portal_role(requested_project_id) into caller_role;
  if caller_id is null or coalesce(caller_role, '') not in ('admin', 'researcher') then
    raise exception 'Researcher or administrator access is required';
  end if;

  select * into experiment
  from public.experiments
  where id = requested_experiment_id
    and project_id = requested_project_id
  for update;
  if experiment.id is null then raise exception 'Experiment not found'; end if;
  select source into revision_source
  from public.experiment_revisions
  where id = experiment.current_revision_id;

  if experiment.status <> 'archived' then
    raise exception 'Only an archived experiment can be restored';
  end if;
  if revision_source not in ('manual', 'natural_language') then
    raise exception 'Built-in experiments cannot be restored through the assistant';
  end if;
  if caller_role is distinct from 'admin' and experiment.created_by is distinct from caller_id then
    raise exception 'Only the creator or an administrator can restore this experiment';
  end if;

  -- Completed, not running: the completion time stays, the pots stay released, watering is not touched.
  update public.experiments
  set status = 'completed',
      ended_at = coalesce(ended_at, now()),
      updated_at = now()
  where id = experiment.id;

  insert into public.experiment_audit_events (
    experiment_id, project_id, revision_id, event_type, actor_id, details
  ) values (
    experiment.id,
    experiment.project_id,
    experiment.current_revision_id,
    'restored',
    caller_id,
    jsonb_build_object('source', 'portal_assistant', 'status', 'completed',
      'watering_state', experiment.watering_state, 'irrigation_changed', false)
  );

  return query select experiment.id, experiment.slug, 'completed'::text;
end;
$$;

-- Each experiment's state in one small row, archived ones included: what Home's archive lists and what the
-- experiment page reads to say Paused. It reads with the caller's own access, like the catalog.
create or replace view public.portal_experiment_lifecycle with (security_invoker = true) as
select e.id, e.project_id, e.slug, e.name, e.mode, e.status, e.watering_state, e.started_at, e.ended_at,
  e.recording_state, e.recording_stopped_at, e.watering_paused_at,
  (select count(*)::integer from public.experiment_assignments a where a.revision_id = e.current_revision_id) as pot_count
from public.experiments e;
revoke all on public.portal_experiment_lifecycle from public, anon;
grant select on public.portal_experiment_lifecycle to authenticated, service_role;
