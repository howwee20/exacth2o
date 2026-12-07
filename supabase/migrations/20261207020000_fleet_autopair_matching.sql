-- Only native AutoPair. Manual and scheduled watering use separate settings.
-- Avoid changing the interpretation of a live pulse or an open review mid-run.
do $$ begin
  lock table public.rhee_discovery_runs in share row exclusive mode;
  if exists(select 1 from public.rhee_discovery_runs r where status in ('running','review','applying','ready'))
  then raise exception 'Finish the open AutoPair run before changing fleet policy'; end if;
  alter table public.machine_installations alter column pulse_seconds set default 7,
    alter column single_pulse_seconds set default 7;
  update public.machine_installations set pulse_seconds=7, single_pulse_seconds=7, single_probe_pattern=null, updated_at=now()
  where pulse_seconds<>7 or single_pulse_seconds<>7 or single_probe_pattern is not null;
  -- Every installation, including a new one, uses the same native pairing contract.
  alter table public.machine_installations add constraint fleet_autopair_policy
    check(pulse_seconds=7 and single_pulse_seconds=7 and single_probe_pattern is null);
end $$;
