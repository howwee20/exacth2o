// One rule for "is this pot free?". The portal uses it for study creation, study editing and both
// AutoPair screens; the Edge Functions use it again when a study or an AutoPair run is submitted.
//
// A pot is physical. A study that is still running holds every pot it was given, through each
// identity its saved assignment carries: the pairing name, the sensor and the valve. A second
// pairing left on the controller for the same valve (for example "Zone3-Pot66" beside
// "Huiqiao-Zone3-Pot66") is the same pot under an older name, and is held with it.
//
// Nothing here is tied to one machine. The caller passes that machine's own pairings, studies and map.
import {normalizedValveKey} from './installation-field-map.mjs';

/** A study in one of these states still holds its pots. Completed and archived studies hold none. */
export const HOLDING_STATUSES = Object.freeze(['published_sensing', 'activating', 'active', 'activation_failed']);

const text = value => typeof value === 'string' ? value.trim() : '';
const lower = value => text(value).toLowerCase();

/**
 * "0x20:18" and "32:18" are one valve. A key in another shape is compared as written.
 * @param {unknown} value
 * @returns {string}
 */
export function valveIdentity(value) {
  const key = text(value);
  if (!key) return '';
  return normalizedValveKey(key) ?? key.toLowerCase();
}

function add(map, key, holder) {
  if (key === '' || key == null) return;
  const list = map.get(key) ?? [];
  if (!list.some(item => item.id === holder.id)) list.push(holder);
  map.set(key, list);
}

/**
 * What every running study holds, indexed by each identity an assignment carries.
 * `exceptStudyId` is the study being edited: its own pots are free to it.
 *
 * @param {readonly any[] | null | undefined} studies
 * @param {{exceptStudyId?: string}} [options]
 */
export function studyHolds(studies, {exceptStudyId = ''} = {}) {
  const names = new Map(), sensors = new Map(), valves = new Map(), labels = new Map();
  for (const study of Array.isArray(studies) ? studies : []) {
    const id = text(study?.id);
    if (!id || id === exceptStudyId || !HOLDING_STATUSES.includes(text(study?.status))) continue;
    const holder = {id, name: text(study?.name) || UNNAMED_STUDY};
    for (const name of Array.isArray(study?.pairing_names) ? study.pairing_names : []) add(names, lower(name), holder);
    for (const assignment of Array.isArray(study?.assignments) ? study.assignments : []) {
      add(names, lower(assignment?.pairing_name), holder);
      // Sensor addresses are case-sensitive SDI-12 identities.
      add(sensors, text(assignment?.sensor_key_snapshot), holder);
      add(valves, valveIdentity(assignment?.valve_key_snapshot), holder);
      if (Number.isInteger(assignment?.pot_number)) add(labels, assignment.pot_number, holder);
    }
  }
  return {names, sensors, valves, labels};
}

function collect() {
  const found = new Map();
  return {take: list => { for (const holder of list ?? []) found.set(holder.id, holder); }, list: () => [...found.values()]};
}

function ownHolders(pairing, holds, into) {
  into.take(holds.names.get(lower(pairing?.name)));
  into.take(holds.sensors.get(text(pairing?.sensor_key)));
  into.take(holds.valves.get(valveIdentity(pairing?.valve_key)));
}

/**
 * The pairings that share this pairing's valve, itself included: one physical pot's names.
 * @param {any} pairing
 * @param {readonly any[]} pairings
 */
export function aliasesOf(pairing, pairings) {
  const valve = valveIdentity(pairing?.valve_key);
  if (!valve) return [pairing];
  const same = (pairings ?? []).filter(other => valveIdentity(other?.valve_key) === valve);
  return same.includes(pairing) ? same : [pairing, ...same];
}

/**
 * Every running study that holds this controller pairing, under any of its pot's names.
 * @param {any} pairing
 * @param {any} holds
 * @param {readonly any[]} [pairings]
 */
export function pairingHolders(pairing, holds, pairings = []) {
  const found = collect();
  for (const alias of aliasesOf(pairing, pairings)) ownHolders(alias, holds, found);
  return found.list();
}

/**
 * Every running study that holds this physical pot on a machine with a pot map.
 * @param {number} pot
 * @param {any} holds
 * @param {readonly any[]} [pairings]
 * @param {readonly any[] | null} [map]
 */
export function potHolders(pot, holds, pairings = [], map = null) {
  const found = collect();
  // The saved pot number of an assignment is the pot the study was given.
  found.take(holds.labels.get(pot));
  const row = (map ?? []).find(entry => entry.pot === pot);
  const route = row && row.relayAddress != null && row.channel != null ? `${row.relayAddress}:${row.channel}` : '';
  if (route) {
    found.take(holds.valves.get(route));
    for (const pairing of pairings ?? []) if (valveIdentity(pairing?.valve_key) === route) ownHolders(pairing, holds, found);
  }
  return found.list();
}

/**
 * The short label a locked pot carries. It names the study that holds it.
 * @param {readonly {name: string}[] | null | undefined} holders
 */
export function heldLabel(holders) {
  return holders?.length ? 'In use by ' + holders.map(holder => holder.name).join(', ') : null;
}

const wateringOn = pairing => Number(pairing?.wtc_percent_limit) > 0 && Number(pairing?.valve_open_time_ms) > 0;

/**
 * Each physical pot once, for a picker that lists controller pairings. Pairings on one valve
 * are one pot. It is shown under the name this study already uses, else the name a running
 * study holds, else the one pairing that waters. Nothing is renamed and no reading moves:
 * every alias keeps its own name and sensor in `aliases`.
 *
 * `keep` holds the names this study uses now or used when it was opened.
 *
 * @param {readonly any[]} pairings
 * @param {any} holds
 * @param {{keep?: Iterable<string>}} [options]
 */
export function listedPots(pairings, holds, {keep = []} = {}) {
  const kept = new Set([...keep].map(lower));
  const groups = new Map();
  for (const pairing of pairings ?? []) {
    const valve = valveIdentity(pairing?.valve_key);
    const key = valve ? 'valve:' + valve : 'name:' + lower(pairing?.name);
    groups.set(key, [...(groups.get(key) ?? []), pairing]);
  }
  return [...groups.values()].map(aliases => {
    const holders = pairingHolders(aliases[0], holds, aliases);
    const own = aliases.filter(alias => kept.has(lower(alias.name)));
    const named = aliases.filter(alias => holds.names.has(lower(alias.name)) || holds.sensors.has(text(alias.sensor_key)));
    const watering = aliases.filter(wateringOn);
    const pairing = own[0] ?? named[0] ?? (aliases.length === 1 ? aliases[0] : watering.length === 1 ? watering[0] : null);
    const reason = holders.length ? heldLabel(holders)
      : pairing ? null
      : 'More than one pairing uses this valve';
    return {pairing: pairing ?? aliases[0], aliases, holders, free: !reason, reason};
  });
}

/**
 * The server's answer on submit: every selected pairing a running study already holds.
 * Sorted, one entry per pairing and study.
 *
 * @param {{studies: readonly any[] | null | undefined, pairings: readonly any[] | null | undefined, selectedNames: readonly unknown[] | null | undefined, exceptStudyId?: string}} input
 */
export function selectionConflicts({studies, pairings, selectedNames, exceptStudyId = ''}) {
  const holds = studyHolds(studies, {exceptStudyId});
  const byName = new Map((pairings ?? []).map(pairing => [lower(pairing?.name), pairing]));
  const conflicts = [];
  for (const selected of Array.isArray(selectedNames) ? selectedNames : []) {
    if (typeof selected !== 'string') continue;
    const pairing = byName.get(lower(selected)) ?? {name: selected};
    for (const holder of pairingHolders(pairing, holds, pairings ?? [])) {
      conflicts.push({pairing_name: selected, experiment_id: holder.id, experiment_name: holder.name});
    }
  }
  return conflicts.sort((left, right) =>
    left.pairing_name.localeCompare(right.pairing_name) || left.experiment_name.localeCompare(right.experiment_name));
}

/**
 * For AutoPair commands: the first valve a running study holds, as a refusal, or null.
 * `valveKeys` are the valves the commands would open or re-pair.
 *
 * @param {{studies: readonly any[] | null | undefined, pairings: readonly any[] | null | undefined, valveKeys: readonly unknown[], map?: readonly any[] | null, exceptStudyId?: string}} input
 * @returns {string | null}
 */
export function heldValveReason({studies, pairings, valveKeys, map = null, exceptStudyId = ''}) {
  const holds = studyHolds(studies, {exceptStudyId});
  for (const key of valveKeys ?? []) {
    const valve = valveIdentity(key);
    if (!valve) continue;
    const row = (map ?? []).find(entry => entry.relayAddress != null && `${entry.relayAddress}:${entry.channel}` === valve);
    const holders = row ? potHolders(row.pot, holds, pairings, map)
      : pairingHolders({name: '', sensor_key: '', valve_key: key}, holds, pairings);
    if (holders.length) return `${row ? 'Pot ' + row.pot : 'Valve ' + text(key)} is in use by ${holders.map(holder => holder.name).join(', ')}.`;
  }
  return null;
}

/**
 * Controller pairings as the device reports them, in the shape the rule reads.
 * @param {unknown} raw
 */
export function reportedPairings(raw) {
  return (Array.isArray(raw) ? raw : []).flatMap(item => {
    const name = text(item?.name);
    if (!name) return [];
    const sensor = item.Sensor ?? item.sensor, valve = item.Valve ?? item.valve;
    return [{
      name,
      sensor_key: text(item.sensor_key) || (sensor?.boardSerialId != null && sensor?.address != null ? `${sensor.boardSerialId}:${sensor.address}` : ''),
      valve_key: text(item.valve_key) || (valve?.relayAddress != null && valve?.address != null ? `${valve.relayAddress}:${valve.address}` : ''),
      wtc_percent_limit: Number(item.WTCPercentLimit ?? item.wtc_percent_limit),
      valve_open_time_ms: Number(item.ValveOpenTime ?? item.valve_open_time_ms),
    }];
  });
}

/** What a refusal calls a study the caller's role may not see. */
export const UNNAMED_STUDY = 'another active experiment';

/**
 * A study's name as a refusal may show it. A study only administrators can see is not named to others.
 * @param {{name?: string | null, visible_to_roles?: readonly string[] | null}} study
 * @param {string} [role] the caller's role; without one, only studies researchers can see are named
 */
export function shownStudyName(study, role = 'researcher') {
  const visible = !Array.isArray(study?.visible_to_roles) || role === 'admin' || study.visible_to_roles.includes(role);
  return visible ? text(study?.name) || UNNAMED_STUDY : UNNAMED_STUDY;
}

/**
 * The running studies of one project with the assignments of each one's current revision, read
 * with the service role. Throws when the answer is unavailable: an unknown answer is never "free".
 *
 * @param {any} db
 * @param {string} projectId
 * @param {{role?: string}} [options] the caller's role, for the names a refusal may show
 */
export async function loadHoldingStudies(db, projectId, {role = 'researcher'} = {}) {
  const studies = await db.from('experiments').select('id,name,status,current_revision_id,visible_to_roles')
    .eq('project_id', projectId).in('status', [...HOLDING_STATUSES]);
  if (studies.error) throw new Error('Current experiment assignments are unavailable.');
  const running = (studies.data ?? []).filter(study => study.current_revision_id);
  if (!running.length) return [];
  const rows = await db.from('experiment_assignments')
    .select('experiment_id,revision_id,pairing_name,sensor_key_snapshot,valve_key_snapshot,pot_number')
    .eq('project_id', projectId).in('revision_id', running.map(study => study.current_revision_id));
  if (rows.error) throw new Error('Current experiment assignments are unavailable.');
  return running.map(study => ({
    id: study.id, name: shownStudyName(study, role), status: study.status,
    assignments: (rows.data ?? []).filter(row => row.experiment_id === study.id && row.revision_id === study.current_revision_id),
  }));
}
