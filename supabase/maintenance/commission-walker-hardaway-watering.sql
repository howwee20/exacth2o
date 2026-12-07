-- Applies only after the previously field-confirmed six outputs are read back from Walker.
-- Creates a watering-off control plan for the existing study. Never enqueues a controller command.
do $$
declare
  study public.walker_portal_experiments;
  config public.device_config_state;
  trial jsonb;
  probe public.walker_observation_sensor_metadata;
  native jsonb;
  item jsonb;
  plan jsonb := '[]';
  revision uuid := gen_random_uuid();
  pot integer;
  channel integer;
  selected integer[] := '{}';
  field_seconds integer;
  curve double precision[];
  study_uuid constant uuid := 'e9728067-5ead-44fb-b334-ae88413edf71';
begin
  select * into strict study from public.walker_portal_experiments w where w.id=study_uuid for update;
  if exists(select from public.experiments e where e.id=study.id and e.project_id=study.project_id) then return; end if;
  if study.status<>'active' or study.recording_state<>'recording' or cardinality(study.sensor_ids)<>6 or
     cardinality(study.pending_pot_numbers)<>0 or study.plan->>'mode'<>'calibration' then
    raise exception 'Hardaway study changed; review it before commissioning';
  end if;
  select c.* into strict config from public.device_config_state c join public.device_runtime_state r
    on r.project_id=c.project_id and r.device_id=c.device_id and r.config_hash=c.config_hash
    where c.project_id=study.project_id and c.device_id=study.device_id
      and r.controller_state='RUNNING' and r.state_fresh_until>now()
      and r.raw_status->'valve_lock'->>'locked'='false' and r.raw_status->'valve_lock'->>'checked'='true';
  select b.coefficients into strict curve from public.soil_bench_calibrations b
    where b.project_id=study.project_id and b.device_id=study.device_id and b.name=study.plan->>'bench_calibration_name';
  insert into public.experiments (id,project_id,slug,name,description,mode,status,watering_state,started_at,created_by)
    values(study.id,study.project_id,'hardaway-switchgrass',study.name,coalesce(study.plan->>'description',''),
      'calibration','published_sensing','off',study.started_at,study.created_by);
  insert into public.experiment_revisions (id,experiment_id,project_id,version,source,spec,inventory_updated_at,inventory_hash,created_by)
    values(revision,study.id,study.project_id,1,'manual','{}',config.updated_at,config.config_hash,study.created_by);
  for trial in select t.evidence from public.walker_study_autopair_trials t where t.study_id=study.id
      and t.project_id=study.project_id and t.device_id=study.device_id order by t.pot_number loop
    pot := (trial->'target'->>'pot')::int;
    channel := (trial->'target'->>'channel')::int;
    field_seconds := round((trial->'accepted_match'->>'duration_seconds')::numeric)::int;
    if pot not between 51 and 56 or pot=any(selected) or channel<>pot-48 or field_seconds not between 5 and 7
       or trial->'target'->>'board' is distinct from '0x20'
       or trial->'receipt'->>'status' is distinct from 'closed'
       or trial->'accepted_match'->>'field_confirmed' is distinct from 'true' then
      raise exception 'Field receipt is incomplete for pot %',pot;
    end if;
    select s.* into strict probe from public.walker_study_probe_matches m
    join public.walker_observation_sensor_metadata s using(project_id,device_id,source_sensor_id)
    where m.study_id=study.id and m.pot_number=pot and s.sensor_key=trial->'accepted_match'->>'probe'
      and s.source_sensor_id=any(study.sensor_ids);
    select p into strict native from jsonb_array_elements(config.pairings) p where p->>'name'=probe.source_pairing_name
      and (p->'Sensor'->>'boardSerialId')||':'||(p->'Sensor'->>'address')=probe.sensor_key
      and p->'Valve'->>'relayAddress'='0x20' and p->'Valve'->>'address'=channel::text
      and (p->>'WTCPercentLimit')::numeric<=0 and (p->>'ValveOpenTime')::int=0;
    if (string_to_array(native->'Calibration'->>'polynomialCoefficientsCommaDelimited',',')::double precision[])[1:cardinality(curve)]
         is distinct from curve then raise exception 'Live soil calibration differs on pot %',pot; end if;
    select a into strict item from jsonb_array_elements(study.plan->'assignments') a
      where (a->>'sensor_id')::int=probe.source_sensor_id and (a->>'target_vwc_percent')::numeric between 0 and 80;
    item := item - 'sensor_id' - 'pot_number' || jsonb_build_object('pairing_name',probe.source_pairing_name,
      'watering_enabled',false,'valve_open_seconds',5,'measurement_interval_minutes',(native->>'MeasurementInterval')::numeric/60000);
    plan := plan || jsonb_build_array(item);
    insert into public.manual_valve_routes (project_id,device_id,pot_number,status,relay_address,channel,source,evidence,requires_binding)
      values(study.project_id,study.device_id,pot,'confirmed',32,channel,'walker_field_trial',
        'Field-confirmed Hardaway probe '||probe.sensor_key||'; closed controller receipt '||(trial->'receipt'->>'pulseId'),true);
    insert into public.experiment_assignments (revision_id,experiment_id,project_id,pairing_name,zone,pot_number,crop,treatment,block,
      substrate,notes,target_vwc_percent,measurement_interval_minutes,sensor_key_snapshot,valve_key_snapshot,calibration_name_snapshot,
      source_target_vwc_percent,source_valve_open_time_ms,source_measurement_interval_ms)
    values(revision,study.id,study.project_id,probe.source_pairing_name,3,pot,item->>'crop',item->>'treatment',item->>'block',
      item->>'substrate',item->>'notes',(item->>'target_vwc_percent')::numeric,(item->>'measurement_interval_minutes')::numeric,
      probe.sensor_key,'0x20:'||channel::text,native->'Calibration'->>'name',(native->>'WTCPercentLimit')::numeric,0,
      (native->>'MeasurementInterval')::int);
    selected:=array_append(selected,pot);
  end loop;
  if cardinality(selected)<>6 then raise exception 'All six field receipts are required'; end if;
  update public.experiment_revisions set spec=jsonb_build_object('name',study.name,'mode','calibration',
    'description',coalesce(study.plan->>'description',''),'start_date',study.started_at,'assignments',plan,
    'bench_calibration_name',study.plan->>'bench_calibration_name','visibility_roles',jsonb_build_array('admin','researcher'),
    'controller_changes_requested',false,'questions','[]'::jsonb)
  where id=revision;
  update public.experiments set current_revision_id=revision where id=study.id;
end $$;
