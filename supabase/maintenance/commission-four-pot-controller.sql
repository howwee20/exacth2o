-- Run at the four-pot controller cutover, after its wiring and valve test.
update public.machine_installations set
  pulse_seconds = 10, single_pulse_seconds = 10, reader_secret = 'EXACTH2O_TESTBED_READER',
  reports_address = true, output_limit = 4, default_curve = coalesce(default_curve, 'matts greenhouse pots'),
  updated_at = now()
where project_id = 'ef09cfa5-2efe-49bb-b628-3272300092f7'::uuid
  and device_id = 'a3aff410ae08406cbf6a3545df4c7472';

-- The wiring the testbed was set up with on November 14: output n waters pot n.
insert into public.manual_valve_routes (project_id, device_id, pot_number, status, relay_address, channel, source, evidence)
select m.project_id, m.device_id, pot, 'confirmed', 32, pot, 'testbed_commissioning_2026-11-14',
       'Four-pot testbed wiring: output ' || pot || ' waters pot ' || pot || '.'
from public.machine_installations m, generate_series(1, 4) pot
where m.project_id = 'ef09cfa5-2efe-49bb-b628-3272300092f7'::uuid
  and m.device_id = 'a3aff410ae08406cbf6a3545df4c7472'
on conflict do nothing;
