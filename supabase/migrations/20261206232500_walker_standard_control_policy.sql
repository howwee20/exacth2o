-- Use the standard machine policy on this commissioned Walker. No experiment,
-- route, membership, command, or watering schedule is created by this migration.
do $$
declare project constant uuid:='33333333-3333-4333-8333-333333333331';
device constant text:='balena:a1c4ace2b367fbee8521f1aff6a6329b';
begin
  if exists(select 1 from pg_trigger where tgname='block_walker_control_path' and not tgisinternal) then
    raise notice 'Walker controller is not commissioned; leaving its control settings unchanged';
    return;
  end if;
  update public.project_platform_config set control_policy=control_policy||jsonb_build_object(
    'mode','remote_existing_interface','controller_write_path','standard_portal','portal_control_available',true),updated_at=now()
  where project_id=project and control_policy->>'mode' in ('commissioning','observation_only');
  update public.machine_installations set calibration_enabled=true, disabled_reason=null,updated_at=now()
  where project_id=project and device_id=device and not calibration_enabled;
end $$;
-- Keep the existing research-access function and its grants. The legacy status
-- response previously reported constants, even after commissioning.
do $$
declare src text:=pg_get_functiondef('public.walker_live_observation_status(uuid,text)'::regprocedure);
begin
 if position('''observation_only'', true,' in src)=0 or position('''portal_control_available'', false,' in src)=0 then
   raise exception 'Review the current Walker status function before changing its flags';
 end if;
 src:=replace(src,'''observation_only'', true,',$flags$'observation_only', not coalesce((select (cfg.control_policy->>'portal_control_available')::boolean from public.project_platform_config cfg where cfg.project_id=requested_project_id),false),$flags$);
 src:=replace(src,'''portal_control_available'', false,',$flags$'portal_control_available', coalesce((public.walker_study_setup_access()->>'autopair_ready')::boolean,false) and exists(select 1 from public.device_control_executor_status ex where ex.project_id=requested_project_id and ex.device_id=requested_device_id and ex.manual_water_enabled and not ex.dry_run and ex.local_api_reachable and ex.observed_at>now()-interval '3 minutes'),$flags$);
 execute src;
end $$;
