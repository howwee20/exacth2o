-- Walker's studies and readings move into the standard tables only after its people join, look like
-- any other experiment once there, and a second run copies nothing. Synthetic fixture, rolled back.
begin;
-- Exercise commissioning only inside the rolled-back test transaction.
\ir ../maintenance/commission-walker-controller.sql
do $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  owner_id uuid := gen_random_uuid();
  bench uuid := gen_random_uuid();
  finished uuid := gen_random_uuid();
  first_plan jsonb;
  second_plan jsonb;
  pauses jsonb := jsonb_build_array(jsonb_build_object('from', now() - interval '2 hours', 'to', now() - interval '1 hour'),
                                    jsonb_build_object('from', now() - interval '10 minutes'));
  walker_studies integer;
  walker_readings integer;
  expected_readings integer;
  moved jsonb;
  again jsonb;
  experiment public.experiments;
  revision public.experiment_revisions;
  catalog record;
  refused boolean;
begin
  -- An account without an email cannot be projected on enrollment. Supplying
  -- it afterwards reproduces the legacy gap that walker_join_portal repairs.
  insert into auth.users (id) values (owner_id);
  insert into public.walker_researcher_access (user_id) values (owner_id);
  update auth.users set email=owner_id || '@example.invalid' where id=owner_id;
  if exists(select from public.portal_access where project_id=project and user_id=owner_id)
  then raise exception 'Expected an unjoined history owner'; end if;

  -- Four pots. Sensor addresses differ only by case on one board, as Walker's do.
  insert into public.walker_observation_sensor_metadata (
    project_id, device_id, source_sensor_id, sensor_key, display_label, source_pairing_name,
    position_number, board_serial_id, sensor_address)
  values (project, device, 9101, 'MOVE:a', '48-a', '48-a', 48, 'MOVE', 'a'),
         (project, device, 9102, 'MOVE:A', '50-A', '50-A', 50, 'MOVE', 'A'),
         (project, device, 9103, 'MOVE:b', 'Q-51', 'Q-51', 51, 'MOVE', 'b'),
         (project, device, 9104, 'MOVE:c', '100-c', '100-c', 100, 'MOVE', 'c');

  -- One running study saved twice (the second plan adds a pot and becomes a calibration), and one
  -- finished study that was never edited.
  first_plan := jsonb_build_object('mode', 'observation', 'description', 'First plan', 'assignments', jsonb_build_array(
    jsonb_build_object('sensor_id', 9101, 'crop', 'Switchgrass', 'treatment', 'Control', 'block', null, 'substrate', null, 'notes', null, 'target_vwc_percent', 25),
    jsonb_build_object('sensor_id', 9102, 'crop', 'Switchgrass', 'treatment', 'Drought', 'block', null, 'substrate', null, 'notes', null, 'target_vwc_percent', 12)));
  second_plan := jsonb_build_object('mode', 'calibration', 'description', 'Second plan', 'bench_calibration_name', 'Walker worksheet',
    'assignments', (first_plan -> 'assignments') || jsonb_build_array(
      jsonb_build_object('sensor_id', 9103, 'crop', ' ', 'treatment', 'Drought', 'block', 'B2', 'substrate', 'Suremix', 'notes', 'Edge pot', 'target_vwc_percent', 12.5)));
  insert into public.walker_portal_experiments (id, name, sensor_ids, started_at, created_by, created_at, plan, plan_version,
    status, recording_state, recording_pauses)
  values (bench, 'Bench trial', array[9101, 9102, 9103], now() - interval '3 days', owner_id, now() - interval '3 days',
          second_plan, 2, 'active', 'paused', pauses);
  insert into public.walker_experiment_revisions (study_id, version, name, sensor_ids, plan, recorded_at, actor_id)
  values (bench, 1, 'Bench trial', array[9101, 9102], first_plan, now() - interval '3 days', owner_id),
         (bench, 2, 'Bench trial', array[9101, 9102, 9103], second_plan, now() - interval '2 days', owner_id);
  insert into public.walker_portal_experiments (id, name, sensor_ids, started_at, created_by, created_at, status, ended_at,
    recording_state, recording_stopped_at)
  values (finished, 'Bench trial!', array[9104], now() - interval '5 days', owner_id, now() - interval '5 days', 'completed',
          now() - interval '4 days', 'stopped', now() - interval '4 days');

  insert into public.walker_live_telemetry_readings (project_id, device_id, source_reading_id, event_id, source_sensor_id,
    sensor_key, pairing_name, raw_value, calibrated_value, temperature, electrical_conductivity, device_recorded_at,
    source_created_at, server_received_at)
  select project, device, 900000 + n, 'walker:a1c4ace2b367fbee8521f1aff6a6329b:live-reading:' || (900000 + n), m.source_sensor_id,
         m.sensor_key, m.source_pairing_name, 1800 + n, 10 + n / 100.0, 21.5, case when n % 2 = 0 then 3 end,
         now() - n * interval '10 minutes', now() - n * interval '10 minutes', now() - n * interval '10 minutes' + interval '4 seconds'
  from generate_series(1, 320) n
  join public.walker_observation_sensor_metadata m on m.project_id = project and m.device_id = device
    and m.source_sensor_id = 9101 + n % 4;

  select count(*) into walker_studies from public.walker_portal_experiments where project_id = project;
  select count(*) into walker_readings from public.walker_live_telemetry_readings where project_id = project;
  select count(*) into expected_readings from public.walker_live_telemetry_readings r
  where r.project_id = project and not exists (select from public.sensor_readings s where s.device_id = r.device_id and s.event_id = r.event_id);

  if has_function_privilege('authenticated', 'public.walker_move_history()', 'EXECUTE')
     or has_function_privilege('anon', 'public.walker_move_history()', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.walker_move_history()', 'EXECUTE') then
    raise exception 'Walker history move privileges are unsafe';
  end if;

  -- Before Walker's people are in the standard portal, nothing moves.
  refused := false;
  begin
    perform public.walker_move_history();
  exception when raise_exception then
    refused := sqlerrm = 'Walker''s people have not joined the portal yet. Run walker_join_portal() first.';
  end;
  if not refused or exists (select from public.experiments where id in (bench, finished)) then
    raise exception 'Walker history moved before its people joined';
  end if;

  -- Walker runs the shared controller and its people join.
  insert into public.device_config_state (project_id, device_id, pairings, updated_at) values (project, device, '[]'::jsonb, now());
  insert into public.device_control_executor_status (project_id, device_id, executor_version, dry_run, sync_ready,
    local_api_reachable, controller_state, observed_at)
  values (project, device, 'walker-history-test', false, true, true, 'STOPPED', now());
  perform public.walker_join_portal();
  if not exists(select from public.portal_access where project_id=project and user_id=owner_id and role='researcher')
  then raise exception 'History owner did not join Walker'; end if;

  moved := public.walker_move_history();
  set constraints all immediate;
  if (moved ->> 'experiments')::integer <> walker_studies or (moved ->> 'studies_already_moved')::integer <> 0
     or (moved ->> 'revisions')::integer < 3 or (moved ->> 'assignments')::integer < 6
     or (moved ->> 'readings')::integer <> expected_readings or expected_readings < 320 then
    raise exception 'Unexpected move counts: %', moved;
  end if;

  -- The running study, exactly as an experiment saved on any machine.
  select * into strict experiment from public.experiments where id = bench;
  if experiment.project_id <> project or experiment.slug <> 'bench-trial-2' or experiment.name <> 'Bench trial'
     or experiment.mode <> 'calibration' or experiment.status <> 'published_sensing' or experiment.watering_state <> 'off'
     or experiment.description <> 'Second plan' or experiment.visible_to_roles <> array['admin', 'researcher']
     or experiment.created_by <> owner_id or experiment.ended_at is not null
     or experiment.started_at <> (select started_at from public.walker_portal_experiments where id = bench)
     or experiment.recording_state <> 'paused' or experiment.recording_pauses <> pauses
     or experiment.recording_stopped_at is not null or experiment.watering_paused_at is not null then
    raise exception 'Running Walker study moved incorrectly: %', row_to_json(experiment);
  end if;
  if (select array_agg(version order by version) from public.experiment_revisions where experiment_id = bench) <> array[1, 2]
     or exists (select from public.experiment_revisions r join public.walker_experiment_revisions w
                  on w.study_id = r.experiment_id and w.version = r.version
                where r.experiment_id = bench and (r.created_by <> w.actor_id or r.created_at <> w.recorded_at or r.source <> 'manual')) then
    raise exception 'Walker plan versions did not become revisions';
  end if;
  select * into strict revision from public.experiment_revisions where id = experiment.current_revision_id;
  if revision.version <> 2 or revision.project_id <> project
     or revision.spec ->> 'mode' <> 'calibration' or revision.spec ->> 'bench_calibration_name' <> 'Walker worksheet'
     or revision.spec ->> 'watering_state' <> 'off' or (revision.spec ->> 'controller_changes_requested')::boolean
     or revision.spec -> 'visibility_roles' <> '["admin", "researcher"]'::jsonb
     or (select jsonb_agg(a ->> 'pairing_name') from jsonb_array_elements(revision.spec -> 'assignments') a) <> '["48-a", "50-A", "Q-51"]'::jsonb
     or revision.spec -> 'assignments' -> 2 <> jsonb_build_object('pairing_name', 'Q-51', 'crop', null, 'treatment', 'Drought',
          'block', 'B2', 'substrate', 'Suremix', 'notes', 'Edge pot', 'target_vwc_percent', 12.5, 'watering_enabled', false,
          'valve_open_seconds', null, 'measurement_interval_minutes', null) then
    raise exception 'Current revision specification is wrong: %', revision.spec;
  end if;
  if (select count(*) from public.experiment_assignments a join public.experiment_revisions r on r.id = a.revision_id
      where a.experiment_id = bench and r.version = 1) <> 2
     or not exists (select from public.experiment_assignments a where a.revision_id = revision.id and a.pairing_name = '50-A'
       and a.zone = 2 and a.pot_number = 50 and a.sensor_key_snapshot = 'MOVE:A' and a.valve_key_snapshot = 'unassigned:pot-50'
       and a.crop = 'Switchgrass' and a.treatment = 'Drought' and a.target_vwc_percent = 12 and a.pot_id is null
       and a.measurement_interval_minutes is null and a.calibration_name_snapshot is null)
     or not exists (select from public.experiment_assignments a where a.revision_id = revision.id and a.pairing_name = 'Q-51'
       and a.zone = 3 and a.pot_number = 51 and a.crop is null and a.block = 'B2') then
    raise exception 'Walker sensors did not become pots';
  end if;

  -- The finished study, older, took the plain address first; its own record is its only revision.
  select * into strict experiment from public.experiments where id = finished;
  if experiment.slug <> 'bench-trial' or experiment.status <> 'completed' or experiment.mode <> 'observation'
     or experiment.description <> '' or experiment.ended_at is null or experiment.recording_state <> 'stopped'
     or (select count(*) from public.experiment_revisions where experiment_id = finished) <> 1
     or not exists (select from public.experiment_assignments a where a.revision_id = experiment.current_revision_id
       and a.pairing_name = '100-c' and a.zone = 4 and a.pot_number = 100 and a.treatment is null) then
    raise exception 'Finished Walker study moved incorrectly';
  end if;
  if (select count(*) from public.experiment_audit_events where experiment_id in (bench, finished) and event_type = 'legacy_imported') <> 2 then
    raise exception 'Moved studies have no provenance';
  end if;

  -- Every reading, under the same names and values.
  if (select count(*) from public.walker_live_telemetry_readings r join public.sensor_readings s
        on s.device_id = r.device_id and s.event_id = r.event_id
      where r.project_id = project and r.source_reading_id > 900000
        and s.project_id = project and s.organization_id = (select organization_id from public.projects where id = project)
        and s.source_sensor_id = r.source_sensor_id and s.sensor_key = r.sensor_key and s.pairing_name = r.pairing_name
        and s.device_recorded_at = r.device_recorded_at and s.server_received_at = r.server_received_at
        and s.raw_value = r.raw_value and s.calibrated_value = r.calibrated_value and s.temperature = r.temperature
        and s.electrical_conductivity is not distinct from r.electrical_conductivity and s.unit = 'vwc_pct'
        and s.quality_flags ->> 'local_reading_id' = r.source_reading_id::text) <> 320 then
    raise exception 'Walker readings did not copy exactly';
  end if;

  -- A researcher reads it through the standard pages.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select * into strict catalog from public.portal_experiment_catalog where id = bench;
  if catalog.current_version <> 2 or catalog.pairing_names <> array['48-a', '50-A', 'Q-51']
     or jsonb_array_length(catalog.assignments) <> 3 then
    raise exception 'Researcher cannot open the moved study';
  end if;
  if (select count(*) from public.sensor_readings where project_id = project and device_id = device and event_id like '%:live-reading:9%') <> 320
     or (select sum(readings) from public.portal_reading_buckets(project, device, array['48-a', '50-A', 'Q-51', '100-c'],
          now() - interval '4 days', now(), 3600)) <> 320 then
    raise exception 'Researcher cannot graph the moved readings';
  end if;
  execute 'reset role';

  -- A second run copies nothing.
  again := public.walker_move_history();
  if again <> jsonb_build_object('experiments', 0, 'revisions', 0, 'assignments', 0, 'readings', 0,
       'studies_already_moved', walker_studies) then
    raise exception 'Second run copied again: %', again;
  end if;

  -- The active-pot guard now rejects overlap before history can move.
  refused := false;
  begin
    insert into public.walker_portal_experiments (id, name, sensor_ids, created_by)
    values (gen_random_uuid(), 'Overlap', array[9102], owner_id);
  exception when exclusion_violation then
    refused := sqlerrm = 'Pot 50 is in use by Bench trial.';
  end;
  if not refused or exists (select from public.walker_portal_experiments where project_id = project and name = 'Overlap')
     or exists (select from public.experiments where project_id = project and name = 'Overlap') then
    raise exception 'Overlapping running studies were not refused';
  end if;

  -- Walker's own tables and screens are untouched.
  if (select count(*) from public.walker_portal_experiments where project_id = project) <> walker_studies
     or (select count(*) from public.walker_experiment_revisions where study_id = bench) <> 2
     or (select count(*) from public.walker_live_telemetry_readings where project_id = project) <> walker_readings then
    raise exception 'Walker tables changed';
  end if;
end;
$$;
rollback;
