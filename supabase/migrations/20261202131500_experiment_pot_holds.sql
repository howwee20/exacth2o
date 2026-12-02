-- One pot, one running study. The portal and the Edge Functions already check that a pot is free
-- before a study takes it; two browser tabs could still pass that check together and both save.
-- This makes the database refuse the second one, in the same transaction that saves it.
--
-- A running study (published_sensing, activating, active, activation_failed) holds each pot of
-- its current revision through the pairing name, the sensor and the valve saved with it. Completed
-- and archived studies hold nothing, so their history is never in the way.
--
-- Forward-only and repeatable. It changes no existing row: studies, revisions, assignments,
-- pairings and readings stay exactly as they are. It only refuses a new overlapping claim.

create or replace function public.experiment_holds_pots(study_status text)
returns boolean language sql immutable set search_path = '' as $$
  select study_status in ('published_sensing', 'activating', 'active', 'activation_failed');
$$;

-- The running study, other than `except_experiment`, that already holds this pot on this project.
create or replace function public.experiment_pot_holder(
  check_project_id uuid,
  except_experiment uuid,
  check_pairing_name text,
  check_sensor_key text,
  check_valve_key text
) returns text language sql stable security definer set search_path = '' as $$
  -- A study only administrators can see is not named in the refusal.
  select case when 'researcher' = any(e.visible_to_roles) then e.name else 'another active experiment' end
  from public.experiments e
  join public.experiment_assignments a
    on a.experiment_id = e.id and a.revision_id = e.current_revision_id
  where e.project_id = check_project_id
    and e.id <> except_experiment
    and public.experiment_holds_pots(e.status)
    and (lower(a.pairing_name) = lower(check_pairing_name)
      or a.sensor_key_snapshot = check_sensor_key
      or lower(a.valve_key_snapshot) = lower(check_valve_key))
  order by e.created_at
  limit 1;
$$;
revoke all on function public.experiment_pot_holder(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.experiment_pot_holder(uuid, uuid, text, text, text) to service_role;

-- A new assignment of a running study: refused when another running study holds the pot.
create or replace function public.refuse_held_experiment_pot()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  study_status text;
  holder text;
begin
  select e.status into study_status from public.experiments e where e.id = new.experiment_id;
  if not found or not public.experiment_holds_pots(study_status) then
    return new;
  end if;
  -- Claims on one project are taken one at a time, so two tabs cannot both find the pot free.
  perform pg_advisory_xact_lock(hashtextextended('experiment-pots:' || new.project_id::text, 0));
  holder := public.experiment_pot_holder(
    new.project_id, new.experiment_id, new.pairing_name, new.sensor_key_snapshot, new.valve_key_snapshot);
  if holder is not null then
    raise exception 'Pot % is in use by %.', new.pot_number, holder using errcode = '23P01';
  end if;
  return new;
end $$;

drop trigger if exists refuse_held_experiment_pot_trigger on public.experiment_assignments;
create trigger refuse_held_experiment_pot_trigger
before insert on public.experiment_assignments
for each row execute function public.refuse_held_experiment_pot();

-- A study that returns to a running state (a restore, for example) takes its pots again only if
-- no other running study holds them now.
create or replace function public.refuse_reclaiming_held_pots()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  taken record;
begin
  if public.experiment_holds_pots(old.status) or not public.experiment_holds_pots(new.status) then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('experiment-pots:' || new.project_id::text, 0));
  select a.pot_number,
         public.experiment_pot_holder(new.project_id, new.id, a.pairing_name, a.sensor_key_snapshot, a.valve_key_snapshot) as holder
  into taken
  from public.experiment_assignments a
  where a.experiment_id = new.id and a.revision_id = new.current_revision_id
    and public.experiment_pot_holder(new.project_id, new.id, a.pairing_name, a.sensor_key_snapshot, a.valve_key_snapshot) is not null
  order by a.pot_number
  limit 1;
  if found then
    raise exception 'Pot % is in use by %.', taken.pot_number, taken.holder using errcode = '23P01';
  end if;
  return new;
end $$;

drop trigger if exists refuse_reclaiming_held_pots_trigger on public.experiments;
create trigger refuse_reclaiming_held_pots_trigger
before update of status on public.experiments
for each row execute function public.refuse_reclaiming_held_pots();

comment on function public.refuse_held_experiment_pot() is
  'Refuses a pot assignment for a running study when another running study of the project holds the same pairing name, sensor or valve.';
comment on function public.refuse_reclaiming_held_pots() is
  'Refuses returning a study to a running state while another running study holds one of its pots.';
