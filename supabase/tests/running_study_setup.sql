-- Synthetic local fixture. Never applied during a release.
begin;
set local request.jwt.claim.role='service_role';
do $$
declare
 project uuid:='22222222-2222-4222-8222-222222222222';
 device text:='fixture-study';
 actor uuid;
 run uuid:=gen_random_uuid();
 study uuid:=gen_random_uuid();
 batch uuid:=gen_random_uuid();
 results jsonb:='[]';
 pots jsonb:='[]';
 cmds jsonb:='[]';
 pairs jsonb:='[]';
 assignments jsonb:='[]';
 bindings jsonb:='[]';
 names jsonb:='[]';
 c jsonb;
 k int;
 n text;
 sensor text;
 valve text;
 spec jsonb;
 plan record;
 expected jsonb;
 inventory_at timestamptz;
begin
 select user_id into strict actor from public.portal_access where project_id=project and role='admin' limit 1;
 update public.control_command_intake_settings set enabled=true where singleton;
 insert into public.devices(id,organization_id,project_id,name) select device,organization_id,id,device from public.projects where id=project;
 insert into public.machine_installations(project_id,device_id,label) values(project,device,'Running study fixture');
 insert into public.device_control_tokens(project_id,device_id,token_hash,enabled) values(project,device,gen_random_uuid()::text,true);
 insert into public.device_control_executor_status(project_id,device_id,executor_version,dry_run,sync_ready,local_api_reachable,observed_at,controller_state)
 values(project,device,'exacth2o-control-executor/0.7.0+test',false,true,true,now(),'RUNNING');
 insert into public.device_runtime_state(project_id,device_id,controller_state,state_fresh_until,config_hash)
 values(project,device,'RUNNING',now()+interval '1 min','fixture');
 insert into public.device_config_state(project_id,device_id,pairings,calibrations,config_hash)
 values(project,device,'[]','[{"name":"curve"}]','fixture');
 for k in 31..34 loop
  n:='Zone2-Pot'||k;
  sensor:='board:'||k;
  valve:='0x24:'||k;
  insert into public.manual_valve_routes(project_id,device_id,pot_number,status,source,relay_address,channel)
  values(project,device,k,'confirmed','dry',36,k);
  pots:=pots||jsonb_build_object('pot',k);
  results:=results||jsonb_build_object('pot',k,'name',n,'sensorKey',sensor,'valveKey',valve);
  c:=jsonb_build_object('live_study',true,'name',n,'sensor_key',sensor,'valve_key',valve,
   'disable_watering',true,'calibration_name','curve','open_time_seconds',1,'measurement_interval_seconds',30);
  cmds:=cmds||jsonb_build_object('command_type','create_pairing','payload',c,'client_request_id',gen_random_uuid(),'requires_confirmation',true);
  pairs:=pairs||jsonb_build_object('name',n,'Sensor',jsonb_build_object('boardSerialId','board','address',k::text),
     'Valve',jsonb_build_object('relayAddress','0x24','address',k::text),'Calibration',jsonb_build_object('name','curve'));
  assignments:=assignments||jsonb_build_object('pairing_name',n,'pot_number',k,'watering_enabled',true,'target_vwc_percent',5,'measurement_interval_minutes',10,'valve_open_seconds',1);
  bindings:=bindings||jsonb_build_object('name',n,'sensor_key',sensor,'valve_key',valve,'calibration_name','curve');
  names:=names||to_jsonb(n);
 end loop;
 insert into public.rhee_discovery_runs(id,project_id,device_id,owner_id,status,setup,progress,lease_until)
 values(run,project,device,actor,'review',jsonb_build_object('pots',pots,'curve','curve'),
  jsonb_build_object('matches',results,'missing','[]'::jsonb),now()+interval '2 min');
 begin
  perform public.apply_rhee_discovery_batch(run,0,'fixture','running',batch,jsonb_set(cmds,'{3,payload,disable_watering}','false'));
  raise exception 'accepted enabled install';
 exception when others then if sqlerrm<>'Pairing changed or is reserved' then raise; end if; end;
 if exists(select from public.project_control_commands where device_id=device) then raise exception 'partial install queued'; end if;
 perform public.apply_rhee_discovery_batch(run,0,'fixture','running',batch,cmds);
 if (select count(*) from public.project_control_commands q where q.batch_id=batch and q.command_type='create_pairing')<>4
  or (select count(*) from public.project_control_commands q where q.batch_id=batch and q.depends_on_command_id is not null)<>3 then raise exception 'bad installation sequence'; end if;
 update public.project_control_commands q set status='succeeded', completed_at=now() where q.batch_id=batch;
 update public.device_config_state set pairings=pairs,updated_at=now() where device_id=device returning updated_at into inventory_at;
 insert into public.experiments(id,project_id,slug,name,mode,status,created_by)
 values(study,project,'fixture-running','Test 5 percent','calibration','published_sensing',actor);
 spec:=jsonb_build_object('mode','calibration','assignments',assignments);
 expected:=jsonb_build_object('live_study',true,'pairing_names',names,'study_bindings',bindings,'target_vwc',5,'open_time_seconds',1,'measurement_interval_seconds',600);
 c:=jsonb_build_object('command_type','bulk_update_pairings','payload',expected,'client_request_id',gen_random_uuid(),'confirm',false);
 begin
  perform public.attach_experiment_control_plan(study,actor,spec,jsonb_build_object('commands',jsonb_build_array(jsonb_set(c,'{payload,study_bindings,0,sensor_key}','"wrong"'))),inventory_at,'fixture');
  raise exception 'accepted changed sensor';
 exception when others then if sqlerrm<>'Study bindings repeat or differ from current inventory' then raise; end if; end;
 select * into strict plan from public.attach_experiment_control_plan(study,actor,spec,jsonb_build_object('commands',jsonb_build_array(c)),inventory_at,'fixture');
 perform public.enqueue_portal_control_command_v2(project,device,'bulk_update_pairings',expected,actor,now()+interval '15 minutes',false,null,(c->>'client_request_id')::uuid,null,plan.batch_id,study);
 if (select count(*) from public.project_control_commands q where q.device_id=device)<>5
   or exists(select from public.project_control_commands q where q.device_id=device and q.command_type='update_system_state') then raise exception 'unexpected stop'; end if;
 raise notice 'Four disabled matches, then reviewed 5 percent on all four. Zero stop commands.';
end $$;
rollback;
