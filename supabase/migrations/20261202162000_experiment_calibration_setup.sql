-- Walker's researcher grant covers its recording worksheets only.
create policy "Walker members read installation curves" on public.soil_bench_calibrations for select to authenticated using (
  project_id='33333333-3333-4333-8333-333333333331' and device_id='balena:a1c4ace2b367fbee8521f1aff6a6329b'
  and public.has_walker_observation_access(project_id,device_id,'observe')
);
create policy "Walker members save installation worksheets" on public.soil_bench_calibrations for insert to authenticated with check (
  project_id='33333333-3333-4333-8333-333333333331' and device_id='balena:a1c4ace2b367fbee8521f1aff6a6329b'
  and created_by=(select auth.uid()) and public.has_walker_observation_access(project_id,device_id,'observe')
);
create function public.walker_latest_bench_reading(probe_key text)
returns table(raw_value double precision,device_recorded_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
begin
  if not public.has_walker_observation_access(project,device,'observe') then raise exception 'Walker access required' using errcode='42501'; end if;
  return query select r.raw_value,r.device_recorded_at from public.walker_live_telemetry_readings r
    where r.project_id=project and r.device_id=device and r.sensor_key=probe_key and r.raw_value is not null
    order by r.device_recorded_at desc,r.id desc limit 1;
end $$;
revoke all on function public.walker_latest_bench_reading(text) from public,anon;
grant execute on function public.walker_latest_bench_reading(text) to authenticated;

create or replace function public.save_walker_observation_plan(study_id uuid,expected_version integer,study_name text,design jsonb)
returns public.walker_portal_experiments language plpgsql security definer set search_path='' as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  caller uuid := auth.uid();
  study public.walker_portal_experiments;
  selected integer[];
  item jsonb;
  created boolean := false;
begin
  if caller is null or not public.has_walker_observation_access(project,device,'observe') then
    raise exception 'Walker study access is required' using errcode='42501';
  end if;
  if study_id is null or expected_version is null or expected_version < -1
    or study_name is null or length(btrim(study_name)) not between 1 and 120
    or jsonb_typeof(design) is distinct from 'object' or octet_length(design::text)>90000
    or (design - array['mode','description','assignments','bench_calibration_name']) <> '{}'::jsonb
    or coalesce(design->>'mode','') not in ('observation','calibration')
    or (design ? 'description' and jsonb_typeof(design->'description') <> 'string')
    or length(coalesce(design->>'description',''))>300
    or jsonb_typeof(design->'assignments') is distinct from 'array' then raise exception 'Invalid study design' using errcode='22023'; end if;
  if design ? 'bench_calibration_name' and (
    design->>'mode' <> 'calibration' or jsonb_typeof(design->'bench_calibration_name') is distinct from 'string'
    or not exists (select from public.soil_bench_calibrations c where c.project_id=project and c.device_id=device
      and c.name=design->>'bench_calibration_name')
  ) then raise exception 'Choose a saved Walker soil curve'; end if;
  if jsonb_array_length(design->'assignments') not between 1 and 100 then raise exception 'Choose 1–100 sensors'; end if;
  for item in select value from jsonb_array_elements(design->'assignments') loop
    if jsonb_typeof(item) is distinct from 'object' or
      (item - array['sensor_id','crop','treatment','block','substrate','notes','target_vwc_percent']) <> '{}'::jsonb
      or jsonb_typeof(item->'sensor_id') is distinct from 'number' or (item->>'sensor_id') !~ '^[0-9]{1,9}$'
      or (item->'target_vwc_percent' is not null and item->'target_vwc_percent'<>'null'::jsonb and
        (jsonb_typeof(item->'target_vwc_percent')<>'number' or (item->>'target_vwc_percent')::numeric not between 0 and 80))
      or exists(select from jsonb_each(item - array['sensor_id','target_vwc_percent']) v
           where jsonb_typeof(v.value) not in ('string','null') or length(item->>v.key)>case when v.key='notes' then 300 else 80 end)
      then raise exception 'Invalid sensor assignment' using errcode='22023'; end if;
  end loop;
  select array_agg(distinct (a->>'sensor_id')::int order by (a->>'sensor_id')::int)
  into selected from jsonb_array_elements(design->'assignments') a;
  if cardinality(selected) <> jsonb_array_length(design->'assignments')
    or exists(select from unnest(selected) s where not exists(select from public.walker_observation_sensor_metadata m
      where m.project_id=project and m.device_id=device and m.source_sensor_id=s)) then raise exception 'Choose distinct Walker sensors'; end if;
  perform pg_advisory_xact_lock(hashtextextended(study_id::text,0));
  select * into study from public.walker_portal_experiments e where e.id=study_id and e.project_id=project and e.device_id=device for update;
  if not found then
    if expected_version<>-1 then raise exception 'The study is unavailable'; end if;
    study:=public.create_walker_portal_experiment(btrim(study_name),selected,study_id);
    created:=true;
  elsif study.created_by<>caller and not public.has_system_admin_installation_access(project,device,'observe') then
    raise exception 'Only the study owner or a Walker administrator can edit it' using errcode='42501';
  end if;
  if not created then
    if expected_version=-1 and study.created_by=caller and exists(select from public.walker_experiment_revisions r
      where r.study_id=study.id and r.version=1 and r.name=btrim(study_name) and r.plan=design) then return study; end if;
    if study.plan_version<>expected_version then raise exception 'The study changed. Reopen it before saving.' using errcode='40001'; end if;
    if study.plan_version=0 then
      insert into public.walker_experiment_revisions values(study.id,0,study.name,study.sensor_ids,study.plan,study.created_at,study.created_by);
    end if;
  end if;
  update public.walker_portal_experiments e set name=btrim(study_name),sensor_ids=selected,plan=design,plan_version=e.plan_version+1
  where e.id=study.id returning * into study;
  insert into public.walker_experiment_revisions(study_id,version,name,sensor_ids,plan,actor_id)
    values(study.id,study.plan_version,study.name,study.sensor_ids,study.plan,caller);
  return study;
end $$;

create or replace function public.assert_portal_command_access(project uuid, actor uuid, action text)
returns void language plpgsql security definer set search_path=public as $$
declare actor_portal_role text;
begin
 if not coalesce((select enabled from public.control_command_intake_settings where singleton),false) then
  raise exception 'Controller command intake is paused' using errcode='42501'; end if;
 select role into actor_portal_role from public.portal_access where project_id=project and user_id=actor and access_scope='project';
 if actor_portal_role is null or actor_portal_role not in ('admin','researcher') then
  raise exception 'Current project control access is required' using errcode='42501'; end if;
 if action in ('update_pairing','bulk_update_pairings','create_pairing','create_group','remove_group','remap_pairing_valves','restore_pairing_settings','manual_water','update_system_state','export_data') then return; end if;
 if action='apply_calibration' and auth.role()='service_role' and current_setting('exacth2o.discovery_actor',true)=actor::text then return; end if;
 if action in ('apply_calibration','create_calibration') and auth.role()='service_role'
    and current_setting('exacth2o.bench_actor',true)=actor::text then return; end if;
 if actor_portal_role='admin' and action in ('delete_pairing','create_calibration','delete_calibration','apply_calibration','update_board_config') then return; end if;
 raise exception 'This controller command is not permitted for the current role' using errcode='42501';
end $$;

-- Only the reviewed curve workflow can set bench_actor. Keep the general command endpoint unchanged.
create function public.enqueue_experiment_curve_batch(
  command_project_id uuid, command_device_id text, command_requested_by uuid, command_batch_id uuid,
  command_expires_at timestamptz, expected_config_hash text, expected_controller_state text, batch_commands jsonb
) returns setof public.project_control_commands language plpgsql security definer set search_path='' set extra_float_digits=3 as $$
declare
  config public.device_config_state;
  n integer := jsonb_array_length(batch_commands);
  assignment jsonb := batch_commands->(n-2);
  curve text := assignment#>>'{payload,calibration_name}';
  targets jsonb := assignment#>'{payload,pairing_names}';
  target text;
  pair jsonb;
  sensor text;
  valve text;
  holder text;
  fitted float8[];
  reviewed float8[];
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Service role required'; end if;
  if not exists(select from public.machine_installations m where m.project_id=command_project_id
      and m.device_id=command_device_id and m.calibration_enabled) then raise exception 'Controller calibration is unavailable'; end if;
  if n not in (3,4) or assignment->>'command_type' is distinct from 'apply_calibration'
    or nullif(curve,'') is null or jsonb_typeof(targets) is distinct from 'array'
    or jsonb_array_length(targets) not between 1 and 100 then raise exception 'Invalid calibration assignment'; end if;
  select * into strict config from public.device_config_state c where c.project_id=command_project_id and c.device_id=command_device_id;
  if n=4 then
    select coefficients into strict fitted from public.soil_bench_calibrations c where c.project_id=command_project_id
      and c.device_id=command_device_id and c.name=curve;
    reviewed := string_to_array(batch_commands#>>'{1,payload,function_text}',',')::float8[];
    if batch_commands#>>'{1,command_type}' is distinct from 'create_calibration' or batch_commands#>>'{1,payload,name}' is distinct from curve
      or batch_commands#>>'{1,payload,mode}' is distinct from 'manual'
      or batch_commands#>'{1,payload}' ? 'points'
      or cardinality(reviewed) is distinct from cardinality(fitted)
      or exists(select from generate_subscripts(fitted,1) i where not (
        reviewed[i] > '-Infinity'::float8 and reviewed[i] < 'Infinity'::float8 and
        abs(reviewed[i]-fitted[i]) <= 1e-12 * greatest(1,abs(fitted[i]))))
      or exists(select from jsonb_array_elements(config.calibrations) x where lower(x->>'name')=lower(curve))
      then raise exception 'Review the saved soil curve before installing it'; end if;
    -- The worksheet is immutable. Install its original coefficients even if JSON rounded the displayed values.
    batch_commands := jsonb_set(batch_commands,'{1,payload,function_text}',to_jsonb(array_to_string(fitted,',')));
  elsif not exists(select from jsonb_array_elements(config.calibrations) x where x->>'name'=curve) then
    raise exception 'This controller does not have the selected curve';
  end if;
  for target in select jsonb_array_elements_text(targets) loop
    select x into strict pair from jsonb_array_elements(config.pairings) x where x->>'name'=target;
    sensor := coalesce(pair->>'sensor_key',(pair#>>'{Sensor,boardSerialId}')||':'||(pair#>>'{Sensor,address}'));
    valve := coalesce(pair->>'valve_key',(pair#>>'{Valve,relayAddress}')||':'||(pair#>>'{Valve,address}'));
    if nullif(sensor,'') is null or nullif(valve,'') is null then raise exception 'The pot assignment is incomplete'; end if;
    holder := public.experiment_pot_holder(command_project_id,'00000000-0000-0000-0000-000000000000',target,sensor,valve);
    if holder is not null then raise exception 'Pot is in use by %',holder; end if;
  end loop;
  perform set_config('exacth2o.bench_actor',command_requested_by::text,true);
  return query select * from public.enqueue_portal_control_command_batch(command_project_id,command_device_id,command_requested_by,
    command_batch_id,command_expires_at,expected_config_hash,expected_controller_state,batch_commands);
  perform set_config('exacth2o.bench_actor','',true);
end $$;
revoke all on function public.enqueue_experiment_curve_batch(uuid,text,uuid,uuid,timestamptz,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.enqueue_experiment_curve_batch(uuid,text,uuid,uuid,timestamptz,text,text,jsonb) to service_role;

-- A review can release the machine without losing its setup, traces or matches. It can only return to review.
alter table public.rhee_discovery_runs drop constraint rhee_discovery_runs_status_check;
alter table public.rhee_discovery_runs add constraint rhee_discovery_runs_status_check
  check(status in ('running','review','applying','ready','closed','failed','parked'));

create function public.parked_autopair_reviews(project uuid,device text)
returns table(id uuid,name text) language sql stable security definer set search_path='' as $$
  select r.id,r.setup->>'name' from public.rhee_discovery_runs r
  join public.portal_access a on a.project_id=r.project_id and a.user_id=(select auth.uid()) and a.access_scope='project'
  where r.project_id=project and r.device_id=device and r.status='parked' and a.role in ('admin','researcher')
    and (r.owner_id=a.user_id or a.role='admin') order by r.updated_at desc;
$$;
create function public.set_autopair_review_aside(project uuid,device text,run_id uuid,put_aside boolean)
returns void language plpgsql security definer set search_path='' as $$
declare
  r public.rhee_discovery_runs;
  member text;
begin
  select a.role into member from public.portal_access a where a.project_id=project and a.user_id=(select auth.uid())
    and a.access_scope='project';
  if coalesce(member,'') not in ('researcher','admin') or put_aside is null then raise exception 'Project operator access required' using errcode='42501'; end if;
  select * into strict r from public.rhee_discovery_runs x where x.id=run_id and x.project_id=project and x.device_id=device for update;
  if put_aside then
    if r.status<>'review' or r.progress->>'phase' is distinct from 'review' or r.lease_until>now()
      or exists(select from public.project_control_commands c where c.project_id=project and c.device_id=device
        and c.status in ('queued','accepted','running') and (c.status='running' or c.expires_at>now()))
      then raise exception 'Wait for the current controller operation to finish'; end if;
  else
    if r.owner_id<>auth.uid() and member<>'admin' then raise exception 'Only the owner or administrator may reopen this review' using errcode='42501'; end if;
    if r.status<>'parked' or exists(select from public.rhee_discovery_runs x where x.project_id=project and x.device_id=device
      and x.status in ('running','review','applying','ready')) then raise exception 'Finish or set aside the open setup first'; end if;
  end if;
  update public.rhee_discovery_runs set status=case when put_aside then 'parked' else 'review' end,
    dispatch_token=null,lease_until=null,revision=revision+1,updated_at=now() where id=r.id;
end $$;
revoke all on function public.parked_autopair_reviews(uuid,text),public.set_autopair_review_aside(uuid,text,uuid,boolean) from public,anon;
grant execute on function public.parked_autopair_reviews(uuid,text),public.set_autopair_review_aside(uuid,text,uuid,boolean) to authenticated;
