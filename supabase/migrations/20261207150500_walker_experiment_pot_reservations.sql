-- Use saved physical assignments for Walker's recording and controller workflows.
create function public.walker_recording_study_pots(study public.walker_portal_experiments)
returns table(pot_number integer, sensor_key text)
language sql stable set search_path='' as $$
  select coalesce(m.pot_number, (planned.item->>'pot_number')::integer, s.position_number), s.sensor_key
  from unnest(study.sensor_ids) as ids(sensor_id)
  left join public.walker_observation_sensor_metadata s on s.project_id=study.project_id
    and s.device_id=study.device_id and s.source_sensor_id=ids.sensor_id
  left join public.walker_study_probe_matches m on m.study_id=study.id and m.source_sensor_id=ids.sensor_id
  left join lateral (
    select item from jsonb_array_elements(coalesce(study.plan->'assignments','[]'::jsonb)) item
    where item->>'sensor_id'=ids.sensor_id::text limit 1
  ) planned on true
  union
  select unnest(study.pending_pot_numbers), null::text;
$$;
revoke all on function public.walker_recording_study_pots(public.walker_portal_experiments) from public, anon, authenticated;

create or replace function public.autopair_recording_holds(p_project uuid,p_device text)
returns table(pot_number integer, sensor_key text)
language sql stable security definer set search_path='' as $$
  select distinct p.pot_number,p.sensor_key
  from public.walker_portal_experiments w cross join lateral public.walker_recording_study_pots(w) p
  where w.project_id=p_project and w.device_id=p_device and w.status='active';
$$;

create view public.walker_active_pot_reservations as
  select w.id as study_id,w.name as study_name,p.pot_number,p.sensor_key,true as recording
  from public.walker_portal_experiments w cross join lateral public.walker_recording_study_pots(w) p
  where w.status='active'
  union all
  select e.id,case when 'researcher'=any(e.visible_to_roles) then e.name else 'another active experiment' end,
    a.pot_number,a.sensor_key_snapshot,false
  from public.experiments e join public.experiment_assignments a on a.revision_id=e.current_revision_id and a.experiment_id=e.id
  where e.project_id='33333333-3333-4333-8333-333333333331' and public.experiment_holds_pots(e.status);
revoke all on public.walker_active_pot_reservations from public, anon, authenticated;

create function public.walker_experiment_pot_reservations()
returns table(study_id uuid, study_name text, pot_number integer, sensor_key text)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.has_walker_observation_access(
    '33333333-3333-4333-8333-333333333331','balena:a1c4ace2b367fbee8521f1aff6a6329b','observe') then
    raise insufficient_privilege using message='Walker study access is required';
  end if;
  return query
    select distinct r.study_id,r.study_name,r.pot_number,r.sensor_key from public.walker_active_pot_reservations r;
end $$;
revoke all on function public.walker_experiment_pot_reservations() from public, anon;
grant execute on function public.walker_experiment_pot_reservations() to authenticated;

-- The existing standard assignment guard and the recording writer share the project lock.
-- Validate the final recording plan, including the two writes made by the save RPC.
create function public.refuse_walker_recording_pot_conflicts()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  conflict record;
begin
  perform pg_advisory_xact_lock(hashtextextended('experiment-pots:' || new.project_id::text,0));
  select p.pot_number,r.study_name into conflict
  from public.walker_portal_experiments w cross join lateral public.walker_recording_study_pots(w) p
  join public.walker_active_pot_reservations r
    on r.study_id<>new.id and (r.pot_number=p.pot_number or r.sensor_key=p.sensor_key)
  where w.id=new.id and w.status='active'
  order by p.pot_number nulls last limit 1;
  if found then
    raise exception 'Pot % is in use by %.',conflict.pot_number,conflict.study_name using errcode='23P01';
  end if;
  return null;
end $$;
revoke all on function public.refuse_walker_recording_pot_conflicts() from public, anon, authenticated;
create constraint trigger walker_recording_pot_conflicts
after insert or update of status,sensor_ids,pending_pot_numbers,plan on public.walker_portal_experiments
deferrable initially deferred for each row execute function public.refuse_walker_recording_pot_conflicts();

create function public.refuse_walker_controller_pot_conflicts()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  holder text;
begin
  if not exists (select from public.experiments e where e.id=new.experiment_id and public.experiment_holds_pots(e.status)) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('experiment-pots:' || new.project_id::text,0));
  select r.study_name into holder from public.walker_active_pot_reservations r
  where r.study_id<>new.experiment_id and (r.pot_number=new.pot_number or r.sensor_key=new.sensor_key_snapshot)
  order by r.recording desc limit 1;
  if found then
    raise exception 'Pot % is in use by %.',new.pot_number,holder using errcode='23P01';
  end if;
  return new;
end $$;
revoke all on function public.refuse_walker_controller_pot_conflicts() from public, anon, authenticated;
create trigger walker_controller_pot_conflicts before insert on public.experiment_assignments for each row
when (new.project_id='33333333-3333-4333-8333-333333333331') execute function public.refuse_walker_controller_pot_conflicts();
