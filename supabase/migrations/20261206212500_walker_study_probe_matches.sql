-- Accepted field matches live on the study. Keep the native controller route and earlier data intact.
create table public.walker_study_probe_matches (
  study_id uuid not null references public.walker_portal_experiments(id) on delete restrict,
  pot_number integer not null check (pot_number between 1 and 100),
  project_id uuid not null check (project_id='33333333-3333-4333-8333-333333333331'),
  device_id text not null check (device_id='balena:a1c4ace2b367fbee8521f1aff6a6329b'),
  source_sensor_id integer not null,
  pulse_id text not null check(length(pulse_id) between 1 and 160),
  opened_at timestamptz not null, closed_at timestamptz not null check(closed_at>opened_at),
  first_observed_at timestamptz not null check(first_observed_at>=opened_at),
  accepted_at timestamptz not null default now(), accepted_by uuid not null references auth.users(id),
  primary key(study_id,pot_number), unique(study_id,source_sensor_id), unique(device_id,pulse_id),
  foreign key (project_id, device_id, source_sensor_id) references public.walker_observation_sensor_metadata(project_id,device_id,source_sensor_id)
);
alter table public.walker_study_probe_matches enable row level security;
revoke all on public.walker_study_probe_matches from public, anon, authenticated;
grant select on public.walker_study_probe_matches to authenticated;
create policy walker_study_probe_matches_select on public.walker_study_probe_matches for select to authenticated using (
 exists (select from public.walker_portal_experiments e where e.id=study_id and e.project_id=walker_study_probe_matches.project_id and e.device_id=walker_study_probe_matches.device_id)
 and public.has_walker_observation_access(project_id,device_id,'observe')
);
