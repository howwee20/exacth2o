-- Every machine copies one reference machine, Rhee. This marks Rhee as that reference and gives
-- system administrators one read showing each machine's version and what does not match.
-- Compared: pulse lengths, default curve and the controller version last reported. Not compared:
-- calibration switch, protected pots, routes, output limit and reader settings, which are per machine.
-- Forward-only. Reads only; nothing else changes.

alter table public.machine_installations
  add column if not exists reference boolean not null default false;
comment on column public.machine_installations.reference is
  'The machine every other machine must match. Exactly one row may set this.';

create unique index if not exists machine_installations_one_reference
  on public.machine_installations ((true)) where reference;

update public.machine_installations set reference = true, updated_at = now()
where project_id = '22222222-2222-4222-8222-222222222222'::uuid
  and device_id = '3100e37ee3205651fe3dd86dafd4dc0c';

-- One row per machine. differences names each compared setting that is not the reference's.
create or replace function public.fleet_status()
returns table(label text, project_id uuid, device_id text, release text, reported_at timestamptz, differences text[])
language plpgsql stable security definer set search_path = '' as $$
declare
  base public.machine_installations;
  base_release text;
begin
  if auth.uid() is null then
    raise exception 'System administrator access required' using errcode = '42501';
  end if;
  select * into base from public.machine_installations m where m.reference;
  -- System administrators are the administrators of the reference machine's project.
  if base.project_id is null or not exists (
    select 1 from public.portal_access pa where pa.project_id = base.project_id
      and pa.user_id = auth.uid() and pa.role = 'admin' and pa.access_scope = 'project'
  ) then
    raise exception 'System administrator access required' using errcode = '42501';
  end if;
  select s.executor_version into base_release from public.device_control_executor_status s
  where s.project_id = base.project_id and s.device_id = base.device_id;
  return query
    select m.label, m.project_id, m.device_id, s.executor_version, s.observed_at,
      array_remove(array[
        case when m.pulse_seconds is distinct from base.pulse_seconds then 'pulse_seconds' end,
        case when m.single_pulse_seconds is distinct from base.single_pulse_seconds then 'single_pulse_seconds' end,
        case when m.default_curve is distinct from base.default_curve then 'default_curve' end,
        case when s.executor_version is distinct from base_release then 'release' end
      ]::text[], null)
    from public.machine_installations m
    left join public.device_control_executor_status s on s.project_id = m.project_id and s.device_id = m.device_id
    order by m.reference desc, m.label;
end $$;
revoke all on function public.fleet_status() from public, anon;
grant execute on function public.fleet_status() to authenticated, service_role;
