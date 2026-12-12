-- Each machine now sends its own record of every automatic watering (the "Opened Valve" rows in its
-- controller log) through device_ingest. Keep what the machine says about each one: that the controller
-- opened the valve itself, and that the pot is a pairing it knows. Readers that ask for automatic
-- waterings (AutoPair, the research readers) then see them. Everything else in the function is unchanged.

CREATE OR REPLACE FUNCTION public.device_ingest(device_token text, payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  matched_device public.devices%rowtype;
  event jsonb;
  event_type text;
  inserted_readings integer := 0;
  inserted_valves integer := 0;
  duplicate_events integer := 0;
  row_count integer := 0;
begin
  select d.*
  into matched_device
  from public.devices d
  join public.device_secrets ds on ds.device_id = d.id
  where d.id = payload->>'device_id'
    and ds.revoked_at is null
    and ds.token_hash = encode(extensions.digest(device_token, 'sha256'), 'hex')
  limit 1;

  if not found then
    raise exception 'invalid device token' using errcode = '28000';
  end if;

  for event in select * from jsonb_array_elements(coalesce(payload->'events', '[]'::jsonb))
  loop
    event_type := event->>'type';

    if event_type = 'sensor_reading' then
      insert into public.sensor_readings (
        event_id,
        organization_id,
        project_id,
        device_id,
        source_sensor_id,
        sensor_key,
        pairing_name,
        device_recorded_at,
        raw_value,
        calibrated_value,
        temperature,
        electrical_conductivity,
        unit,
        quality_flags
      )
      values (
        event->>'event_id',
        matched_device.organization_id,
        matched_device.project_id,
        matched_device.id,
        nullif(event->>'source_sensor_id', '')::integer,
        event->>'sensor_key',
        event->>'pairing_name',
        coalesce((event->>'recorded_at')::timestamptz, now()),
        nullif(event->>'raw_value', '')::double precision,
        nullif(coalesce(event->>'calibrated_value', event->>'value'), '')::double precision,
        nullif(event->>'temperature', '')::double precision,
        nullif(event->>'electrical_conductivity', '')::double precision,
        coalesce(event->>'unit', 'vwc_pct'),
        coalesce(event->'quality_flags', '{}'::jsonb)
      )
      on conflict (device_id, event_id) do nothing;
      get diagnostics row_count = row_count;
      if row_count = 1 then
        inserted_readings := inserted_readings + 1;
      else
        duplicate_events := duplicate_events + 1;
      end if;

    elsif event_type = 'valve_event' then
      insert into public.valve_events (
        event_id,
        organization_id,
        project_id,
        device_id,
        source_valve_id,
        valve_key,
        pairing_name,
        action,
        duration_ms,
        reason,
        device_recorded_at,
        source_class,
        pairing_resolved,
        pairing_name_raw
      )
      values (
        event->>'event_id',
        matched_device.organization_id,
        matched_device.project_id,
        matched_device.id,
        nullif(event->>'source_valve_id', '')::integer,
        event->>'valve_key',
        event->>'pairing_name',
        event->>'action',
        nullif(event->>'duration_ms', '')::integer,
        event->>'reason',
        coalesce((event->>'recorded_at')::timestamptz, now()),
        case when event->>'source_class' in ('automatic', 'manual') then event->>'source_class' else 'unknown' end,
        coalesce(event->>'pairing_resolved', '') = 'true',
        event->>'pairing_name'
      )
      on conflict (device_id, event_id) do nothing;
      get diagnostics row_count = row_count;
      if row_count = 1 then
        inserted_valves := inserted_valves + 1;
      else
        duplicate_events := duplicate_events + 1;
      end if;
    end if;
  end loop;

  update public.devices
  set status = 'online',
      last_seen_at = now()
  where id = matched_device.id;

  insert into public.latest_device_state (
    device_id,
    organization_id,
    project_id,
    last_seen_at,
    health_status,
    latest_payload,
    updated_at
  )
  values (
    matched_device.id,
    matched_device.organization_id,
    matched_device.project_id,
    now(),
    'online',
    jsonb_build_object(
      'sent_at', payload->>'sent_at',
      'event_count', jsonb_array_length(coalesce(payload->'events', '[]'::jsonb)),
      'inserted_readings', inserted_readings,
      'inserted_valves', inserted_valves,
      'duplicate_events', duplicate_events
    ),
    now()
  )
  on conflict (device_id) do update
  set last_seen_at = excluded.last_seen_at,
      health_status = excluded.health_status,
      latest_payload = excluded.latest_payload,
      updated_at = now();

  return jsonb_build_object(
    'ok', true,
    'device_id', matched_device.id,
    'inserted_readings', inserted_readings,
    'inserted_valves', inserted_valves,
    'duplicate_events', duplicate_events
  );
end;
$function$;

-- Waterings a machine sent before this change arrived unmarked. Mark them the same way.
update public.valve_events
set source_class = 'automatic',
    pairing_resolved = valve_key <> 'unknown',
    pairing_name_raw = coalesce(pairing_name_raw, pairing_name)
where event_id like 'live-device:valve:%'
  and reason = 'Automatic watering'
  and source_class = 'unknown';
