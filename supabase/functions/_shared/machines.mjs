// One record per controller ("machine"). Anything that reads a probe, opens a valve or shows a
// calibration screen asks here which machine it is working for. Nothing is shared between
// machines: each has its own valve map, limits, probe reader address and credentials.
import {normalizedValveKey} from './installation-field-map.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const secretName = /^[A-Z][A-Z0-9_]{2,60}$/;
export const isProjectId = value => typeof value === 'string' && uuid.test(value);

export const noConfirmedOutlets = "No valve route is confirmed on this system yet.";

const seconds = (value, fallback) =>
  Number.isInteger(value) && value >= 1 && value <= 10 ? value : fallback;

function pattern(source) {
  if (typeof source !== 'string' || !source || source.length > 60) return null;
  try { return new RegExp(source); } catch { return null; }
}

// A machine's map is its confirmed routes. Every machine, Rhee included, keeps them in manual_valve_routes.
function mapFor(routes, protectedPots) {
  return Object.freeze([...routes].sort((a, b) => a.pot_number - b.pot_number).map(route => {
    const pot = Number(route.pot_number);
    const confirmed = route.status === 'confirmed' &&
      Number.isInteger(route.relay_address) && Number.isInteger(route.channel);
    return Object.freeze({
      pot,
      output: confirmed ? pot : null,
      relayAddress: confirmed ? route.relay_address : null,
      channel: confirmed ? route.channel : null,
      status: !confirmed ? 'unresolved' : protectedPots.has(pot) ? 'protected' : 'verified',
      // A route that was corrected by hand: automatic watering waits until its sensor is confirmed on it.
      requiresBinding: route.requires_binding === true,
    });
  }));
}

// Where this machine's controller service answers: its saved address, else the address it last
// reported with its own health (an old report is not used), else its balena public address.
export function reportedAddress(state, now = Date.now()) {
  const url = state?.raw_status?.controller_url ?? state?.raw_status?.manual_hold_url;
  const age = now - Date.parse(state?.state_observed_at ?? '');
  return typeof url === 'string' && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(url) && age >= -30_000 && age <= 150_000
    ? url : null;
}

function baseFor(record, deviceId, env, reported) {
  const saved = /^https:\/\//.test(record.reader_base_url ?? '') ? record.reader_base_url : '';
  const base = saved ||
    reported ||
    (record.reports_address !== true && /^[a-z0-9]+$/i.test(deviceId) ? `https://${deviceId}.balena-devices.com/owner-health` : '');
  return base ? base.replace(/\/+$/, '') : null;
}

// A machine never borrows another machine's reader or credentials.
function readerFor(record, base, env) {
  const prefix = secretName.test(record.reader_secret ?? '') ? record.reader_secret : null;
  const own = name => (prefix && env[prefix + '_' + name]) || '';
  const user = own('USER');
  const password = own('PASSWORD');
  return user && password && base ? {baseUrl: base, user, password} : null;
}

export function buildMachine({projectId, deviceId, record = null, routes = [], env = {}, reported = null}) {
  const row = record;
  if (!row) {
    return Object.freeze({
      projectId, deviceId, registered: false, enabled: false, label: 'This system',
      reason: 'Calibration is not set up on this system yet.',
      map: Object.freeze([]), singleProbePattern: null, pulseSeconds: 7, singlePulseSeconds: 7,
      controllerBase: null, reader: null, holdSecret: null, defaultCurve: null, quiet: false, outputLimit: null,
    });
  }
  const base = baseFor(row, deviceId, env, row.reports_address === true ? reported : null);
  const map = mapFor(routes, new Set(row.protected_pots ?? []));
  const usable = map.some(entry => entry.status === 'verified');
  const enabled = row.calibration_enabled === true && usable;
  return Object.freeze({
    projectId,
    deviceId,
    registered: true, readerProtocol:row.autopair_reader_version===2?2:1,
    enabled,
    label: String(row.label || 'This system').slice(0, 60),
    reason: enabled ? null
      : row.calibration_enabled !== true
      ? (row.disabled_reason || 'Calibration is not enabled on this system.')
      : noConfirmedOutlets,
    map,
    singleProbePattern: pattern(row.single_probe_pattern),
    pulseSeconds: seconds(row.pulse_seconds, 7),
    singlePulseSeconds: seconds(row.single_pulse_seconds, 7),
    controllerBase: base,
    reader: readerFor(row, base, env),
    holdSecret: secretName.test(row.hold_secret ?? '') ? (env[row.hold_secret] || null) : null,
    defaultCurve: row.default_curve || null,
    // Set up, but not heard from lately: wait for it rather than treat it as having no reader.
    quiet: row.reports_address === true && !base,
    outputLimit: Number.isInteger(row.output_limit) && row.output_limit > 0 ? row.output_limit : null,
  });
}

// PostgREST answers this way when the table has not been created yet.
const missingTable = error => ['42P01', 'PGRST205', 'PGRST204'].includes(error?.code ?? '') ||
  /machine_installations/.test(error?.message ?? '') && /find|exist/i.test(error?.message ?? '');

async function records(db, projectId) {
  const found = await db.from('machine_installations').select('*').eq('project_id', projectId);
  if (found.error) {
    if (missingTable(found.error)) return [];
    throw new Error(found.error.message);
  }
  return found.data ?? [];
}

/** The device a project's calibration runs on, when the caller named only the project. */
export async function machineDevice(db, projectId) {
  const rows = await records(db, projectId);
  return rows.length === 1 ? rows[0].device_id : null;
}

export async function loadMachine(db, projectId, deviceId, env = {}) {
  if (!isProjectId(projectId) || typeof deviceId !== 'string' || !deviceId || deviceId.length > 200) {
    throw new Error('Choose a system.');
  }
  const rows = await records(db, projectId);
  const record = rows.find(row => row.device_id === deviceId) ?? null;
  // A registered system reached through a different controller is a changed installation, never a second machine.
  if (!record && rows.length) throw new Error('This system’s controller changed; confirm its valve map before operating valves.');
  let routes = [];
  if (record) {
    const found = await db.from('manual_valve_routes').select('pot_number,status,relay_address,channel,requires_binding')
      .eq('project_id', projectId).eq('device_id', deviceId);
    if (found.error) throw new Error(found.error.message);
    routes = found.data ?? [];
  }
  let reported = null;
  if (record?.reports_address === true) {
    const found = await db.from('device_runtime_state').select('raw_status,state_observed_at')
      .eq('project_id', projectId).eq('device_id', deviceId).maybeSingle();
    if (found.error) throw new Error(found.error.message);
    reported = reportedAddress(found.data);
  }
  return buildMachine({projectId, deviceId, record, routes, env, reported});
}

export function machinePotForValve(map, value) {
  const key = normalizedValveKey(value);
  if (!key) return null;
  return map.find(row => row.relayAddress != null && `${row.relayAddress}:${row.channel}` === key) ?? null;
}

/** Why a valve may not be used for calibration on this machine, or null when it may. */
export function machineValveBlockReason(map, value) {
  const row = machinePotForValve(map, value);
  if (!row) return 'This output has no confirmed physical pot route.';
  if (row.status === 'protected') return 'This pot is protected for a live experiment.';
  if (row.status !== 'verified') return 'This pot has no confirmed valve route.';
  return null;
}

export function machineRoute(map, pot) {
  const row = map.find(entry => entry.pot === pot && entry.status === 'verified');
  if (!row) throw new Error('Pot ' + pot + ' has no available verified valve route.');
  return {
    key: '0x' + row.relayAddress.toString(16) + ':' + row.channel,
    name: 'Zone' + Math.ceil(pot / 25) + '-Pot' + String(pot).padStart(2, '0'),
  };
}

/** What a signed-in member of the project may know about its machine. No credentials. */
export function shownMachine(machine) {
  return {
    projectId: machine.projectId,
    deviceId: machine.deviceId,
    label: machine.label,
    calibration: machine.enabled,
    reason: machine.reason,
    map: machine.map,
    pulseSeconds: machine.pulseSeconds,
    singlePulseSeconds: machine.singlePulseSeconds,
    singleProbe: Boolean(machine.reader),
    defaultCurve: machine.defaultCurve,
  };
}
