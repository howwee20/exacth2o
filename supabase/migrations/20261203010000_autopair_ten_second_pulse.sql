-- AutoPair opens each valve for 10 seconds. Forward-only.
-- The database still caps a pulse at 10 seconds and opens one outlet per confirmed step.
-- The 4 Pot Testbed keeps its own 3 second pulse: its controller refuses more than 5 seconds.
alter table public.machine_installations alter column pulse_seconds set default 10;
update public.machine_installations set pulse_seconds = 10, updated_at = now()
where project_id = '22222222-2222-4222-8222-222222222222'::uuid
  and device_id = '3100e37ee3205651fe3dd86dafd4dc0c';
