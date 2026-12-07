-- Check the same confirmed physical binding used by the shared command guard before Start is offered.
do $$
declare body text := pg_get_functiondef('public.walker_watering_start_blocker(uuid)'::regprocedure);
updated text;
begin
  updated := replace(body,
    $old$        and p->'Calibration'->>'name'=a.calibration_name_snapshot$old$,
    $new$        and p->'Calibration'->>'name'=a.calibration_name_snapshot
        and (not r.requires_binding or exists(select from public.hardware_bindings h
          where h.project_id=r.project_id and h.device_id=r.device_id and h.retired_at is null
            and h.sensor_key=a.sensor_key_snapshot and h.valve_key=a.valve_key_snapshot
            and h.physical_status in ('researcher_confirmed','delivery_verified')))$new$);
  if body=updated then raise exception 'Unexpected Walker watering readiness function'; end if;
  execute updated;
end $$;
