-- Only future Rhee setup forms use this installed curve. No pairing, experiment,
-- running discovery, stored sensor reading or controller configuration is rewritten.
update public.machine_installations i set default_curve='Corrected Calibration (+10)'
where i.label='Rhee' and i.default_curve='matts greenhouse pots'
 and exists(select from public.device_config_state d, lateral jsonb_array_elements(d.calibrations) c
   where d.project_id=i.project_id and d.device_id=i.device_id and c->>'name'='Corrected Calibration (+10)'
   and c->>'polynomialCoefficientsCommaDelimited'='110.68,-0.1289,0.00004,0,0,0');

-- Reuse the existing sensing publisher with the owner from a locked run. This private
-- overload has no client or service_role grants. Never save a JWT or rewrite auth claims.
do $$
declare src text := pg_get_functiondef('public.publish_sensing_experiment(uuid,jsonb,timestamptz,text,text,text)'::regprocedure);
begin
 if position('public.publish_sensing_experiment(' in src)=0 or position('caller_id uuid := auth.uid();' in src)=0
   then raise exception 'Unexpected sensing publisher definition'; end if;
 src:=replace(src,'public.publish_sensing_experiment(','public.publish_autopair_sensing_for_owner(verified_owner uuid, ');
 execute replace(src,'caller_id uuid := auth.uid();','caller_id uuid := verified_owner;');
end $$;
revoke all on function public.publish_autopair_sensing_for_owner(uuid,uuid,jsonb,timestamptz,text,text,text)
 from public,anon,authenticated,service_role;

-- The same checks apply before every install batch and again immediately before launch.
create function public.lock_autopair_handoff(run_id uuid, expected_revision integer, expected_stage text)
returns public.rhee_discovery_runs language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.rhee_discovery_runs; p jsonb; evidence jsonb; cnt integer;
begin
 if auth.role() is distinct from 'service_role' then raise exception 'Service role required'; end if;
 select * into strict r from public.rhee_discovery_runs where id=run_id for update;
 cnt:=jsonb_array_length(r.setup->'pots');
 if r.status<>'applying' or r.worker_version<>2 or r.revision is distinct from expected_revision
   or r.lease_until is null or r.lease_until<=now()
   or r.progress->'handoffVersion' is distinct from '1'::jsonb
   or r.progress->>'handoffPhase' is distinct from expected_stage or r.progress ? 'batch'
   or r.progress ? 'handoffError' or r.progress ? 'experimentSlug'
   or r.progress#>>'{intent,phase}' is distinct from 'pairing' or r.progress#>'{intent,experimentId}' is not null
   or r.progress#>>'{intent,alerts,enabled}'='true' or r.setup->>'retest'='true'
   or coalesce(r.setup->'existing','[]')<>'[]' or r.progress#>'{intent,draft,assignments}' is distinct from '[]'::jsonb
   or cnt is null or cnt not between 1 and 100 or jsonb_array_length(r.progress->'matches') is distinct from cnt
   or r.progress->'missing' is distinct from '[]'::jsonb
   or coalesce(r.progress->'unconfirmed','[]')<>'[]' or coalesce(r.progress->'unanswered','[]')<>'[]'
   or coalesce(r.progress->'leftOut','[]')<>'[]' or coalesce(r.progress->'flagged','[]')<>'[]'
   or coalesce(r.progress->'pending','{}')<>'{}' or coalesce(r.progress->'deferred','{}')<>'{}'
   then raise exception 'AutoPair handoff changed or requires review'; end if;
 perform 1 from public.portal_access pa where pa.project_id=r.project_id and pa.user_id=r.owner_id
   and pa.access_scope='project' and pa.role in ('admin','researcher') for share;
 if not found then raise exception 'Researcher access required'; end if;
 for p in select value from jsonb_array_elements(r.setup->'pots') loop
   evidence:=r.progress->'evidence'->(p->>'pot');
   if evidence->'complete' is distinct from 'true'::jsonb or evidence->>'reason' is distinct from 'Matched'
     or evidence#>'{adaptive,review}' is distinct from 'false'::jsonb
     or jsonb_array_length(evidence->'postVwc') is distinct from 2
     or exists(select from jsonb_array_elements(evidence->'postVwc') s where jsonb_typeof(s)<>'number'
          or (s::text)::numeric not between 0 and 100)
     or (select count(*) from jsonb_array_elements(r.progress->'matches') m
          where m->'pot'=p->'pot' and m->>'valveKey'=r.progress->'selectedValves'->>(p->>'pot'))<>1
     then raise exception 'Probe response or calibration needs review'; end if;
 end loop;
 return r;
end $$;
revoke all on function public.lock_autopair_handoff(uuid,integer,text) from public,anon,authenticated,service_role;

-- Keep the worker dispatchable across restarts. The intermediate review state is
-- private to this transaction. The original RPC still checks every valve and hold.
create function public.install_autopair_batch(run_id uuid, expected_revision integer, expected_hash text,
 restore_state text, batch_id uuid, commands jsonb)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 perform public.lock_autopair_handoff(run_id,expected_revision,'install');
 update public.rhee_discovery_runs set status='review' where id=run_id;
 perform public.apply_rhee_discovery_batch(run_id,expected_revision,expected_hash,restore_state,batch_id,commands);
end $$;
revoke all on function public.install_autopair_batch(uuid,integer,text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.install_autopair_batch(uuid,integer,text,text,uuid,jsonb) to service_role;

-- One atomic commit owns creation, plan, commands and the closed run. A lost
-- response cannot orphan a study or let another tab queue the same plan again.
create function public.finish_autopair_experiment(run_id uuid, expected_revision integer, expected_hash text,
 reviewed_draft jsonb, compiled_plan jsonb)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
 r public.rhee_discovery_runs;
 c public.device_config_state;
 v public.manual_valve_routes;
 p jsonb; m jsonb; a jsonb; n text; payload jsonb; cmd jsonb;
 pub record; plan record; queued public.project_control_commands; prev_id uuid;
begin
 r:=public.lock_autopair_handoff(run_id,expected_revision,'launch');
 perform pg_advisory_xact_lock(hashtextextended(r.project_id::text||':'||r.device_id,0));
 select * into strict c from public.device_config_state
  where project_id=r.project_id and device_id=r.device_id and config_hash=expected_hash for share;
 if not public.study_controller_ready(r.project_id,r.device_id,expected_hash)
    or (select d.device_id from public.device_config_state d where d.project_id=r.project_id order by d.updated_at desc limit 1)
       is distinct from r.device_id
    or not exists(select from jsonb_array_elements(c.calibrations) curve where curve->>'name'=r.setup->>'curve'
      and to_jsonb(string_to_array(curve->>'polynomialCoefficientsCommaDelimited',',')::float8[])=r.progress->'coefficients')
    then raise exception 'Check the running controller and calibration'; end if;
 if reviewed_draft->'mode' is distinct from r.setup->'mode' or reviewed_draft->'name' is distinct from r.setup->'name'
   or jsonb_array_length(reviewed_draft->'assignments') is distinct from jsonb_array_length(r.setup->'pots')
   or (r.setup->>'mode'='calibration' and reviewed_draft->'bench_calibration_name' is distinct from r.setup->'curve')
   or compiled_plan->'requires_controller_stop' is distinct from 'false'::jsonb
   or compiled_plan->>'final_controller_state' is distinct from 'running'
   then raise exception 'AutoPair plan differs from the submitted setup'; end if;
 for p in select value from jsonb_array_elements(r.setup->'pots') loop
   select value into strict m from jsonb_array_elements(r.progress->'matches') where value->'pot'=p->'pot';
   n:=m->>'name';
   select value into strict a from jsonb_array_elements(reviewed_draft->'assignments') where value->>'pairing_name'=n;
   select route.* into strict v from public.manual_valve_routes route join public.machine_installations i using(project_id,device_id)
    where route.project_id=r.project_id and route.device_id=r.device_id and route.pot_number=(p->>'pot')::integer
      and route.status='confirmed' and not route.requires_binding and not(route.pot_number=any(i.protected_pots))
      and '0x'||to_hex(route.relay_address)||':'||route.channel=lower(m->>'valveKey') for share of route,i;
   if a->>'treatment' is distinct from trim(p->>'group') or a->'target_vwc_percent' is distinct from p->'target'
     or a->'watering_enabled' is distinct from to_jsonb(p->'target'<>'null'::jsonb)
     or a->'valve_open_seconds' is distinct from '1'::jsonb or a->'measurement_interval_minutes' is distinct from '0.5'::jsonb
     or not exists(select from jsonb_array_elements(c.pairings) pair where pair->>'name'=n
       and pair#>>'{Sensor,boardSerialId}'||':'||(pair#>>'{Sensor,address}')=m->>'sensorKey'
       and lower(pair#>>'{Valve,relayAddress}') in (v.relay_address::text,'0x'||to_hex(v.relay_address))
       and (pair#>>'{Valve,address}')::int=v.channel and pair#>>'{Calibration,name}'=r.setup->>'curve'
       and (pair->>'WTCPercentLimit')::numeric=-999999 and (pair->>'ValveOpenTime')::numeric=1000
       and (pair->>'MeasurementInterval')::numeric=30000)
     or exists(select from public.autopair_recording_holds(r.project_id,r.device_id) h
        where h.pot_number=v.pot_number or h.sensor_key=m->>'sensorKey')
     or exists(select from public.experiments e join public.experiment_assignments ea on ea.revision_id=e.current_revision_id
        where e.project_id=r.project_id and public.experiment_holds_pots(e.status) and
        (ea.pot_number=v.pot_number or ea.sensor_key_snapshot=m->>'sensorKey' or lower(ea.pairing_name)=lower(n)
         or lower(ea.valve_key_snapshot) in (lower(m->>'valveKey'),v.relay_address||':'||v.channel)))
     then raise exception 'Pairing changed or is reserved'; end if;
   select item->'payload' into payload from jsonb_array_elements(compiled_plan->'commands') item
     where (item#>'{payload,pairing_names}') ? n;
   if (p->'target'='null'::jsonb and payload is not null)
     or (p->'target'<>'null'::jsonb and (payload->'target_vwc' is distinct from p->'target'
       or payload->'open_time_seconds' is distinct from '1'::jsonb
       or payload->'measurement_interval_seconds' is distinct from '30'::jsonb or payload ? 'disable_watering'))
     then raise exception 'Watering differs from the submitted setup'; end if;
 end loop;
 select * into strict pub from public.publish_autopair_sensing_for_owner(r.owner_id,r.project_id,
    reviewed_draft||jsonb_build_object('mode',case when r.setup->>'mode'='calibration' then 'calibration' else 'observation' end,
    'watering_requested',false),c.updated_at,'manual',null,null);
 select * into strict plan from public.attach_experiment_control_plan(pub.experiment_id,r.owner_id,reviewed_draft,
    compiled_plan,c.updated_at,c.config_hash);
 for cmd in select value from jsonb_array_elements(compiled_plan->'commands') loop
   select * into strict queued from public.enqueue_portal_control_command_v2(r.project_id,r.device_id,
     cmd->>'command_type',cmd->'payload',r.owner_id,now()+interval '15 minutes',true,now(),
     (cmd->>'client_request_id')::uuid,prev_id,plan.batch_id,pub.experiment_id);
   if queued.status is distinct from 'queued' or queued.experiment_id is distinct from pub.experiment_id
     or queued.batch_id is distinct from plan.batch_id then raise exception 'Controller plan changed'; end if;
   prev_id:=queued.id;
 end loop;
 update public.rhee_discovery_runs set status='closed',revision=revision+1,lease_until=null,dispatch_token=null,
   updated_at=now(),progress=(progress-'handoffPhase')||jsonb_build_object('experimentSlug',pub.experiment_slug,
   'experimentId',pub.experiment_id,'message','Verified pairings saved and experiment created.') where id=run_id;
end $$;
revoke all on function public.finish_autopair_experiment(uuid,integer,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.finish_autopair_experiment(uuid,integer,text,jsonb,jsonb) to service_role;
