-- Apply at the approved Walker controller cutover before registering its token.
do $$
declare
  guarded text;
begin
  foreach guarded in array array['device_control_tokens','device_secrets','project_control_commands',
                                 'experiment_control_plans','assistant_schedules'] loop
    if to_regclass('public.' || guarded) is not null then
      execute format('drop trigger if exists block_walker_control_path on public.%I', guarded);
    end if;
  end loop;
end $$;
drop function if exists public.walker_observation_block_control_path();
drop trigger if exists block_walker_project_membership on public.project_members;
drop trigger if exists block_walker_portal_access on public.portal_access;
drop function if exists public.walker_observation_block_membership();

update public.machine_installations set
  disabled_reason = 'Confirm the valves first.',
  pulse_seconds = 10, single_pulse_seconds = 10,
  reader_base_url = 'https://a1c4ace2b367fbee8521f1aff6a6329b.balena-devices.com/owner-health',
  reader_secret = 'EXACTH2O_WALKER_READER', hold_secret = 'EXACTH2O_WALKER_HOLD_SECRET',
  updated_at = now()
where project_id = '33333333-3333-4333-8333-333333333331'::uuid
  and device_id = 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
