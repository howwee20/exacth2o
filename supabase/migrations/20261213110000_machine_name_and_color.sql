-- A machine's name and colour, set from its Home card by an administrator or researcher on that machine.
--
-- Additive only. One nullable column and one function. Nothing here touches controller configuration,
-- targets, pairings, calibration, schedules, readings or valve events. No machine is named in code:
-- the name everyone sees is projects.name, and machine_installations.label (used in Autopair and
-- watering messages) follows it so a message never names a machine by a name nobody uses any more.
--
-- Rollback: drop function public.set_machine_identity(uuid, text, text);
-- alter table public.projects drop column accent_color;

alter table public.projects add column if not exists accent_color text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'projects_accent_color_hex') then
    alter table public.projects add constraint projects_accent_color_hex
      check (accent_color is null or accent_color ~ '^#[0-9a-f]{6}$');
  end if;
end $$;

-- Walker's project was created as "Walker Pi 5 Observation" while Home has always called it "Walker Pi".
-- Its stored name becomes the one people see, so its card can be renamed like any other.
update public.projects set name = 'Walker Pi'
 where id = '33333333-3333-4333-8333-333333333331'::uuid and name = 'Walker Pi 5 Observation';

comment on column public.projects.accent_color is
  'Colour of the bar on this machine''s Home card, as #rrggbb. Null shows no colour.';

create or replace function public.set_machine_identity(target_project_id uuid, new_name text default null, new_color text default null)
returns table (id uuid, name text, accent_color text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  clean_name text := nullif(btrim(regexp_replace(coalesce(new_name, ''), '\s+', ' ', 'g')), '');
  clean_color text := lower(nullif(btrim(coalesce(new_color, '')), ''));
begin
  if not public.has_portal_project_role(target_project_id, array['admin', 'researcher']) then
    raise exception 'Researcher or administrator access needed' using errcode = '42501';
  end if;
  if clean_name is not null and char_length(clean_name) > 60 then
    raise exception 'Name must be 60 characters or fewer' using errcode = '22023';
  end if;
  if clean_color is not null and clean_color !~ '^#[0-9a-f]{6}$' then
    raise exception 'Colour must be #rrggbb' using errcode = '22023';
  end if;

  update public.projects p
     set name = coalesce(clean_name, p.name),
         accent_color = coalesce(clean_color, p.accent_color)
   where p.id = target_project_id;

  if clean_name is not null then
    update public.machine_installations m
       set label = clean_name, updated_at = now()
     where m.project_id = target_project_id;
  end if;

  return query select p.id, p.name, p.accent_color from public.projects p where p.id = target_project_id;
end;
$$;

revoke all on function public.set_machine_identity(uuid, text, text) from public, anon;
grant execute on function public.set_machine_identity(uuid, text, text) to authenticated, service_role;
