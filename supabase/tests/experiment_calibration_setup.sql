-- Run on the disposable restored database. All state, including synthetic queued commands, is rolled back.
begin;
do $$
declare
  project constant uuid := '22222222-2222-4222-8222-222222222222';
  dev text := 'calibration-fixture-'||gen_random_uuid()::text;
  org uuid; actor uuid := gen_random_uuid(); outsider uuid := gen_random_uuid();
  token text := encode(extensions.gen_random_bytes(32),'hex');
  cfg jsonb := '{"pairings":[{"name":"Test pot","Sensor":{"boardSerialId":"T","address":"1"},"Valve":{"relayAddress":"0x20","address":"1"}}],"calibrations":[{"name":"Installed","polynomialCoefficientsCommaDelimited":"1,2"}],"valves":[],"sensors":[],"board_config":[],"groups":[]}';
  h text; batch jsonb; wrong jsonb; n int; run uuid:=gen_random_uuid();
begin
  select organization_id into strict org from public.projects where id=project;
  insert into auth.users(id,email) values(actor,actor||'@example.invalid'),(outsider,outsider||'@example.invalid');
  insert into public.portal_access(project_id,user_id,email,role,access_scope) values(project,actor,actor||'@example.invalid','researcher','project');
  insert into public.devices(id,organization_id,project_id,balena_uuid,name,status) values(dev,org,project,dev,dev,'offline');
  insert into public.device_secrets(device_id,token_hash) values(dev,encode(extensions.digest(token,'sha256'),'hex'));
  insert into public.device_control_tokens(project_id,device_id,label,token_hash) values(project,dev,'Local test',encode(extensions.digest(token,'sha256'),'hex'));
  insert into public.machine_installations(project_id,device_id,label,calibration_enabled) values(project,dev,'Fixture',true);
  perform public.device_publish_configuration(token,jsonb_build_object('device_id',dev,'config',cfg,'system',jsonb_build_object('state','STOPPED')));
  select config_hash into strict h from public.device_config_state where device_id=dev;
  update public.control_command_intake_settings set enabled=true where singleton;
  insert into public.rhee_discovery_runs(id,project_id,device_id,owner_id,status,setup,progress) values(run,project,dev,actor,'review','{"name":"Held review"}','{"phase":"review"}');
  perform set_config('request.jwt.claim.sub',actor::text,true);
  execute 'set local role authenticated';
  perform public.set_autopair_review_aside(project,dev,run,true);
  if not exists(select from public.parked_autopair_reviews(project,dev) r where r.id=run) then raise exception 'Missing parked review'; end if;
  perform public.set_autopair_review_aside(project,dev,run,false);
  insert into public.soil_bench_calibrations(project_id,device_id,name,coefficients,worksheet)
    values(project,dev,'Researcher curve',array[1,2.1234567890123456]::float8[],'{}');
  perform set_config('request.jwt.claim.sub',outsider::text,true);
  begin
    perform public.set_autopair_review_aside(project,dev,run,true);
    raise exception 'Outsider parked a review';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  perform set_config('request.jwt.claim.role','service_role',true);
  execute 'set local role service_role';
  batch:=jsonb_build_array(
    jsonb_build_object('client_request_id',gen_random_uuid(),'command_type','update_system_state','payload','{"state":"stopped"}'::jsonb),
    jsonb_build_object('client_request_id',gen_random_uuid(),'command_type','apply_calibration','payload','{"calibration_name":"Installed","pairing_names":["Test pot"]}'::jsonb),
    jsonb_build_object('client_request_id',gen_random_uuid(),'command_type','update_system_state','payload','{"state":"stopped"}'::jsonb));
  wrong:=jsonb_set(batch,'{1,payload,pairing_names}','["Other machine pot"]');
  begin
    perform public.enqueue_experiment_curve_batch(project,dev,actor,gen_random_uuid(),now()+interval '5 minutes',h,'stopped',wrong);
    raise exception 'Accepted a missing pot';
  exception when no_data_found then null; end;
  select count(*) into n from public.enqueue_experiment_curve_batch(project,dev,actor,gen_random_uuid(),now()+interval '5 minutes',h,'stopped',batch);
  if n<>3 then raise exception 'Researcher could not assign installed curve'; end if;
  batch:=jsonb_build_array(
    jsonb_build_object('client_request_id',gen_random_uuid(),'command_type','update_system_state','payload','{"state":"stopped"}'::jsonb),
    jsonb_build_object('client_request_id',gen_random_uuid(),'command_type','create_calibration','payload','{"name":"Researcher curve","mode":"manual","function_text":"1,2.12345678901235"}'::jsonb),
    jsonb_build_object('client_request_id',gen_random_uuid(),'command_type','apply_calibration','payload','{"calibration_name":"Researcher curve","pairing_names":["Test pot"]}'::jsonb),
    jsonb_build_object('client_request_id',gen_random_uuid(),'command_type','update_system_state','payload','{"state":"stopped"}'::jsonb));
  select count(*) into n from public.enqueue_experiment_curve_batch(project,dev,actor,gen_random_uuid(),now()+interval '5 minutes',h,'stopped',batch);
  if n<>4 then raise exception 'Researcher could not install the reviewed worksheet'; end if;
  if not exists(select from public.project_control_commands where device_id=dev and command_type='create_calibration'
    and string_to_array(payload->>'function_text',',')::float8[]=array[1,2.1234567890123456]::float8[]) then
    raise exception 'Installed coefficients differ from worksheet'; end if;
  if exists(select from public.project_control_commands c where device_id=dev and command_type='manual_water') then raise exception 'Unexpected watering'; end if;
end $$;
rollback;
