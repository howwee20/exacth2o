-- A Walker observation plan can reserve a physical pot before its probe is identified.
alter table public.walker_portal_experiments
  drop constraint walker_portal_experiments_sensor_ids_check,
  add constraint walker_experiment_pot_count_check check
    (cardinality(sensor_ids) + cardinality(pending_pot_numbers) between 1 and 100);

create or replace function public.save_walker_observation_plan(study_id uuid,expected_version integer,study_name text,design jsonb)
returns public.walker_portal_experiments language plpgsql security definer set search_path='' as $$
declare
  project constant uuid := '33333333-3333-4333-8333-333333333331';
  device constant text := 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
  caller uuid := auth.uid();
  study public.walker_portal_experiments;
  selected integer[];
  pending integer[];
  position_count integer;
  distinct_positions integer;
  item jsonb;
  created boolean := false;
begin
  if caller is null or not public.has_walker_observation_access(project,device,'observe') then
    raise exception 'Walker study access is required' using errcode='42501';
  end if;
  if study_id is null or expected_version is null or expected_version < -1
    or study_name is null or length(btrim(study_name)) not between 1 and 120
    or jsonb_typeof(design) is distinct from 'object' or octet_length(design::text)>90000
    or (design - array['mode','description','assignments','pending_assignments','bench_calibration_name']) <> '{}'::jsonb
    or coalesce(design->>'mode','') not in ('observation','calibration')
    or (design ? 'description' and jsonb_typeof(design->'description') <> 'string')
    or length(coalesce(design->>'description',''))>300
    or jsonb_typeof(design->'assignments') is distinct from 'array'
    or (design ? 'pending_assignments' and jsonb_typeof(design->'pending_assignments') is distinct from 'array') then raise exception 'Invalid study design' using errcode='22023'; end if;
  if design ? 'bench_calibration_name' and (
    design->>'mode' <> 'calibration' or jsonb_typeof(design->'bench_calibration_name') is distinct from 'string'
    or not exists (select from public.soil_bench_calibrations c where c.project_id=project and c.device_id=device
      and c.name=design->>'bench_calibration_name')
  ) then raise exception 'Choose a saved Walker soil curve'; end if;
  if jsonb_array_length(design->'assignments') + jsonb_array_length(coalesce(design->'pending_assignments','[]')) not between 1 and 100 then
    raise exception 'Choose 1–100 Walker pots';
  end if;
  for item in select value from jsonb_array_elements(
    (design->'assignments') || coalesce(design->'pending_assignments','[]')
  ) loop
    if jsonb_typeof(item) is distinct from 'object' or
      (item - array['sensor_id','pot_number','crop','treatment','block','substrate','notes','target_vwc_percent']) <> '{}'::jsonb
      or (item ? 'sensor_id' and (jsonb_typeof(item->'sensor_id') is distinct from 'number' or (item->>'sensor_id') !~ '^[0-9]{1,9}$'))
      or ((item ? 'pot_number' or not (item ? 'sensor_id')) and
        (jsonb_typeof(item->'pot_number') is distinct from 'number' or (item->>'pot_number') !~ '^([1-9][0-9]?|100)$'))
      or (item->'target_vwc_percent' is not null and item->'target_vwc_percent'<>'null'::jsonb and
        (jsonb_typeof(item->'target_vwc_percent')<>'number' or (item->>'target_vwc_percent')::numeric not between 0 and 80))
      or exists(select from jsonb_each(item - array['sensor_id','pot_number','target_vwc_percent']) v
           where jsonb_typeof(v.value) not in ('string','null') or length(item->>v.key)>case when v.key='notes' then 300 else 80 end)
      then raise exception 'Invalid Walker pot assignment' using errcode='22023'; end if;
  end loop;
  select coalesce(array_agg(distinct (a->>'sensor_id')::int order by (a->>'sensor_id')::int),'{}')
  into selected from jsonb_array_elements(design->'assignments') a where a ? 'sensor_id';
  if cardinality(selected) <> jsonb_array_length(design->'assignments')
    or exists(select from unnest(selected) s where not exists(select from public.walker_observation_sensor_metadata m
      where m.project_id=project and m.device_id=device and m.source_sensor_id=s)) then raise exception 'Choose distinct Walker sensors'; end if;
  select coalesce(array_agg(distinct (a->>'pot_number')::int order by (a->>'pot_number')::int),'{}')
  into pending from jsonb_array_elements(coalesce(design->'pending_assignments','[]')) a where not (a ? 'sensor_id');
  if cardinality(pending) <> jsonb_array_length(coalesce(design->'pending_assignments','[]')) then
    raise exception 'Choose distinct Walker pots awaiting a probe';
  end if;
  select count(a->>'pot_number'), count(distinct a->>'pot_number') into position_count, distinct_positions
  from jsonb_array_elements((design->'assignments') || coalesce(design->'pending_assignments','[]')) a;
  if position_count <> distinct_positions then raise exception 'Choose distinct Walker pot numbers'; end if;

  perform pg_advisory_xact_lock(hashtextextended(study_id::text,0));
  select * into study from public.walker_portal_experiments e where e.id=study_id and e.project_id=project and e.device_id=device for update;
  if not found then
    if expected_version<>-1 then raise exception 'The study is unavailable'; end if;
    insert into public.walker_portal_experiments (id,name,sensor_ids,pending_pot_numbers,created_by)
      values (study_id,btrim(study_name),selected,pending,caller) returning * into study;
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
  -- Inline reference edits and older clients may omit pending pots. Keep their previous design.
  if not (design ? 'pending_assignments') then
    pending:=study.pending_pot_numbers;
    if study.plan ? 'pending_assignments' then
      design:=jsonb_set(design,'{pending_assignments}',study.plan->'pending_assignments');
    end if;
  end if;
  update public.walker_portal_experiments e
  set name=btrim(study_name),sensor_ids=selected,pending_pot_numbers=pending,plan=design,plan_version=e.plan_version+1
  where e.id=study.id returning * into study;
  insert into public.walker_experiment_revisions(study_id,version,name,sensor_ids,plan,actor_id)
    values(study.id,study.plan_version,study.name,study.sensor_ids,study.plan,caller);
  return study;
end $$;
