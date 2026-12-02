-- After 20261202131500_experiment_pot_holds: a pot belongs to one running study. A second study,
-- from a stale browser tab or a simultaneous save, is refused by the database, and the refusal
-- names the study that holds the pot. Nothing is committed: the whole test rolls back.
-- Requires the project fixture 22222222-2222-4222-8222-222222222222 seeded by
-- scripts/verify-database-baseline.sh. Any second project present is used as "another machine".
begin;
create schema pot_holds_test;

create function pot_holds_test.expect_error(statement text, expected text) returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlerrm not ilike '%' || expected || '%' then
      raise exception 'Expected "%", got "%"', expected, sqlerrm;
    end if;
    return;
  end;
  raise exception 'Expected a refusal: %', statement;
end;
$$;

-- A study with its first revision, as publish_sensing_experiment writes one.
create function pot_holds_test.study(project uuid, study_slug text, study_name text, study_status text) returns void language plpgsql as $$
declare experiment uuid := gen_random_uuid(); revision uuid := gen_random_uuid();
begin
  insert into public.experiments (id, project_id, slug, name, mode, status, watering_state, current_revision_id)
    values (experiment, project, study_slug, study_name, 'observation', study_status, 'off', revision);
  insert into public.experiment_revisions (id, experiment_id, project_id, version, source, spec)
    values (revision, experiment, project, 1, 'manual', '{}'::jsonb);
end $$;

create function pot_holds_test.take(study_slug text, pairing text, pot integer, sensor text, valve text) returns void language sql as $$
  insert into public.experiment_assignments (revision_id, experiment_id, project_id, pairing_name, zone, pot_number, sensor_key_snapshot, valve_key_snapshot)
  select e.current_revision_id, e.id, e.project_id, pairing, 1, pot, sensor, valve from public.experiments e where e.slug = study_slug;
$$;

do $$
declare
  rhee constant uuid := '22222222-2222-4222-8222-222222222222';
  other uuid := (select id from public.projects where id <> '22222222-2222-4222-8222-222222222222' order by created_at limit 1);
  revision uuid;
begin
  -- Pan runs on pot 66 under its own pairing name. The QA study takes pot 49 first.
  perform pot_holds_test.study(rhee, 'holds-test-pan', 'Pot holds: Pan', 'active');
  perform pot_holds_test.take('holds-test-pan', 'Holdstest-Zone3-Pot66', 66, 'HOLDSTEST:P', 'holdstest:18');
  perform pot_holds_test.study(rhee, 'holds-test-qa', 'Pot holds: QA', 'published_sensing');
  perform pot_holds_test.take('holds-test-qa', 'Holdstest-Zone2-Pot49', 49, 'HOLDSTEST:x', 'holdstest:1');

  -- A tab that still shows pot 49 as free submits it: refused, naming the study that holds it.
  perform pot_holds_test.study(rhee, 'holds-test-stale', 'Pot holds: stale tab', 'published_sensing');
  perform pot_holds_test.expect_error(
    $q$select pot_holds_test.take('holds-test-stale', 'Holdstest-Zone2-Pot49', 49, 'HOLDSTEST:x', 'holdstest:1')$q$,
    'Pot 49 is in use by Pot holds: QA.');
  -- The same pot under another pairing name: the valve identifies it, however the address is cased.
  perform pot_holds_test.expect_error(
    $q$select pot_holds_test.take('holds-test-stale', 'Holdstest-Old-Zone3-Pot66', 66, 'HOLDSTEST:R', 'HOLDSTEST:18')$q$,
    'Pot 66 is in use by Pot holds: Pan.');
  -- And through its sensor, on a different valve.
  perform pot_holds_test.expect_error(
    $q$select pot_holds_test.take('holds-test-stale', 'Holdstest-Zone1-Pot20', 20, 'HOLDSTEST:P', 'holdstest:20')$q$,
    'in use by Pot holds: Pan.');
  -- Sensor addresses are case-sensitive: lowercase p is another probe, and a free pot is accepted.
  perform pot_holds_test.take('holds-test-stale', 'Holdstest-Zone1-Pot20', 20, 'HOLDSTEST:p', 'holdstest:20');

  -- A study keeps its own pots when it is edited (a new revision of the same study).
  revision := gen_random_uuid();
  insert into public.experiment_revisions (id, experiment_id, project_id, version, source, spec)
    select revision, e.id, e.project_id, 2, 'manual', '{}'::jsonb from public.experiments e where e.slug = 'holds-test-pan';
  insert into public.experiment_assignments (revision_id, experiment_id, project_id, pairing_name, zone, pot_number, sensor_key_snapshot, valve_key_snapshot)
    select revision, e.id, e.project_id, 'Holdstest-Zone3-Pot66', 3, 66, 'HOLDSTEST:P', 'holdstest:18' from public.experiments e where e.slug = 'holds-test-pan';
  update public.experiments set current_revision_id = revision where slug = 'holds-test-pan';

  -- Another machine's study never locks this machine's pots: the same pot on another project is free.
  if other is not null then
    perform pot_holds_test.study(other, 'holds-test-bench', 'Pot holds: other machine', 'active');
    perform pot_holds_test.take('holds-test-bench', 'Holdstest-Zone2-Pot49', 49, 'HOLDSTEST:x', 'holdstest:1');
  end if;

  -- A study only administrators can see holds its pot too, without being named in the refusal.
  perform pot_holds_test.study(rhee, 'holds-test-private', 'Pot holds: administrator trial', 'active');
  update public.experiments set visible_to_roles = array['admin']::text[] where slug = 'holds-test-private';
  perform pot_holds_test.take('holds-test-private', 'Holdstest-Zone1-Pot21', 21, 'HOLDSTEST:U', 'holdstest:21');
  perform pot_holds_test.expect_error(
    $q$select pot_holds_test.take('holds-test-stale', 'Holdstest-Zone1-Pot21', 21, 'HOLDSTEST:U', 'holdstest:21')$q$,
    'Pot 21 is in use by another active experiment.');

  -- A finished study's record can be written without taking anything.
  perform pot_holds_test.study(rhee, 'holds-test-history', 'Pot holds: imported history', 'completed');
  perform pot_holds_test.take('holds-test-history', 'Holdstest-Zone2-Pot49', 49, 'HOLDSTEST:x', 'holdstest:1');

  -- Completing the QA study releases pot 49. Another study takes it.
  update public.experiments set status = 'completed', ended_at = now() where slug = 'holds-test-qa';
  perform pot_holds_test.take('holds-test-stale', 'Holdstest-Zone2-Pot49', 49, 'HOLDSTEST:x', 'holdstest:1');
  -- Returning the QA study to a running state cannot take the pot back.
  perform pot_holds_test.expect_error(
    $q$update public.experiments set status = 'published_sensing', ended_at = null where slug = 'holds-test-qa'$q$,
    'Pot 49 is in use by Pot holds: stale tab.');
  if (select status from public.experiments where slug = 'holds-test-qa') <> 'completed' then
    raise exception 'The refused restore changed the study';
  end if;
  -- Archiving, and restoring to completed, never involve pots.
  update public.experiments set status = 'archived' where slug = 'holds-test-qa';
  update public.experiments set status = 'completed' where slug = 'holds-test-qa';
  -- A study whose pots are still free can return to running.
  update public.experiments set status = 'completed' where slug = 'holds-test-pan';
  update public.experiments set status = 'active' where slug = 'holds-test-pan';
end $$;

select 'experiment_pot_holds: ok' as result;
rollback;
