// One record per controller ("machine"). Anything that reads a probe, opens a valve or shows a
// calibration screen asks here which machine it is working for. Nothing is shared between
// machines: each has its own valve map, limits, probe reader address and credentials.
import {
  FIELD_DEVICE_ID,
  FIELD_MAP,
  FIELD_PROJECT_ID,
  isFieldInstallation,
  normalizedValveKey,
} from './installation-field-map.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const secretName = /^[A-Z][A-Z0-9_]{2,60}$/;
export const isProjectId = value => typeof value === 'string' && uuid.test(value);

// Rhee as it ran before machine records existed. It applies only while Rhee has no saved record,
// so releasing this code ahead of its migration changes nothing for Rhee.
const FIELD_RECORD = Object.freeze({
  label: 'Rhee',
  calibration_enabled: true,
  disabled_reason: null,
  single_probe_pattern: '^[A-Z]$',
  pulse_seconds: 3,
  single_pulse_seconds: 10,
  protected_pots: [],
  reader_base_url: null,
  reader_secret: 'MATT_OWNER_HEALTH',
  hold_secret: 'EXACTH2O_MANUAL_HOLD_SECRET',
  default_curve: 'matts greenhouse pots',
});

const seconds = (value, fallback) =>
  Number.isInteger(value) && value >= 1 && value <= 10 ? value : fallback;

function pattern(source) {
  if (typeof source !== 'string' || !source || source.length > 60) return null;
  try { return new RegExp(source); } catch { return null; }
}

// Rhee keeps its user-confirmed map from code. Every other machine's map is its confirmed routes.
function mapFor(field, routes, protectedPots) {
  if (field) {
    if (!FIELD_MAP.some(row => row.status === 'verified' && protectedPots.has(row.pot))) return FIELD_MAP;
    return Object.freeze(FIELD_MAP.map(row => row.status === 'verified' && protectedPots.has(row.pot)
      ? Object.freeze({...row, status: 'protected'}) : row));
  }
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
    });
  }));
}

// Where this machine's controller service answers. Rhee keeps its existing setting.
function baseFor(field, record, deviceId, env) {
  const saved = /^https:\/\//.test(record.reader_base_url ?? '') ? record.reader_base_url : '';
  const base = (field && env.OWNER_HEALTH_BASE_URL) || saved ||
    (/^[a-z0-9]+$/i.test(deviceId) ? `https://${deviceId}.balena-devices.com/owner-health` : '');
  return base ? base.replace(/\/+$/, '') : null;
}

// A machine never borrows another machine's reader or credentials.
function readerFor(field, record, base, env) {
  const prefix = secretName.test(record.reader_secret ?? '') ? record.reader_secret : null;
  const own = name => (prefix && env[prefix + '_' + name]) || '';
  const user = (field && env.OWNER_HEALTH_USER) || own('USER');
  const password = (field && env.OWNER_HEALTH_PASSWORD) || own('PASSWORD');
  return user && password && base ? {baseUrl: base, user, password} : null;
}

export function buildMachine({projectId, deviceId, record = null, routes = [], env = {}}) {
  const field = isFieldInstallation(projectId, deviceId);
  // A field id paired with the wrong partner is a changed installation, never a second machine.
  if (!field && (projectId === FIELD_PROJECT_ID || deviceId === FIELD_DEVICE_ID)) {
    throw new Error('Field installation identity changed; verify its physical map before operating valves.');
  }
  const row = record ?? (field ? FIELD_RECORD : null);
  if (!row) {
    return Object.freeze({
      projectId, deviceId, field, registered: false, enabled: false, label: 'This system',
      reason: 'Calibration is not set up on this system yet.',
      map: Object.freeze([]), singleProbePattern: null, pulseSeconds: 3, singlePulseSeconds: 10,
      controllerBase: null, reader: null, holdSecret: null, defaultCurve: null,
    });
  }
  const base = baseFor(field, row, deviceId, env);
  const map = mapFor(field, routes, new Set(row.protected_pots ?? []));
  const usable = map.some(entry => entry.status === 'verified');
  const enabled = row.calibration_enabled === true && usable;
  return Object.freeze({
    projectId,
    deviceId,
    field,
    registered: true,
    enabled,
    label: String(row.label || 'This system').slice(0, 60),
    reason: enabled ? null
      : row.calibration_enabled !== true
      ? (row.disabled_reason || 'Calibration is not enabled on this system.')
      : 'No valve route is confirmed on this system yet.',
    map,
    singleProbePattern: pattern(row.single_probe_pattern),
    pulseSeconds: seconds(row.pulse_seconds, 3),
    singlePulseSeconds: seconds(row.single_pulse_seconds, 10),
    controllerBase: base,
    reader: readerFor(field, row, base, env),
    holdSecret: secretName.test(row.hold_secret ?? '') ? (env[row.hold_secret] || null) : null,
    defaultCurve: row.default_curve || null,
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
  if (rows.length === 1) return rows[0].device_id;
  if (!rows.length && projectId === FIELD_PROJECT_ID) return FIELD_DEVICE_ID;
  return null;
}

export async function loadMachine(db, projectId, deviceId, env = {}) {
  if (!isProjectId(projectId) || typeof deviceId !== 'string' || !deviceId || deviceId.length > 200) {
    throw new Error('Choose a system.');
  }
  const record = (await records(db, projectId)).find(row => row.device_id === deviceId) ?? null;
  let routes = [];
  if (!isFieldInstallation(projectId, deviceId) && record) {
    const found = await db.from('manual_valve_routes').select('pot_number,status,relay_address,channel')
      .eq('project_id', projectId).eq('device_id', deviceId);
    if (found.error) throw new Error(found.error.message);
    routes = found.data ?? [];
  }
  return buildMachine({projectId, deviceId, record, routes, env});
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
