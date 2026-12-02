// A valve command belongs to one machine: the project and controller the request names. These
// checks read that machine's own controller configuration and refuse anything that is not on it,
// whatever the portal believed when it sent the request.
import {valveIdentity} from './pot-availability.mjs';

/** Commands that open a valve or change which valve a pot uses. */
export const ROUTE_COMMANDS = Object.freeze(['manual_water', 'create_pairing', 'remap_pairing_valves', 'restore_pairing_settings']);
const SETTINGS_COMMANDS = ['update_pairing', 'bulk_update_pairings'];

const typeOf = command => command?.command_type ?? command?.commandType;

function reportedValve(pairing) {
  const valve = pairing?.Valve ?? pairing?.valve;
  return pairing?.valve_key ?? (valve ? `${valve.relayAddress ?? valve.RelayAddress}:${valve.address ?? valve.Address}` : null);
}

/**
 * The pairings and valves a set of commands names, read against one machine's own pairings.
 * `settings` also counts the pots whose watering settings a command changes (AutoPair preparation).
 * `skip` leaves out command types that only put a pot back as it was.
 *
 * @param {readonly any[]} commands
 * @param {unknown} pairings
 * @param {{settings?: boolean, skip?: readonly string[]}} [options]
 */
export function commandTargets(commands, pairings, {settings = false, skip = []} = {}) {
  const byName = new Map();
  for (const pairing of Array.isArray(pairings) ? pairings : []) {
    const key = String(pairing?.name ?? '').toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), pairing]);
  }
  const valves = [], unknown = [], repeated = [];
  const named = name => {
    const found = byName.get(String(name ?? '').toLowerCase()) ?? [];
    if (!found.length) unknown.push(String(name));
    else if (found.length > 1) repeated.push(String(name));
    else valves.push(reportedValve(found[0]));
  };
  for (const command of Array.isArray(commands) ? commands : []) {
    const type = typeOf(command), payload = command?.payload ?? {};
    if (skip.includes(type)) continue;
    if (type === 'manual_water') for (const name of payload.pairing_names ?? []) named(name);
    else if (type === 'create_pairing') valves.push(payload.valve_key);
    else if (type === 'remap_pairing_valves') {
      for (const change of payload.changes ?? []) { named(change.pairing_name); valves.push(change.from_valve_key, change.to_valve_key); }
    } else if (type === 'restore_pairing_settings') {
      for (const row of payload.pairings ?? []) { if (row.valve_key) valves.push(row.valve_key); else if (settings) named(row.pairing_name); }
    } else if (settings && SETTINGS_COMMANDS.includes(type)) {
      for (const name of payload.pairing_names ?? (payload.pairing_name ? [payload.pairing_name] : [])) named(name);
    }
  }
  return {valves: valves.filter(Boolean), unknown, repeated};
}

/**
 * Every valve output this machine's controller reports: its valve list, its pairings and its relay boards.
 * @param {any} config
 */
export function machineOutputs(config) {
  const outputs = new Set();
  const add = (relay, channel) => { const key = valveIdentity(`${relay}:${channel}`); if (key && relay != null && channel != null) outputs.add(key); };
  for (const valve of Array.isArray(config?.valves) ? config.valves : []) add(valve?.relayAddress ?? valve?.RelayAddress, valve?.address ?? valve?.Address);
  for (const pairing of Array.isArray(config?.pairings) ? config.pairings : []) { const key = valveIdentity(reportedValve(pairing)); if (key) outputs.add(key); }
  for (const board of Array.isArray(config?.board_config) ? config.board_config : []) {
    if (board?.address == null) continue;
    for (let channel = 1; channel <= 48; channel++) add(board.address, channel);
  }
  return outputs;
}

/**
 * Why these commands may not run on the machine whose configuration this is, or null.
 * `config` is the device_config_state row for the project and controller the request named;
 * null means that pair has no controller configuration at all.
 *
 * @param {{commands: readonly any[], config: any}} input
 */
export function commandMachineRefusal({commands, config}) {
  if (!(Array.isArray(commands) ? commands : []).some(command => ROUTE_COMMANDS.includes(typeOf(command)))) return null;
  if (!config || !Array.isArray(config.pairings)) return 'This machine has no valve controller.';
  const targets = commandTargets(commands, config.pairings);
  if (targets.unknown.length) return `${targets.unknown[0]} is not a pairing on this machine.`;
  if (targets.repeated.length) return `More than one pairing is named ${targets.repeated[0]} on this machine.`;
  const outputs = machineOutputs(config);
  for (const key of targets.valves) {
    if (!outputs.has(valveIdentity(key))) return `Valve ${key} is not on this machine.`;
  }
  return null;
}
