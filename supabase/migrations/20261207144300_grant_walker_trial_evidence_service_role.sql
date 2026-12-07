-- The watering review uses field-confirmed matches to identify each pot's sensor.
grant select (project_id, device_id, study_id, pot_number, evidence)
  on public.walker_study_autopair_trials to service_role;
