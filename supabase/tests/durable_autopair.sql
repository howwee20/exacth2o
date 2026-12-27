-- Synthetic local fixture. Never applied during a release.
begin;
set local request.jwt.claim.role='service_role';
do $$
declare
 project uuid:='22222222-2222-4222-8222-222222222222';
 device text:='fixture-study';
 actor uuid;
 run uuid:=gen_random_uuid();
 study uuid;
 evidence jsonb:='{}';
 routes jsonb:='{}';
 compiled jsonb;
 should_water boolean;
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

 expected jsonb;
 inventory_at timestamptz;
begin
 if has_function_privilege('authenticated','public.finish_autopair_experiment(uuid,integer,text,jsonb,jsonb)','execute') or
    has_function_privilege('service_role','public.publish_autopair_sensing_for_owner(uuid,uuid,jsonb,timestamptz,text,text,text)','execute') then raise exception 'unsafe grant'; end if;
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
 values(project,device,'[]','[{"name":"curve","polynomialCoefficientsCommaDelimited":"110.68,-0.1289,0.00004,0,0,0"}]','fixture');
 for k in 31..34 loop
  n:='Zone2-Pot'||k;
  sensor:='board:'||k;
  valve:='0x24:'||k;
  insert into public.manual_valve_routes(project_id,device_id,pot_number,status,source,relay_address,channel)
  values(project,device,k,'confirmed','dry',36,k);
  should_water:=k>32;
  evidence:=evidence||jsonb_build_object(k,'{"complete":true,"reason":"Matched","adaptive":{"review":false},"postVwc":[9.2,9.3]}'::jsonb);
  routes:=routes||jsonb_build_object(k,valve);
  pots:=pots||jsonb_build_object('pot',k,'group','Control','target',case when should_water then 5 end);
  results:=results||jsonb_build_object('pot',k,'name',n,'sensorKey',sensor,'valveKey',valve);
  c:=jsonb_build_object('live_study',true,'name',n,'sensor_key',sensor,'valve_key',valve,
   'disable_watering',true,'calibration_name','curve','open_time_seconds',1,'measurement_interval_seconds',30);
  cmds:=cmds||jsonb_build_object('command_type','create_pairing','payload',c,'client_request_id',gen_random_uuid(),'requires_confirmation',true);
  pairs:=pairs||jsonb_build_object('name',n,'Sensor',jsonb_build_object('boardSerialId','board','address',k::text),
     'Valve',jsonb_build_object('relayAddress','0x24','address',k::text),'MeasurementInterval',30000,'ValveOpenTime',1000,'WTCPercentLimit',-999999,'Calibration',jsonb_build_object('name','curve'));
  assignments:=assignments||jsonb_build_object('pairing_name',n,'pot_number',k,'treatment','Control','watering_enabled',should_water,'target_vwc_percent',case when should_water then 5 end,'measurement_interval_minutes',0.5,'valve_open_seconds',1);
  if should_water then
   bindings:=bindings||jsonb_build_object('name',n,'sensor_key',sensor,'valve_key',valve,'calibration_name','curve');
   names:=names||to_jsonb(n);
  end if;
 end loop;
 insert into public.rhee_discovery_runs(id,project_id,device_id,owner_id,status,worker_version,setup,progress,lease_until)
 values(run,project,device,actor,'applying',2,jsonb_build_object('name','Dry fixture','mode','calibration','pots',pots,'curve','curve'),
   jsonb_build_object('matches',results,'missing','[]'::jsonb,'handoffVersion',1,'handoffPhase','install',
     'intent','{"phase":"pairing","draft":{"assignments":[]}}'::jsonb,'evidence',evidence,'selectedValves',routes,
     'coefficients','[110.68,-0.1289,0.00004,0,0,0]'::jsonb),now()+interval '2 min');
 begin
   update public.rhee_discovery_runs set progress=jsonb_set(progress,'{evidence,31,postVwc,0}','-1') where id=run;
   perform public.install_autopair_batch(run,0,'fixture','running',batch,cmds);
   raise exception 'accepted invalid calibration';
 exception when others then if sqlerrm<>'Probe response or calibration needs review' then raise; end if; end;
 perform public.install_autopair_batch(run,0,'fixture','running',batch,cmds);
 update public.project_control_commands q set status='succeeded', completed_at=now() where q.batch_id=batch;
 update public.device_config_state set pairings=pairs,updated_at=now() where device_id=device;
 update public.rhee_discovery_runs set progress=(progress-'batch')||'{"handoffPhase":"launch"}'::jsonb,
   lease_until=now()+interval '1 min' where id=run;
 spec:=jsonb_build_object('name','Dry fixture','mode','calibration','bench_calibration_name','curve','assignments',assignments);
 expected:=jsonb_build_object('live_study',true,'pairing_names',names,'study_bindings',bindings,'target_vwc',5,'open_time_seconds',1,'measurement_interval_seconds',30);
 c:=jsonb_build_object('command_type','bulk_update_pairings','payload',expected,'client_request_id',gen_random_uuid(),'confirm',false);
 compiled:=jsonb_build_object('requires_controller_stop',false,'final_controller_state','running','commands',jsonb_build_array(c));
 begin
   perform public.finish_autopair_experiment(run,1,'fixture',spec,jsonb_set(compiled,'{commands,0,payload,target_vwc}','30'));
   raise exception 'accepted wrong target';
 exception when others then if sqlerrm<>'Watering differs from the submitted setup' then raise; end if; end;
 begin
   update public.device_config_state set pairings=jsonb_set(pairs,'{2,Sensor,address}','"wrong"') where device_id=device;
   perform public.finish_autopair_experiment(run,1,'fixture',spec,compiled);
   raise exception 'accepted changed sensor';
 exception when others then if sqlerrm<>'Pairing changed or is reserved' then raise; end if; end;
 perform public.finish_autopair_experiment(run,1,'fixture',spec,compiled);
 select (progress->>'experimentId')::uuid into strict study from public.rhee_discovery_runs where status='closed' and id=run;
 if (select count(*) from public.experiment_assignments where experiment_id=study)<>4
   or (select count(*) from public.project_control_commands where experiment_id=study and payload=expected)<>1
   or (select count(*) from public.project_control_commands where device_id=device)<>5 then raise exception 'unexpected plan'; end if;
 begin
   perform public.finish_autopair_experiment(run,1,'fixture',spec,compiled);
   raise exception 'duplicate was accepted';
 exception when others then if sqlerrm<>'AutoPair handoff changed or requires review' then raise; end if; end;
 raise notice 'One experiment, two sensing-only pots, two controlled pots, no repeat or system transition.';
end $$;
rollback;
