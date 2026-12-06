-- Trial evidence is read-only for researchers. Rows carry no executable commands.
alter table public.walker_study_probe_matches add column field_samples jsonb not null default '[]'
 check(jsonb_typeof(field_samples)='array' and jsonb_array_length(field_samples)<=128 and octet_length(field_samples::text)<=64000);
create table public.walker_study_autopair_trials (
 study_id uuid not null references public.walker_portal_experiments(id) on delete restrict,
 pulse_id text not null check(length(pulse_id) between 1 and 160), pot_number integer not null check(pot_number between 1 and 100),
 project_id uuid not null check(project_id='33333333-3333-4333-8333-333333333331'),
 device_id text not null check(device_id='balena:a1c4ace2b367fbee8521f1aff6a6329b'),
 opened_at timestamptz not null, closed_at timestamptz not null check(closed_at>opened_at),
 observed_through timestamptz not null check(observed_through>=closed_at),
 evidence jsonb not null check(jsonb_typeof(evidence)='object' and octet_length(evidence::text)<=4000000),
 primary key(study_id,pulse_id), unique(device_id,pulse_id)
);
alter table public.walker_study_autopair_trials enable row level security;
revoke all on public.walker_study_autopair_trials from public, anon, authenticated;
grant select on public.walker_study_autopair_trials to authenticated;
create policy walker_study_autopair_trials_select on public.walker_study_autopair_trials for select to authenticated using (
 exists (select from public.walker_portal_experiments e where e.id=study_id and e.project_id=walker_study_autopair_trials.project_id and e.device_id=walker_study_autopair_trials.device_id)
 and public.has_walker_observation_access(project_id,device_id,'observe')
);
