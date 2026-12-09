-- A controller that does not name its pairings "ZoneN-PotM" (Walker) identifies a pot by the one
-- confirmed valve route its valve is wired to, in the usual zones of 25. Its experiments are then
-- created and edited by the same functions as every other machine. A pairing on an unconfirmed
-- valve, or on a valve two routes claim, still has no identity and is refused as before.
create function public.route_pot_identity(project uuid, device text, pairing jsonb)
returns text[] language sql stable set search_path='' as $$
  select array[ceil(r.pot_number/25.0)::integer::text, r.pot_number::text]
  from (
    select min(m.pot_number) pot_number, count(*) routes
    from public.manual_valve_routes m
    where m.project_id=project and m.device_id=device and m.status='confirmed'
      and pairing->'Valve'->>'relayAddress' ~* '^0x[0-9a-f]{1,2}$'
      and m.relay_address=('x'||lpad(substring(pairing->'Valve'->>'relayAddress' from 3),8,'0'))::bit(32)::integer
      and m.channel::text=pairing->'Valve'->>'address'
  ) r
  where r.routes=1
$$;
revoke all on function public.route_pot_identity(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.route_pot_identity(uuid,text,jsonb) to service_role;

do $$
declare def text; patched text;
begin
  def:=pg_get_functiondef('public.publish_sensing_experiment(uuid,jsonb,timestamptz,text,text,text)'::regprocedure);
  patched:=replace(def, $old$    if zone_match is null then
      raise exception 'Pairing % does not use the expected Zone-Pot identity', assignment_name;
    end if;$old$, $new$    if zone_match is null then
      zone_match := public.route_pot_identity(config_record.project_id, config_record.device_id, config_pairing);
    end if;
    if zone_match is null then
      raise exception 'Pairing % does not use the expected Zone-Pot identity', assignment_name;
    end if;$new$);
  if def=patched then raise exception 'Unexpected experiment publish function'; end if;
  execute patched;

  def:=pg_get_functiondef('public.revise_and_attach_experiment(uuid,uuid,uuid,jsonb,jsonb,timestamptz,text,text,text,text)'::regprocedure);
  patched:=replace(def, $old$    if zone_match is null then
      raise exception 'Pairing % does not use the expected pot identity', assignment_name;
    end if;$old$, $new$    if zone_match is null then
      zone_match := public.route_pot_identity(config_record.project_id, config_record.device_id, config_pairing);
    end if;
    if zone_match is null then
      raise exception 'Pairing % does not use the expected pot identity', assignment_name;
    end if;$new$);
  if def=patched then raise exception 'Unexpected experiment revision function'; end if;
  execute patched;
end $$;
