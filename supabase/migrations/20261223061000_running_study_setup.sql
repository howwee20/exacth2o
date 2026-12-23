-- A study owns only the selected assignments. Never enqueue a system transition.
create or replace function public.study_controller_ready(p_project uuid, p_device text, p_hash text)
returns boolean language sql stable security definer set search_path='' as $$
 select exists (
  select 1 from public.device_runtime_state s join public.device_control_executor_status x using(project_id,device_id)
  where s.project_id=p_project and s.device_id=p_device and s.config_hash=p_hash and s.state_fresh_until>now()
    and upper(s.controller_state)='RUNNING' and x.sync_ready and x.local_api_reachable and not x.dry_run
    and x.observed_at>now()-interval '2 minutes'
    and x.executor_version ~ '^exacth2o-control-executor/(0\.([7-9]|[1-9][0-9]+)|[1-9][0-9]*\.[0-9]+)\.[0-9]+(\+.+)?$'
 );
$$;
revoke all on function public.study_controller_ready(uuid,text,text) from public,anon,authenticated;

create or replace function public.apply_rhee_discovery_batch(run_id uuid, expected_revision integer,
 expected_hash text, restore_state text, batch_id uuid, commands jsonb)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
 r public.rhee_discovery_runs;
 c public.device_config_state;
 v public.manual_valve_routes;
 queued public.project_control_commands;
 previous_id uuid;
 cmd jsonb;
 matched jsonb;
 expected jsonb;
 n text;
 used_names text[] := '{}';
 used_keys text[] := '{}';
 used_pots integer[] := '{}';
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Service role required'; end if;
 select * into strict r from public.rhee_discovery_runs where id=run_id for update;
 if r.status<>'review' or r.revision is distinct from expected_revision or r.lease_until is null or r.lease_until<=now()
  then raise exception 'Review expired'; end if;
 if batch_id is null or exists(select 1 from public.project_control_commands q where q.batch_id=$5)
    or restore_state is distinct from 'running' or not public.study_controller_ready(r.project_id,r.device_id,expected_hash)
    then raise exception 'Check current running controller and batch'; end if;
 select * into strict c from public.device_config_state
  where project_id=r.project_id and device_id=r.device_id and config_hash=expected_hash for share;
 if jsonb_typeof(commands) is distinct from 'array' or jsonb_array_length(commands) not between 1 and 19
   or jsonb_array_length(r.progress->'matches') is distinct from jsonb_array_length(r.setup->'pots')
   or coalesce(jsonb_array_length(r.progress->'missing'),0)>0 or coalesce(jsonb_array_length(r.progress->'unconfirmed'),0)>0
   or not exists(select from jsonb_array_elements(c.calibrations) curve where curve->>'name'=r.setup->>'curve')
   then raise exception 'Incomplete discovery or unavailable soil curve'; end if;
 perform set_config('exacth2o.discovery_actor',r.owner_id::text,true);
 for cmd in select * from jsonb_array_elements(commands) loop
  n:=cmd#>>'{payload,name}';
  select value into strict matched from jsonb_array_elements(r.progress->'matches') where value->>'name'=n;
  select m.* into strict v from public.manual_valve_routes m join public.machine_installations i using(project_id,device_id)
   where m.project_id=r.project_id and m.device_id=r.device_id and m.pot_number=(matched->>'pot')::integer
    and m.status='confirmed' and not m.requires_binding and not(m.pot_number=any(i.protected_pots))
    and '0x'||to_hex(m.relay_address)||':'||m.channel=lower(matched->>'valveKey')
    and exists(select from jsonb_array_elements(r.setup->'pots') pot where pot->>'pot'=matched->>'pot')
   for share of m,i;
  expected:=jsonb_build_object('live_study',true,'name',n,'sensor_key',matched->>'sensorKey','valve_key',matched->>'valveKey',
    'calibration_name',r.setup->>'curve','disable_watering',true,'open_time_seconds',1,'measurement_interval_seconds',30);
  if cmd->>'command_type' is distinct from 'create_pairing' or cmd->'payload' is distinct from expected
   or cmd->>'client_request_id' is null or lower(n)=any(used_names) or matched->>'sensorKey'=any(used_keys)
   or v.pot_number=any(used_pots)
   or exists(select from public.manual_valve_routes m where m.project_id=r.project_id and m.device_id=r.device_id
    and m.relay_address=v.relay_address and m.channel=v.channel and m.pot_number<>v.pot_number)
   or exists(select from jsonb_array_elements(c.pairings) p where lower(p->>'name')=lower(n)
     or (p#>>'{Sensor,boardSerialId}')||':'||(p#>>'{Sensor,address}')=matched->>'sensorKey'
     or (lower(p#>>'{Valve,relayAddress}') in (v.relay_address::text,'0x'||to_hex(v.relay_address)) and (p#>>'{Valve,address}')::int=v.channel))
   or exists(select from public.autopair_recording_holds(r.project_id,r.device_id) h
    where h.pot_number=v.pot_number or h.sensor_key=matched->>'sensorKey')
   or exists(select from public.experiments e join public.experiment_assignments a on a.revision_id=e.current_revision_id
     where e.project_id=r.project_id and public.experiment_holds_pots(e.status) and (a.pot_number=v.pot_number
      or a.sensor_key_snapshot=matched->>'sensorKey' or lower(a.pairing_name)=lower(n)
      or lower(a.valve_key_snapshot) in (lower(matched->>'valveKey'),v.relay_address||':'||v.channel)))
   then raise exception 'Pairing changed or is reserved'; end if;
  used_names:=array_append(used_names,lower(n));
  used_keys:=array_append(used_keys,matched->>'sensorKey');
  used_pots:=array_append(used_pots,v.pot_number);
  select * into strict queued from public.enqueue_portal_control_command(r.project_id,r.device_id,'create_pairing',
    expected,r.owner_id,now()+interval '15 minutes',true,now(),(cmd->>'client_request_id')::uuid);
  if queued.batch_id is not null or queued.experiment_id is not null or queued.payload is distinct from expected
     or queued.status is distinct from 'queued' or queued.requested_at<now() then raise exception 'Command already exists'; end if;
  update public.project_control_commands set batch_id=$5,depends_on_command_id=previous_id where id=queued.id;
  previous_id:=queued.id;
 end loop;
 update public.rhee_discovery_runs set status='applying', progress=progress||jsonb_build_object('batch',$5,
  'message','Installing matched sensors and the soil curve with watering off on the new pots.'),
  revision=revision+1,lease_until=null,updated_at=now() where id=run_id;
end $$;
revoke all on function public.apply_rhee_discovery_batch(uuid,integer,text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.apply_rhee_discovery_batch(uuid,integer,text,text,uuid,jsonb) to service_role;

-- Keep the existing revision, access, limit and lifecycle checks. Fail this
-- migration if the old plan contract has changed under us.
do $migration$
declare
 src text:=pg_get_functiondef('public.attach_experiment_control_plan(uuid,uuid,jsonb,jsonb,timestamptz,text)'::regprocedure);
 old_guard text:=$old$    if commands->0->>'command_type' <> 'update_system_state'
      or commands->0->'payload'->>'state' <> 'stopped'
      or commands->(command_count - 1)->>'command_type' <> 'update_system_state'
      or commands->(command_count - 1)->'payload'->>'state' <> 'running' then
      raise exception 'Controller plans must stop before editing and resume last';
    end if;$old$;
 live_guard text:=$new$    if not public.study_controller_ready(experiment_record.project_id,config_record.device_id,expected_config_hash)
      then raise exception 'Running study setup is unavailable'; end if;
    if exists(select from jsonb_array_elements(commands) item
      where item->>'command_type' is distinct from 'bulk_update_pairings'
        or item#>'{payload,live_study}' is distinct from 'true'::jsonb
        or jsonb_typeof(item#>'{payload,study_bindings}') is distinct from 'array'
        or jsonb_typeof(item#>'{payload,pairing_names}') is distinct from 'array'
        or jsonb_array_length(item#>'{payload,study_bindings}')=0
        or jsonb_array_length(item#>'{payload,study_bindings}')<>jsonb_array_length(item#>'{payload,pairing_names}'))
      then raise exception 'Study plans can only update assigned settings'; end if;
    if exists(select from jsonb_array_elements(commands) item,
      lateral jsonb_array_elements(item#>'{payload,study_bindings}') with ordinality b(binding,pos)
      where binding->>'name' is distinct from (item#>'{payload,pairing_names}')->>(pos::int-1)
        or not exists(select from jsonb_array_elements(config_record.pairings) p
          where p->>'name'=binding->>'name'
           and (p#>>'{Sensor,boardSerialId}')||':'||(p#>>'{Sensor,address}')=binding->>'sensor_key'
           and (p#>>'{Valve,relayAddress}')||':'||(p#>>'{Valve,address}')=binding->>'valve_key'
           and p#>>'{Calibration,name}' is not distinct from binding->>'calibration_name'))
      or exists(select from jsonb_array_elements(commands) item,
        lateral jsonb_array_elements_text(item#>'{payload,pairing_names}') as chosen(pair_name)
        group by pair_name having count(*)>1)
      then raise exception 'Study bindings repeat or differ from current inventory'; end if;$new$;
begin
 if strpos(src,old_guard)=0 then raise exception 'Unexpected attach_experiment_control_plan definition'; end if;
 execute replace(src,old_guard,live_guard);
end $migration$;
