import type { PairingRow, SensorReading } from "./types";

export type DataMode = "auto" | "live" | "snapshot" | "combined";
export type EffectiveMode = Exclude<DataMode, "auto">;

export const rollingExperimentHistoryHours = 72;
export const rollingExperimentHistoryMs = rollingExperimentHistoryHours * 60 * 60 * 1000;
export const rollingExperimentReadLimit = 50_000;
const ignoredDiagnosticPairingNames = new Set(["cwd-lowercaset", "720-1539"]);
const ignoredDiagnosticSensorKeys = new Set(["t", "d30gqn2d:t"]);
const ignoredDiagnosticValveKeys = new Set(["1539", "0x20:3", "d30gqn2d:0x20:3"]);
const ignoredDiagnosticSensorIds = new Set([720]);
const ignoredDiagnosticValveIds = new Set([1539]);

function normalizedDiagnosticText(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isIgnoredDiagnosticPairingName(value: unknown) {
  return ignoredDiagnosticPairingNames.has(normalizedDiagnosticText(value));
}

function isIgnoredDiagnosticSensorKey(value: unknown) {
  return ignoredDiagnosticSensorKeys.has(normalizedDiagnosticText(value));
}

function isIgnoredDiagnosticValveKey(value: unknown) {
  return ignoredDiagnosticValveKeys.has(normalizedDiagnosticText(value));
}

function isIgnoredDiagnosticNumber(value: unknown, ignored: Set<number>) {
  if (typeof value === "number") return ignored.has(value);
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return ignored.has(Number(value));
  }
  return false;
}

function isIgnoredDiagnosticPairing(pairing: Partial<PairingRow>) {
  const pairingIdentity = normalizedDiagnosticText(pairing.name);
  return (
    isIgnoredDiagnosticPairingName(pairing.name) ||
    isIgnoredDiagnosticNumber(pairing.source_sensor_id, ignoredDiagnosticSensorIds) ||
    (!pairingIdentity && isIgnoredDiagnosticSensorKey(pairing.sensor_key))
  );
}

export function visibleExperimentPairings(pairings: PairingRow[]) {
  return pairings.filter((pairing) => !isIgnoredDiagnosticPairing(pairing));
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Convert the controller's mirrored config into the portal's normalized shape.
 * device_config_state is the authoritative live configuration; public.pairings
 * is retained only as a legacy fallback because it can drift from the device.
 */
const pairingLabel = /^(?:[A-Za-z][A-Za-z0-9 _]*-)?Zone(\d+)-Pot(\d+)$/i;

/** "12-a" and "Q-41" carry their pot's number; "Sensor One" does not. */
function numberFromOwnName(name: string) {
  const match = /^(\d{1,3})-|-(\d{1,3})$/.exec(name);
  const pot = Number(match?.[1] ?? match?.[2] ?? 0);
  return pot >= 1 ? pot : null;
}

/** On a one-board machine a pot with no number in its name is its valve output. A confirmed valve map overrides this. */
function valveOutput(relayAddress: string, channel: string) {
  const output = Number(channel);
  return Number(relayAddress) === 0x20 && Number.isInteger(output) && output >= 1 ? output : null;
}

export function pairingsFromDeviceConfigState(
  pairings: unknown,
  groups: unknown,
): PairingRow[] {
  if (!Array.isArray(pairings)) return [];

  const groupNames = new Map<number, string>();
  if (Array.isArray(groups)) {
    for (const rawGroup of groups) {
      const group = recordValue(rawGroup);
      const id = finiteNumber(group?.id);
      const name = typeof group?.name === "string" ? group.name.trim() : "";
      if (id !== null && name) groupNames.set(id, name);
    }
  }

  // A pot may have its machine's own name, unless a Zone1-Pot01 name already has that pot.
  const labelledPots = new Set(pairings.map((raw) => Number(pairingLabel.exec(String(recordValue(raw)?.name ?? "").trim())?.[2])));
  const relayBoards = new Set(pairings.map((raw) => recordValue(recordValue(raw)?.Valve)?.relayAddress).filter(Boolean));
  const ownPot = (name: string, relayAddress: string, channel: string) => {
    const pot = numberFromOwnName(name) ?? (relayBoards.size === 1 ? valveOutput(relayAddress, channel) : null);
    return pot === null || labelledPots.has(pot) ? null : pot;
  };
  const normalized: PairingRow[] = [];
  for (const rawPairing of pairings) {
    const pairing = recordValue(rawPairing);
    if (!pairing) continue;

    const name = typeof pairing.name === "string" ? pairing.name.trim() : "";
    const label = pairingLabel.exec(name);
    const sensor = recordValue(pairing.Sensor);
    const valve = recordValue(pairing.Valve);
    const calibration = recordValue(pairing.Calibration);
    const sourceSensorId = finiteNumber(pairing.sensorId);
    const sourceValveId = finiteNumber(pairing.valveId);
    const sensorBoard = typeof sensor?.boardSerialId === "string" ? sensor.boardSerialId.trim() : "";
    const sensorAddress = typeof sensor?.address === "string" ? sensor.address.trim() : String(sensor?.address ?? "").trim();
    const relayAddress = typeof valve?.relayAddress === "string" ? valve.relayAddress.trim() : "";
    const valveAddress = typeof valve?.address === "string" ? valve.address.trim() : String(valve?.address ?? "").trim();
    const potNumber = label ? Number(label[2]) : ownPot(name, relayAddress, valveAddress);
    const zone = label ? Number(label[1]) : potNumber === null ? null : Math.ceil(potNumber / 25);
    const target = finiteNumber(pairing.WTCPercentLimit);
    const openTime = finiteNumber(pairing.ValveOpenTime);
    const interval = finiteNumber(pairing.MeasurementInterval);

    if (
      !name || zone === null || potNumber === null ||
      sourceSensorId === null || sourceValveId === null ||
      !sensorBoard || !sensorAddress || !relayAddress || !valveAddress ||
      target === null || openTime === null || interval === null
    ) continue;

    const groupId = finiteNumber(pairing.groupId);
    const groupName = groupId === null ? null : groupNames.get(groupId) ?? null;
    const calibrationName = typeof calibration?.name === "string" ? calibration.name.trim() : null;

    normalized.push({
      id: sourceSensorId,
      name,
      zone,
      pot_number: potNumber,
      group_name: groupName,
      source_sensor_id: sourceSensorId,
      sensor_key: `${sensorBoard}:${sensorAddress}`,
      source_valve_id: sourceValveId,
      valve_key: `${relayAddress}:${valveAddress}`,
      wtc_percent_limit: target,
      valve_open_time_ms: openTime,
      measurement_interval_ms: interval,
      calibration_name: calibrationName,
      calibration_id: finiteNumber(pairing.calibrationId),
    });
  }

  return normalized;
}

export function isIgnoredDiagnosticReading(reading: Partial<SensorReading>) {
  const pairingIdentity = normalizedDiagnosticText(reading.pairing_name);
  return (
    isIgnoredDiagnosticPairingName(reading.pairing_name) ||
    (!pairingIdentity && isIgnoredDiagnosticSensorKey(reading.sensor_key))
  );
}

export function isIgnoredDiagnosticValveEvent(event: {
  pairing_name?: unknown;
  pairing?: unknown;
  valve_key?: unknown;
  valve?: unknown;
  source_valve_id?: unknown;
}) {
  const pairingIdentity = normalizedDiagnosticText(event.pairing_name) ||
    normalizedDiagnosticText(event.pairing);
  return (
    isIgnoredDiagnosticPairingName(event.pairing_name) ||
    isIgnoredDiagnosticPairingName(event.pairing) ||
    (!pairingIdentity && (
      isIgnoredDiagnosticValveKey(event.valve_key) ||
      isIgnoredDiagnosticValveKey(event.valve) ||
      isIgnoredDiagnosticNumber(event.source_valve_id, ignoredDiagnosticValveIds)
    ))
  );
}

export function resolveEffectiveMode(mode: DataMode, hasLiveReadings: boolean): EffectiveMode {
  if (mode === "auto") return hasLiveReadings ? "live" : "snapshot";
  return mode;
}

function recordedAtMs(reading: SensorReading) {
  const value = Date.parse(reading.device_recorded_at);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

/** Newest first, de-duplicated by event ID (later input wins), capped at the read limit. */
export function dedupeReadings(readings: SensorReading[]) {
  const byKey = new Map<string, SensorReading>();
  for (const reading of readings) {
    if (isIgnoredDiagnosticReading(reading)) continue;
    byKey.set(reading.event_id || String(reading.id), reading);
  }

  // Parse each timestamp once; a comparator that parses dates costs O(n log n) parses
  // and ran on every realtime insert across up to 50,000 rows.
  const decorated = Array.from(byKey.values(), (reading) => ({ reading, at: recordedAtMs(reading) }));
  decorated.sort((a, b) => (b.at === a.at ? 0 : b.at > a.at ? 1 : -1));
  const limit = Math.min(decorated.length, rollingExperimentReadLimit);
  const result = new Array<SensorReading>(limit);
  for (let index = 0; index < limit; index += 1) result[index] = decorated[index].reading;
  return result;
}

export function mergeReadings(base: SensorReading[], incoming: SensorReading[]) {
  return dedupeReadings([...base, ...incoming]);
}

export function rollingExperimentHistoryStart(nowMs = Date.now()) {
  return new Date(nowMs - rollingExperimentHistoryMs).toISOString();
}

export function mergeRollingExperimentReadings(
  base: SensorReading[],
  incoming: SensorReading[],
  nowMs = Date.now(),
) {
  const cutoffMs = nowMs - rollingExperimentHistoryMs;
  const merged = mergeReadings(base, incoming);
  // Sorted newest first: everything after the first reading older than the window is older too.
  let end = merged.length;
  for (let index = 0; index < merged.length; index += 1) {
    if (!(recordedAtMs(merged[index]) >= cutoffMs)) {
      end = index;
      break;
    }
  }
  return end === merged.length ? merged : merged.slice(0, end);
}

export function booleanMarker(
  value: unknown,
  trueValue = 1,
  falseValue = 0,
): number | null {
  if (typeof value !== "boolean") return null;
  return value ? trueValue : falseValue;
}

export function sumKnownCounts(
  ...values: Array<number | null | undefined>
): number | null {
  if (values.some((value) => value == null || !Number.isFinite(value))) return null;
  return values.reduce<number>((total, value) => total + (value as number), 0);
}

type HealthEvidenceRecords = {
  snapshotStatus?: Record<string, unknown> | null;
  snapshotHealth?: Record<string, unknown> | null;
  runtimeStatus?: Record<string, unknown> | null;
  runtimeHealth?: Record<string, unknown> | null;
  runtimeFresh: boolean;
};

function nestedHealthRecord(
  value: Record<string, unknown> | null | undefined,
  key: string,
) {
  const nested = value?.[key];
  return nested && typeof nested === "object" && !Array.isArray(nested)
    ? nested as Record<string, unknown>
    : null;
}

function firstKnownHealthValue(
  sources: Array<Record<string, unknown> | null | undefined>,
  key: string,
) {
  for (const source of sources) {
    const value = source?.[key];
    if (value !== null && value !== undefined) return value;
  }
  return undefined;
}

export function healthEvidenceValue(
  records: HealthEvidenceRecords,
  key: string,
) {
  const snapshotOwner = nestedHealthRecord(records.snapshotHealth, "ownerStatus");
  const runtimeOwner = records.runtimeFresh
    ? nestedHealthRecord(records.runtimeHealth, "ownerStatus")
    : null;

  return firstKnownHealthValue([
    runtimeOwner,
    records.runtimeFresh ? records.runtimeHealth : null,
    records.runtimeFresh ? records.runtimeStatus : null,
    snapshotOwner,
    records.snapshotHealth,
    records.snapshotStatus,
  ], key);
}
