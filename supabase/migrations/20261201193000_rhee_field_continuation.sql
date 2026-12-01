-- Field-verified controls for the December 1 Calibration Test. Other runs have no continuation plan.
alter table public.rhee_discovery_runs add column field_continuation jsonb;
update public.rhee_discovery_runs
set field_continuation = '{
  "pots":[4,5,6,7,8,9,10,11,12],
  "field":[
    {"pot":1,"key":"D30GQN2D:A","before":2017.27,"after":2034.01},
    {"pot":2,"key":"D30GQN2D:B","before":2029.11,"after":2119.26},
    {"pot":3,"key":"D30GQN2D:C","before":1994.22,"after":2037.33}
  ]}'::jsonb
where id='d57b43e1-20a1-4c26-8841-ceb1fcded3b3'
  and project_id='22222222-2222-4222-8222-222222222222'
  and device_id='3100e37ee3205651fe3dd86dafd4dc0c'
  and setup->>'curve'='matts greenhouse pots';
