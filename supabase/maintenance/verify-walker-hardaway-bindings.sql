-- Register only the measured, field-confirmed Hardaway bindings in the shared route guard.
-- This inventory update creates no command or watering schedule.
do $$
declare
  study public.walker_portal_experiments;
  assigned public.experiment_assignments;
  site uuid;
  pot uuid;
  receipt text;
  verified integer := 0;
begin
  select * into strict study from public.walker_portal_experiments where id='e9728067-5ead-44fb-b334-ae88413edf71';
  select id into strict site from public.research_sites where project_id=study.project_id and slug='walker-pi5';
  for assigned in select a.* from public.experiments e join public.experiment_assignments a on a.revision_id=e.current_revision_id
    where e.id=study.id and e.project_id=study.project_id loop
    select t.pulse_id into strict receipt from public.walker_study_autopair_trials t
    join public.manual_valve_routes r using (project_id,device_id,pot_number)
    where t.study_id=study.id and t.pot_number=assigned.pot_number and t.device_id=study.device_id
      and t.evidence->'accepted_match'->>'field_confirmed'='true'
      and t.evidence->'accepted_match'->>'probe'=assigned.sensor_key_snapshot
      and t.evidence->'receipt'->>'status'='closed'
      and r.status='confirmed' and r.requires_binding and r.relay_address=32
      and assigned.valve_key_snapshot='0x20:'||r.channel::text
      and exists (select from public.device_config_state c cross join lateral jsonb_array_elements(c.pairings) p
        where c.project_id=study.project_id and c.device_id=study.device_id and p->>'name'=assigned.pairing_name
          and (p->'Sensor'->>'boardSerialId')||':'||(p->'Sensor'->>'address')=assigned.sensor_key_snapshot
          and (p->'Valve'->>'relayAddress')||':'||(p->'Valve'->>'address')=assigned.valve_key_snapshot);
    insert into public.research_pots(project_id,site_id,pot_number,label)
      values(study.project_id,site,assigned.pot_number,'Pot '||assigned.pot_number::text)
      on conflict(project_id,site_id,pot_number) do nothing;
    select id into strict pot from public.research_pots where project_id=study.project_id
      and site_id=site and pot_number=assigned.pot_number;
    insert into public.hardware_bindings(project_id,device_id,pot_id,pairing_name,sensor_key,valve_key,physical_status,source,metadata)
      values(study.project_id,study.device_id,pot,assigned.pairing_name,assigned.sensor_key_snapshot,
        assigned.valve_key_snapshot,'researcher_confirmed','physical_verification',jsonb_build_object('study_id',study.id,'receipt',receipt))
      on conflict do nothing;
    if not exists(select from public.hardware_bindings h where h.project_id=study.project_id
      and h.device_id=study.device_id and h.pot_id=pot and h.retired_at is null
      and h.pairing_name=assigned.pairing_name and h.sensor_key=assigned.sensor_key_snapshot and h.valve_key=assigned.valve_key_snapshot
      and h.physical_status in ('researcher_confirmed','delivery_verified')) then
      raise exception 'Binding conflict on Hardaway pot %',assigned.pot_number;
    end if;
    verified:=verified+1;
  end loop;
  if verified<>6 then raise exception 'Expected six verified Hardaway bindings'; end if;
end $$;
