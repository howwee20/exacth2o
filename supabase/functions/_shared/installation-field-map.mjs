// Valve keys and the AutoPair route check shared by every machine. Each machine's map comes from
// its own manual_valve_routes rows (see machines.mjs); no machine's map is kept in code.
export function normalizedValveKey(value) {
  const match = /^(0x[0-9a-f]+|\d+):(\d+)$/i.exec(String(value ?? '').trim());
  if (!match) return null;
  return `${Number(match[1])}:${Number(match[2])}`;
}

/** The same check for any machine: blockReason judges a valve against that machine's own map. */
export function assertAutocalibrationRoutes({commands, pairings, blockReason}) {
  const byName = new Map(pairings.map(pairing => [pairing.name, pairing]));
  const checkKey = key => {
    const reason = blockReason(key);
    if (reason) throw new Error(reason);
  };
  const checkName = name => {
    const pairing = byName.get(name);
    if (!pairing) throw new Error(`Pairing ${name} is no longer configured.`);
    const valve = pairing.Valve ?? pairing.valve;
    checkKey(pairing.valve_key ?? `${valve?.relayAddress ?? valve?.RelayAddress}:${valve?.address ?? valve?.Address}`);
  };
  for (const command of commands) {
    const type = command.command_type ?? command.commandType;
    const payload = command.payload ?? {};
    if (type === 'update_system_state') continue;
    if (!['manual_water', 'bulk_update_pairings', 'update_pairing', 'remap_pairing_valves', 'restore_pairing_settings'].includes(type)) {
      throw new Error('This operation is not part of autocalibration.');
    }
    const names = payload.pairing_names ?? (payload.pairing_name ? [payload.pairing_name] : []);
    for (const name of names) checkName(name);
    for (const entry of payload.changes ?? payload.pairings ?? []) {
      checkName(entry.pairing_name);
      if (entry.from_valve_key) checkKey(entry.from_valve_key);
      if (entry.to_valve_key) checkKey(entry.to_valve_key);
      if (entry.valve_key) checkKey(entry.valve_key);
    }
    if (!names.length && !(payload.changes?.length || payload.pairings?.length)) throw new Error('Choose confirmed pots for autocalibration.');
  }
}
