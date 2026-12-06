-- Physical positions can be part of a study before their probe has been identified.
-- Existing study-level read policies apply. A pending pot has no sensor ID or readings.
alter table public.walker_portal_experiments
  add column if not exists pending_pot_numbers integer[] not null default '{}',
  add column if not exists continues_study_id uuid references public.walker_portal_experiments(id);
