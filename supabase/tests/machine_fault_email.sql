-- Local restore fixture only. No pg_net, real addresses or controller commands.
begin;
do $$
declare
  org uuid := (select organization_id from public.projects limit 1);
  pid uuid; uid uuid; did text; addr text; lab text; n integer; extra integer;
  job public.notification_outbox%rowtype;
  clear jsonb := '{"valve_lock":{"checked":true,"locked":false}}';
  prior_job uuid;
  rev uuid; study uuid;
begin
  if has_function_privilege('authenticated','public.evaluate_machine_email()','execute')
    or has_function_privilege('anon','public.machine_sensor_gaps(uuid,text,uuid)','execute')
    or has_table_privilege('authenticated','public.machine_email_state','select')
  then raise exception 'Worker access exposed'; end if;
  perform set_config('request.jwt.claim.role','service_role',true);
  for lab,n,extra in select * from (values ('4 Pot Testbed',4,0),('Walker Pi',6,90),('Rhee',57,0)) x loop
    pid := gen_random_uuid(); uid := gen_random_uuid(); did := 'synthetic-'||pid; addr := uid||'@example.invalid';
    insert into public.projects(id,organization_id,slug,name) values(pid,org,did,lab);
    insert into public.devices(id,organization_id,project_id,name) values(did,org,pid,lab);
    insert into public.machine_installations(project_id,device_id,label,created_at) values(pid,did,lab,now()-interval '1 hour');
    insert into auth.users(id,email,email_confirmed_at) values(uid,addr,now());
    insert into public.portal_access(project_id,user_id,email,role,access_scope) values(pid,uid,addr,'admin','project');
    perform set_config('request.jwt.claim.sub',uid::text,true);
    perform public.set_notification_preference(pid,'email',true,addr,array['pot_moisture']);
    perform public.evaluate_machine_email();
    if exists(select from public.notification_outbox where user_id=uid) then raise exception 'Unsolicited mail'; end if;
    begin
      perform public.set_notification_preference(pid,'email',true,'other@example.invalid',array['machine_fault']);
      raise exception 'Unverified destination accepted';
    exception when raise_exception then if sqlerrm not like 'Machine alerts require%' then raise; end if; end;
    begin
      perform public.set_notification_preference(pid,'portal',true,null,array['machine_fault']);
      raise exception 'Portal fault channel accepted';
    exception when raise_exception then if sqlerrm not like 'Machine alerts require%' then raise; end if; end;
    perform public.set_notification_preference(pid,'email',true,addr,array['pot_moisture','machine_fault']);
    -- Missing heartbeat is detected independently of both a study and a running device.
    perform public.evaluate_machine_email(); perform public.evaluate_machine_email();
    select * into strict job from public.claim_notification_outbox() where user_id=uid;
    if not public.email_notification_allowed(job.id) or job.destination<>addr or job.channel<>'email'
      or job.metadata->>'kind'<>'connection' or position(lab in job.subject)=0
      or position(pid::text in job.body)=0 or position('UTC' in job.body)=0 then raise exception 'Wrong notification'; end if;
    perform public.finish_notification_delivery(job.id,job.attempt_count,'accepted','dry-inbox');
    insert into public.device_runtime_state(project_id,device_id,state_fresh_until,controller_state,raw_status,pi_online)
      values(pid,did,now()+interval '150 seconds','STOPPED',clear,true);
    insert into public.manual_valve_routes(project_id,device_id,pot_number,status,relay_address,channel,source)
      select pid,did,k,'confirmed',32+(k-1)/32,1+(k-1)%32,'dry' from generate_series(1,n)k;
    insert into public.device_config_state(project_id,device_id,pairings)
      select pid,did,jsonb_agg(jsonb_build_object('name','pair-'||k,'MeasurementInterval',300000,
        'Sensor',jsonb_build_object('boardSerialId','board','address',k::text),
        'Valve',jsonb_build_object('relayAddress','0x'||to_hex(32+(k-1)/32),'address',(1+(k-1)%32)::text)))
      from generate_series(1,n+extra)k;
    perform public.evaluate_machine_email();
    select * into strict job from public.claim_notification_outbox() where user_id=uid;
    if job.metadata->>'kind'<>'connection' or job.metadata->>'recovered'<>'true' then raise exception 'Bad reconnect'; end if;
    perform public.finish_notification_delivery(job.id,job.attempt_count,'accepted','dry-inbox');
    update public.device_runtime_state set controller_state='RUNNING' where device_id=did;
    insert into public.sensor_readings(event_id,organization_id,project_id,device_id,pairing_name,sensor_key,device_recorded_at,raw_value)
      select gen_random_uuid()::text,org,pid,did,'pair-1',probe,at_time,1900 from
        (values ('board:1',now()-interval '16 minutes'),('board:1',now()+interval '1 minute'),('wrong',now())) v(probe,at_time);
    perform public.evaluate_machine_email(); perform public.evaluate_machine_email();
    select * into strict job from public.claim_notification_outbox() where user_id=uid;
    if job.metadata->>'kind'<>'sensor' or not public.email_notification_allowed(job.id)
      or position(n||' sensor(s)' in job.body)=0 then raise exception 'Sensor count for %: %',lab,job.body; end if;
    perform public.finish_notification_delivery(job.id,job.attempt_count,'accepted','dry-inbox');
    insert into public.sensor_readings(event_id,organization_id,project_id,device_id,pairing_name,sensor_key,device_recorded_at,raw_value)
      select gen_random_uuid()::text,org,pid,did,'pair-'||k,'board:'||k,now(),1900 from generate_series(1,n)k;
    perform public.evaluate_machine_email();
    select * into strict job from public.claim_notification_outbox() where user_id=uid;
    if job.metadata->>'kind'<>'sensor' or job.metadata->>'recovered'<>'true' then raise exception 'Bad sensor recovery'; end if;
    perform public.finish_notification_delivery(job.id,job.attempt_count,'accepted','dry-inbox');
    update public.device_runtime_state set raw_status='{"valve_lock":{"checked":true,"locked":false,"outlets":[{"relayAddress":32,"address":4}]}}' where device_id=did;
    perform public.evaluate_machine_email(); perform public.evaluate_machine_email();
    select * into strict job from public.claim_notification_outbox() where user_id=uid;
    if job.metadata->>'kind'<>'valve' or position('32/4' in job.body)=0 then raise exception 'Missing outlet'; end if;
    perform public.finish_notification_delivery(job.id,job.attempt_count,'accepted','dry-inbox');
    update public.device_runtime_state set raw_status='{"valve_lock":{"locked":false,"checked":false}}' where device_id=did;
    perform public.evaluate_machine_email();
    if exists(select from public.notification_outbox where user_id=uid and status='pending') then raise exception 'False recovery'; end if;
    update public.device_runtime_state set raw_status=clear where device_id=did;
    perform public.evaluate_machine_email(); perform public.evaluate_machine_email();
    select * into strict job from public.claim_notification_outbox() where user_id=uid;
    if job.metadata->>'kind'<>'valve' or job.metadata->>'recovered'<>'true' then raise exception 'Missing clear'; end if;
    perform public.finish_notification_delivery(job.id,job.attempt_count,'accepted','dry-inbox');
    if (select count(*) from public.notification_outbox where user_id=uid and channel='email' and status='delivered')<>6
      or exists(select from public.moisture_alert_queue where user_id=uid)
      or exists(select from public.notification_outbox where user_id=uid and channel<>'email')
      then raise exception 'Unexpected delivery'; end if;
    -- A stale controller must suppress secondary faults and cannot clear a previous lock.
    update public.device_runtime_state set state_observed_at=now()-interval '6 minutes',state_fresh_until=now()-interval '3 minutes',
      raw_status='{"valve_lock":{"checked":true,"locked":true}}' where device_id=did;
    perform public.evaluate_machine_email();
    select id into strict prior_job from public.notification_outbox where user_id=uid and status='pending' and metadata->>'kind'='connection';
    update public.device_runtime_state set state_observed_at=now(),state_fresh_until=now()+interval '150 seconds' where device_id=did;
    perform public.evaluate_machine_email();
    if public.email_notification_allowed(prior_job) then raise exception 'Obsolete offline alert'; end if;
    select id into strict prior_job from public.notification_outbox where user_id=uid and status='pending' and metadata->>'kind'='valve';
    if not public.email_notification_allowed(prior_job) then raise exception 'Missing controller lock'; end if;
    perform public.set_notification_preference(pid,'email',true,addr,array['pot_moisture']);
    if public.email_notification_allowed(prior_job) then raise exception 'Opt out ignored'; end if;
    perform public.set_notification_preference(pid,'email',true,addr,array['machine_fault']);
    if public.email_notification_allowed(prior_job) then raise exception 'Stale job resumed'; end if;
    study := gen_random_uuid(); rev := gen_random_uuid();
    insert into public.experiments(id,project_id,slug,name,mode,status,current_revision_id)
      values(study,pid,'synthetic-study','Synthetic','observation','published_sensing',rev);
    insert into public.experiment_revisions(id,experiment_id,project_id,version,source,spec) values(rev,study,pid,1,'manual','{}');
    insert into public.experiment_assignments(revision_id,experiment_id,project_id,pairing_name,zone,pot_number,sensor_key_snapshot,valve_key_snapshot)
      values(rev,study,pid,'unrouted',1,99,'board:study','unrouted');
    if public.machine_sensor_gaps(pid,did,uid) is distinct from array['board:study'] then raise exception 'Study probe lost'; end if;
    perform public.evaluate_machine_email();
    select id into strict prior_job from public.notification_outbox where user_id=uid and status='pending' and metadata->>'kind'='sensor';
    delete from public.portal_access where user_id=uid and project_id=pid;
    if public.email_notification_allowed(prior_job) then raise exception 'Revoked member allowed'; end if;
    update public.notification_outbox set status='canceled' where user_id=uid and status='pending';
    raise notice '%: email only, % sensors, % uncommissioned slots, three faults and three recoveries passed', lab,n,extra;
  end loop;
end $$;
rollback;
