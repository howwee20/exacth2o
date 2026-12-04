-- Rhee is stored like every other machine: its valve map, protected pots and settings come from
-- machine_installations and manual_valve_routes only (the copy that used to live in code is gone).
-- Production already holds Rhee's 100 routes; they match the code copy exactly (checked 2026-12-04).

-- A route that was corrected by hand: automatic watering on it waits until its sensor is
-- confirmed on that valve. This rule used to be a list of Rhee pot numbers in code.
alter table public.manual_valve_routes add column if not exists requires_binding boolean not null default false;

update public.manual_valve_routes
   set requires_binding = true
 where project_id = '22222222-2222-4222-8222-222222222222'
   and device_id = '3100e37ee3205651fe3dd86dafd4dc0c'
   and pot_number in (83, 84, 86, 96, 97, 98, 99, 100);

-- The portal always showed this project as "Rhee Lab"; the name now lives in the data.
update public.projects set name = 'Rhee Lab'
 where id = '22222222-2222-4222-8222-222222222222' and name = 'Matt Greenhouse';

do $$
begin
  if exists (select 1 from public.devices where project_id = '22222222-2222-4222-8222-222222222222'
                                         and id = '3100e37ee3205651fe3dd86dafd4dc0c')
     and not exists (select 1 from public.machine_installations
                      where project_id = '22222222-2222-4222-8222-222222222222'
                        and device_id = '3100e37ee3205651fe3dd86dafd4dc0c') then
    raise exception 'Rhee has no machine record; it would lose AutoPair and watering.';
  end if;
end $$;
