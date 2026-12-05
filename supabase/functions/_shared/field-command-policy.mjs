import {loadMachine, machinePotForValve} from './machines.mjs';
import {normalizedValveKey} from './installation-field-map.mjs';
import {wateringOn} from './watering-rule.mjs';

const numberOrNull = v => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : null);

/** The one watering rule (./watering-rule.mjs) for a controller pairing row as the Pi reports it. */
function controllerPairingWaters(p) {
  return wateringOn({
    wtc_percent_limit: numberOrNull(p.WTCPercentLimit ?? p.wtc_percent_limit),
    valve_open_time_ms: numberOrNull(p.ValveOpenTime ?? p.valve_open_time_ms),
    measurement_interval_ms: numberOrNull(p.MeasurementInterval ?? p.measurement_interval_ms),
  });
}

function valveOf(p) {
  const keys = [p.valve_key, p.Valve && `${p.Valve.relayAddress}:${p.Valve.address}`, p.valve && `${p.valve.relayAddress}:${p.valve.address}`].filter(Boolean).map(normalizedValveKey);
  if (!keys.length || keys.some(k => !k || k !== keys[0])) throw new Error('Ambiguous valve identity; review the pairing.');
  return keys[0];
}

/**
 * The same rules on every machine: a valve may be used only when its pot route is confirmed, and
 * automatic watering on a hand-corrected route waits until its sensor is confirmed on that valve.
 * Stop/close and sensing-only changes are never blocked.
 */
export function assertMachineRoutes({map, commands, pairings, bindings = []}) {
  const byName = new Map();
  for (const p of pairings) {
    const name = String(p.name).toLowerCase();
    if (byName.has(name)) throw new Error('Ambiguous pairing names; review the controller configuration.');
    byName.set(name, p);
  }
  const pairing = name => {
    const p = byName.get(String(name).toLowerCase());
    if (!p) throw new Error('Pairing no longer exists; refresh the controller configuration.');
    return p;
  };
  const check = (key, p, enabling) => {
    const row = machinePotForValve(map, key);
    if (!row || row.status === 'unresolved') throw new Error('This valve has no confirmed physical pot route.');
    if (enabling && row.requiresBinding) {
      const sensor = p?.sensor_key ?? (p?.Sensor && `${p.Sensor.boardSerialId}:${p.Sensor.address}`);
      if (!bindings.some(b => b.sensor_key === sensor && normalizedValveKey(b.valve_key) === normalizedValveKey(key) && ['researcher_confirmed', 'delivery_verified'].includes(b.physical_status))) {
        throw new Error('Confirm this sensor and corrected valve destination before enabling automatic watering.');
      }
    }
  };
  for (const c of commands) {
    const type = c.command_type ?? c.commandType, p = c.payload ?? {};
    if (type === 'update_system_state' || type === 'delete_pairing') continue;
    if (type === 'manual_water') {
      for (const name of p.pairing_names ?? []) check(valveOf(pairing(name)), pairing(name), false);
      for (const key of p.valve_keys ?? []) check(key, null, false);
    } else if (type === 'create_pairing') {
      check(p.valve_key, p, true);
    } else if (['update_pairing', 'bulk_update_pairings'].includes(type)) {
      if (p.disable_watering === true || !('target_vwc' in p || 'open_time_seconds' in p || p.disable_watering === false)) continue;
      for (const name of p.pairing_names ?? [p.pairing_name]) check(valveOf(pairing(name)), pairing(name), true);
    } else if (type === 'restore_pairing_settings') {
      for (const row of p.pairings ?? []) {
        if (!wateringOn({wtc_percent_limit: row.target_vwc, valve_open_time_ms: row.valve_open_time_ms, measurement_interval_ms: row.measurement_interval_ms})) continue;
        const existing = pairing(row.pairing_name);
        check(row.valve_key ?? valveOf(existing), {...existing, ...row}, true);
      }
    } else if (type === 'remap_pairing_valves') {
      for (const row of p.changes ?? []) {
        const existing = pairing(row.pairing_name);
        const active = controllerPairingWaters(existing);
        check(row.to_valve_key, {...existing, ...row}, active);
      }
    }
  }
}

export async function checkFieldCommands(admin, projectId, deviceId, commands) {
  const machine = await loadMachine(admin, projectId, deviceId);
  if (!machine.registered || commands.every(c => ['update_system_state', 'delete_pairing'].includes(c.command_type ?? c.commandType))) return;
  const [config, bindings] = await Promise.all([
    admin.from('device_config_state').select('pairings').eq('project_id', projectId).eq('device_id', deviceId).maybeSingle(),
    admin.from('hardware_bindings').select('sensor_key,valve_key,physical_status').eq('project_id', projectId).eq('device_id', deviceId).is('retired_at', null),
  ]);
  if (config.error || bindings.error || !Array.isArray(config.data?.pairings)) throw new Error('The physical route configuration could not be verified.');
  assertMachineRoutes({map: machine.map, commands, pairings: config.data.pairings, bindings: bindings.data ?? []});
}
