-- Isolated researchers, sensors and plans. Exercise the real authenticated RPC and RLS.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  colleague uuid := gen_random_uuid();
  study_id uuid := gen_random_uuid();
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  sensor integer;
  design jsonb;
  study public.walker_portal_experiments;
  calibration public.walker_portal_experiments;
begin
  insert into auth.users(id,email) values (owner_id,owner_id||'@example.invalid'),(colleague,colleague||'@example.invalid');
  insert into public.walker_researcher_access(user_id) values(owner_id),(colleague);
  select source_sensor_id into strict sensor from public.walker_observation_sensor_metadata where device_id=device and project_id=project limit 1;
  design := jsonb_build_object('mode','observation','description','test','assignments',
    jsonb_build_array(jsonb_build_object('sensor_id',sensor,'treatment','Control','target_vwc_percent',10)));
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  execute 'set local role authenticated';
  study:=public.save_walker_observation_plan(study_id,-1,'Test',design);
  if study.plan_version<>1 or study.sensor_ids<>array[sensor] or study.plan<>design then raise exception 'Plan mismatch'; end if;
  study:=public.save_walker_observation_plan(study_id,-1,'Test',design);
  if study.plan_version<>1 then raise exception 'Retry duplicated a revision'; end if;
  study:=public.save_walker_observation_plan(study_id,1,'Renamed',design);
  if study.plan_version<>2 then raise exception 'Edit did not create revision'; end if;
  begin
    perform public.save_walker_observation_plan(study_id,1,'Stale',design);
    raise exception 'Stale edit succeeded';
  exception when serialization_failure then null;
  end;
  begin
    perform public.save_walker_observation_plan(study_id,2,'Invalid',design||'{"watering_enabled":true}');
    raise exception 'Accepted controller fields';
  exception when invalid_parameter_value then null;
  end;
  insert into public.soil_bench_calibrations(project_id,device_id,name,coefficients,worksheet)
    values(project,device,'Walker worksheet',array[1,2],'{}');
  perform public.walker_latest_bench_reading('test-only');
  calibration:=public.save_walker_observation_plan(gen_random_uuid(),-1,'Calibration trial', design ||
    '{"mode":"calibration","bench_calibration_name":"Walker worksheet"}');
  if calibration.plan->>'bench_calibration_name' is distinct from 'Walker worksheet' then raise exception 'Lost Walker curve'; end if;
  perform set_config('request.jwt.claim.sub',colleague::text,true);
  if (public.walker_study_setup_access()->>'can_edit_any')::boolean then raise exception 'Incorrect administrator'; end if;
  begin
    perform public.save_walker_observation_plan(study_id,2,'Unauthorized',design);
    raise exception 'Cross-owner edit succeeded';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.walker_experiment_revisions r where r.study_id=study.id)<>2 then raise exception 'History unavailable'; end if;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  if exists(select from public.walker_experiment_revisions r where r.study_id=study.id) then raise exception 'History leaked'; end if;
  execute 'reset role';
end;
$$;
rollback;
