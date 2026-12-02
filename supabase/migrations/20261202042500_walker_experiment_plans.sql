-- Keep Walker's observation identity and capture boundary while storing its experiment design.
begin;
alter table public.walker_portal_experiments
  add column plan jsonb,
  add column plan_version integer not null default 0;

create table public.walker_experiment_revisions (
  study_id uuid not null references public.walker_portal_experiments(id) on delete cascade,
  version integer not null,
  name text not null,
  sensor_ids integer[] not null,
  plan jsonb,
  recorded_at timestamptz not null default now(),
  actor_id uuid not null references auth.users(id),
  primary key(study_id,version)
);
alter table public.walker_experiment_revisions enable row level security;
revoke all on public.walker_experiment_revisions from public,anon,authenticated;
grant select on public.walker_experiment_revisions to authenticated;
grant all on public.walker_experiment_revisions to service_role;
create policy walker_read_experiment_revisions on public.walker_experiment_revisions for select to authenticated
  using (exists(select 1 from public.walker_portal_experiments e where e.id=study_id));

create function public.save_walker_observation_plan(study_id uuid,expected_version integer,study_name text,design jsonb)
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
    or (design - array['mode','description','assignments']) <> '{}'::jsonb
    or coalesce(design->>'mode','') not in ('observation','calibration')
    or (design ? 'description' and jsonb_typeof(design->'description') <> 'string')
    or length(coalesce(design->>'description',''))>300
    or jsonb_typeof(design->'assignments') is distinct from 'array' then raise exception 'Invalid study design' using errcode='22023'; end if;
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
revoke all on function public.save_walker_observation_plan(uuid,integer,text,jsonb) from public,anon;
grant execute on function public.save_walker_observation_plan(uuid,integer,text,jsonb) to authenticated;
-- Installation-scoped setup capability; never return controller credentials or other installations.
create function public.walker_study_setup_access()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  machine public.machine_installations;
  reason text;
begin
  if not public.has_walker_observation_access(project,device,'observe') then
    raise exception 'Walker study access is required' using errcode='42501';
  end if;
  select * into machine from public.machine_installations m where m.project_id=project and m.device_id=device;
  if not coalesce(machine.calibration_enabled,false) then
    reason:=coalesce(machine.disabled_reason,'AutoPair has not been commissioned for Walker Pi.');
  elsif machine.reader_secret is null or machine.single_probe_pattern is null or machine.hold_secret is null
    or not exists(select from public.device_control_tokens t where t.project_id=project and t.device_id=device and t.enabled and t.revoked_at is null)
    or not exists(select from public.device_config_state c where c.project_id=project and c.device_id=device)
    or not exists(select from public.manual_valve_routes r where r.project_id=project and r.device_id=device and r.status='confirmed') then
    reason:='AutoPair requires a connected controller, a probe reader and confirmed valve routes.';
  elsif not exists(select from public.portal_access p where p.project_id=project and p.user_id=auth.uid() and p.access_scope='project' and p.role in ('admin','researcher')) then
    reason:='AutoPair requires controller access to this installation.';
  end if;
  return jsonb_build_object('can_edit_any',public.has_system_admin_installation_access(project,device,'observe'),
      'autopair_ready',reason is null,'reason',reason);
end $$;
revoke all on function public.walker_study_setup_access() from public,anon;
grant execute on function public.walker_study_setup_access() to authenticated;
commit;
