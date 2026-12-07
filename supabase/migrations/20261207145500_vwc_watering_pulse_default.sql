-- Correct the never-started Hardaway plan that copied durations from AutoPair trials.
-- Preserve its previous revision and keep the controller and all watering off.
do $$
declare
  study public.experiments;
  previous public.experiment_revisions;
  new_revision uuid;
  new_assignments jsonb;
begin
  select * into study from public.experiments
    where id='e9728067-5ead-44fb-b334-ae88413edf71'
      and project_id='33333333-3333-4333-8333-333333333331'
    for update;
  if not found then return; end if;
  select * into strict previous from public.experiment_revisions where id=study.current_revision_id;
  if study.watering_state <> 'off' or study.status <> 'published_sensing' or previous.version <> 1
      or jsonb_array_length(previous.spec->'assignments') is distinct from 6
      or exists(select from jsonb_array_elements(previous.spec->'assignments') a
        where a->'watering_enabled' is distinct from 'false'::jsonb) then
    raise exception 'Review Hardaway watering state and plan before changing pulse defaults';
  end if;
  select jsonb_agg(a || '{"valve_open_seconds":5}'::jsonb order by position) into new_assignments
    from jsonb_array_elements(previous.spec->'assignments') with ordinality as entries(a,position);
  insert into public.experiment_revisions
    (experiment_id,project_id,version,source,spec,inventory_updated_at,inventory_hash,created_by)
  values (study.id,study.project_id,previous.version+1,'manual',
    jsonb_set(previous.spec,'{assignments}',new_assignments),
    previous.inventory_updated_at,previous.inventory_hash,previous.created_by)
  returning id into new_revision;
  insert into public.experiment_assignments
    (revision_id,experiment_id,project_id,pairing_name,zone,pot_number,crop,treatment,block,substrate,
     target_vwc_percent,measurement_interval_minutes,notes,sensor_key_snapshot,valve_key_snapshot,calibration_name_snapshot,
     source_target_vwc_percent,source_valve_open_time_ms,source_measurement_interval_ms,pot_id)
  select new_revision,experiment_id,project_id,pairing_name,zone,pot_number,crop,treatment,block,substrate,
     target_vwc_percent,measurement_interval_minutes,notes,sensor_key_snapshot,valve_key_snapshot,calibration_name_snapshot,
     source_target_vwc_percent,source_valve_open_time_ms,source_measurement_interval_ms,pot_id
  from public.experiment_assignments where revision_id=previous.id;
  if (select count(*) from public.experiment_assignments where revision_id=new_revision) <> 6 then
    raise exception 'All six Hardaway assignments must be preserved';
  end if;
  update public.experiments set current_revision_id=new_revision, updated_at=now() where id=study.id;
end $$;

-- Add the default to the existing admin rule catalog without changing other reviewed rules.
do $$
declare
  catalog text := pg_get_functiondef('public.walker_water_rule_catalog()'::regprocedure);
  revised text;
begin
  revised := replace(catalog,
    $old$"text": "Valve conflicts retry after 30 seconds by default. An explicit zero or disabled target takes the pot out of automatic watering."}$old$,
    $new$"text": "Valve conflicts retry after 30 seconds by default. An explicit zero or disabled target takes the pot out of automatic watering."}, {"id": "automatic-watering.7", "text": "Automatic VWC watering defaults to 5 seconds per pulse."}$new$);
  if revised=catalog then raise exception 'Unexpected Walker watering rule catalog'; end if;
  execute revised;
end $$;
