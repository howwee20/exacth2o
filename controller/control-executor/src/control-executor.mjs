import { controllerCommandTypes } from "./generated/platform-capabilities.mjs";
import { publishConfiguration } from "./device-config-push.mjs";

const VERSION = `exacth2o-control-executor/0.7.0${process.env.EXACTH2O_RELEASE ? `+${process.env.EXACTH2O_RELEASE}` : ""}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PULSE_CLOSE_WAIT_MS = 5_000;
const supportedCommandTypes = new Set(controllerCommandTypes);

export class IndeterminateMutationError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = "IndeterminateMutationError";
  }
}

class LeaseLostError extends Error {
  constructor(message) {
    super(message);
    this.name = "LeaseLostError";
  }
}

export function stripTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

export function retryDelayMs(consecutiveFailures, baseMs, maxMs) {
  const exponent = Math.max(0, Math.min(10, Number(consecutiveFailures) - 1));
  return Math.min(maxMs, baseMs * (2 ** exponent));
}

function boolEnv(value, defaultValue) {
  if (value === undefined || value === null || value === "") return defaultValue;
  return !["0", "false", "no"].includes(String(value).trim().toLowerCase());
}

function explicitlyEnabledEnv(value) {
  return ["1", "true", "yes"].includes(String(value || "").trim().toLowerCase());
}

function numberEnv(value, defaultValue, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return defaultValue;
  return Math.min(max, Math.max(min, parsed));
}

export function getConfig(env = process.env) {
  return {
    localApiBase: stripTrailingSlash(env.EXACTH2O_LOCAL_API_BASE || env.CONTROL_BRIDGE_API_BASE || "http://api_svc:8888/v1"),
    supabaseUrl: stripTrailingSlash(env.SUPABASE_URL || env.VITE_SUPABASE_URL || ""),
    supabaseAnonKey: env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || "",
    deviceToken: env.EXACTH2O_DEVICE_TOKEN || "",
    ingestToken: env.EXACTH2O_INGEST_TOKEN || "",
    allowedCommandTypes: String(env.EXACTH2O_ALLOWED_COMMAND_TYPES || "").split(",").map(v => v.trim()).filter(Boolean),
    deviceHealthUrl: env.EXACTH2O_DEVICE_HEALTH_URL || "",
    projectId: env.EXACTH2O_PROJECT_ID || env.CONTROL_BRIDGE_PROJECT_ID || "",
    deviceId: env.EXACTH2O_DEVICE_ID || env.CONTROL_BRIDGE_DEVICE_ID || "",
    controllerCommandSecret: env.EXACTH2O_CONTROLLER_COMMAND_SECRET || "",
    syncOwnerHealthUrl: stripTrailingSlash(
      env.EXACTH2O_SYNC_OWNER_HEALTH_URL ||
        (env.SUPABASE_URL ? `${stripTrailingSlash(env.SUPABASE_URL)}/functions/v1/sync-owner-health` : ""),
    ),
    syncOwnerHealthSecret: env.SYNC_OWNER_HEALTH_SECRET || env.EXACTH2O_SYNC_OWNER_HEALTH_SECRET || "",
    pollMs: numberEnv(env.EXACTH2O_CONTROL_EXECUTOR_POLL_MS || env.CONTROL_BRIDGE_POLL_INTERVAL_MS, 5000, 1000, 60000),
    localApiTimeoutMs: numberEnv(env.EXACTH2O_LOCAL_API_TIMEOUT_MS, 10_000, 1000, 60_000),
    supabaseRpcTimeoutMs: numberEnv(env.EXACTH2O_SUPABASE_RPC_TIMEOUT_MS, 15_000, 1000, 60_000),
    pollRetryMaxMs: numberEnv(env.EXACTH2O_CONTROL_EXECUTOR_RETRY_MAX_MS, 60_000, 5000, 15 * 60_000),
    commandLeaseRenewMs: numberEnv(env.EXACTH2O_COMMAND_LEASE_RENEW_MS, 30_000, 10_000, 60_000),
    readinessReportMs: numberEnv(env.EXACTH2O_READINESS_REPORT_MS, 30_000, 5000, 5 * 60_000),
    dryRun: boolEnv(env.EXACTH2O_CONTROL_EXECUTOR_DRY_RUN, true),
    manualWaterEnabled: explicitlyEnabledEnv(env.EXACTH2O_MANUAL_WATER_ENABLED),
    manualWaterMaxSeconds: numberEnv(
      env.EXACTH2O_MANUAL_WATER_MAX_SECONDS || env.CONTROL_BRIDGE_MANUAL_WATER_MAX_SECONDS,
      60,
      1,
      60,
    ),
    manualWaterMaxValveSeconds: numberEnv(env.EXACTH2O_MANUAL_WATER_MAX_VALVE_SECONDS, 120, 1, 120),
    manualWaterPulsePath: env.EXACTH2O_MANUAL_WATER_PULSE_PATH || "/valves/pulse",
    stateSyncMs: numberEnv(env.EXACTH2O_STATE_SYNC_MS, 120_000, 60_000, 15 * 60_000),
    stateSyncTimeoutMs: numberEnv(env.EXACTH2O_STATE_SYNC_TIMEOUT_MS, 30_000, 5000, 60_000),
    runOnce: boolEnv(env.EXACTH2O_RUN_ONCE, false),
  };
}

export function assertRuntimeConfig(config) {
  const missing = [];
  if (!config.supabaseUrl) missing.push("SUPABASE_URL");
  if (!config.supabaseAnonKey) missing.push("SUPABASE_ANON_KEY");
  if (!config.deviceToken) missing.push("EXACTH2O_DEVICE_TOKEN");
  // Every machine reports the same way: it sends its configuration and current address itself
  // (EXACTH2O_INGEST_TOKEN), and asks the server to read its full health (SYNC_OWNER_HEALTH_SECRET).
  if (!config.dryRun) {
    if (!config.projectId) missing.push("EXACTH2O_PROJECT_ID");
    if (!config.deviceId) missing.push("EXACTH2O_DEVICE_ID");
    if (!config.controllerCommandSecret) missing.push("EXACTH2O_CONTROLLER_COMMAND_SECRET");
    if (!config.syncOwnerHealthUrl) missing.push("EXACTH2O_SYNC_OWNER_HEALTH_URL");
    if (!config.syncOwnerHealthSecret) missing.push("SYNC_OWNER_HEALTH_SECRET");
  }
  if (config.manualWaterEnabled && !config.controllerCommandSecret) {
    missing.push("EXACTH2O_CONTROLLER_COMMAND_SECRET");
  }
  if (missing.length > 0) {
    throw new Error(`Missing required env: ${missing.join(", ")}`);
  }
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== "");
}

function normalizeKey(value) {
  return String(value || "").trim().toLowerCase();
}

function ensureObject(value, label) {
  if (!isObject(value)) throw new Error(`${label} must be an object`);
  return value;
}

async function readJson(response, context) {
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch (error) {
      if (response.ok) throw error;
      body = text;
    }
  }
  if (!response.ok) {
    const message = body?.message || body?.error || text || response.statusText;
    const responseError = new Error(`${context} failed: ${response.status} ${message}`);
    responseError.code = "HTTP_ERROR";
    responseError.status = response.status;
    if (response.status === 409 && body?.admission?.code === "automatic_busy_before_open") {
      responseError.admission = body.admission;
    }
    throw responseError;
  }
  return body;
}

export async function fetchJsonWithTimeout(fetchImpl, url, options, timeoutMs, context) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
    return await readJson(response, context);
  } catch (error) {
    if (controller.signal.aborted) {
      const timeoutError = new Error(`${context} timed out after ${timeoutMs}ms`);
      timeoutError.code = "REQUEST_TIMEOUT";
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export function createApiClient(localApiBase, fetchImpl = globalThis.fetch, timeoutMs = 10_000, controllerCommandSecret = "") {
  async function request(method, path, body) {
    const context = `${method} ${path}`;
    try {
      return await fetchJsonWithTimeout(
        fetchImpl,
        `${localApiBase}${path}`,
        {
          method,
          headers: {
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            ...(controllerCommandSecret ? { "x-exacth2o-controller-secret": controllerCommandSecret } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        timeoutMs,
        context,
      );
    } catch (error) {
      const indeterminateMutation = method !== "GET" && (
        error?.code === "REQUEST_TIMEOUT" ||
        error?.code !== "HTTP_ERROR" ||
        Number(error?.status) >= 500
      );
      if (indeterminateMutation) {
        throw new IndeterminateMutationError(
          `${context} did not return a definite rejection; controller outcome is unknown and must be reconciled`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  return {
    get: (path) => request("GET", path),
    post: (path, body) => request("POST", path, body),
    put: (path, body) => request("PUT", path, body),
    delete: (path) => request("DELETE", path),
  };
}

export function createSupabaseRpcClient(config, fetchImpl = globalThis.fetch) {
  async function rpc(name, body) {
    const context = `RPC ${name}`;
    return fetchJsonWithTimeout(
      fetchImpl,
      `${config.supabaseUrl}/rest/v1/rpc/${name}`,
      {
        method: "POST",
        headers: {
          apikey: config.supabaseAnonKey,
          authorization: `Bearer ${config.supabaseAnonKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
      config.supabaseRpcTimeoutMs,
      context,
    );
  }

  return {
    async claim() {
      const rows = await rpc("device_claim_control_command", {
        device_token: config.deviceToken,
        executor_version: VERSION,
      });
      return Array.isArray(rows) ? rows[0] || null : rows || null;
    },
    async complete(commandId, finalStatus, result, error) {
      return rpc("device_complete_control_command", {
        device_token: config.deviceToken,
        command_id: commandId,
        final_status: finalStatus,
        command_result: result || {},
        command_error: error || null,
      });
    },
    async renew(commandId) {
      const renewed = await rpc("device_renew_control_command_lease", {
        device_token: config.deviceToken,
        command_id: commandId,
      });
      if (renewed !== true) throw new Error("Command lease is no longer renewable");
      return true;
    },
    async quarantine(commandId, reason) {
      return rpc("device_quarantine_control_command", {
        device_token: config.deviceToken,
        command_id: commandId,
        quarantine_reason: reason,
      });
    },
    async reportStatus(status) {
      return rpc("device_report_control_executor_status", {
        device_token: config.deviceToken,
        executor_version: VERSION,
        executor_dry_run: config.dryRun,
        executor_manual_water_enabled: config.manualWaterEnabled,
        executor_sync_ready: Boolean(
          config.projectId &&
          config.deviceId &&
          config.controllerCommandSecret &&
          config.syncOwnerHealthUrl && config.syncOwnerHealthSecret
        ),
        executor_local_api_reachable: status.localApiReachable,
        executor_controller_state: status.controllerState,
        executor_last_error: status.lastError,
      });
    },
  };
}

export async function reportControllerReadiness({ rpc, api }) {
  let localApiReachable = false;
  let controllerState = null;
  let lastError = null;
  try {
    const system = await api.get("/system");
    localApiReachable = true;
    const normalizedState = String(system?.state || "").trim().toUpperCase();
    controllerState = normalizedState === "RUNNING" || normalizedState === "STOPPED"
      ? normalizedState
      : null;
  } catch (error) {
    lastError = String(error?.message || error || "Local controller API check failed").slice(0, 500);
  }
  await rpc.reportStatus({
    localApiReachable,
    controllerState,
    lastError,
  });
  return { localApiReachable, controllerState, lastError };
}

async function loadControllerIndex(api) {
  const [pairings, sensors, valves, groups, calibrations] = await Promise.all([
    api.get("/pairings"),
    api.get("/sensors"),
    api.get("/valves"),
    api.get("/groups"),
    api.get("/calibrations"),
  ]);

  return {
    pairings: asArray(pairings),
    sensors: asArray(sensors),
    valves: asArray(valves),
    groups: asArray(groups),
    calibrations: asArray(calibrations),
  };
}

async function requireStopped(api, action) {
  const system = await api.get("/system");
  const state = system?.state || system?.systemState || system?.Status || "";
  if (String(state).toUpperCase() !== "STOPPED") {
    throw new Error(`${action} requires controller state STOPPED; current state is ${state || "unknown"}`);
  }
  return system;
}

function pairName(pairing) {
  return firstDefined(pairing?.name, pairing?.Name, pairing?.pairingName, pairing?.sensor?.name);
}

function sensorKeys(sensor) {
  return [
    sensor?.key,
    sensor?.id,
    sensor?.Id,
    sensor?.name,
    sensor?.Name,
    `${firstDefined(sensor?.boardSerialId, sensor?.BoardSerialId, "")}:${firstDefined(sensor?.address, sensor?.Address, "")}`,
  ].map(normalizeKey).filter(Boolean);
}

function valveKeys(valve) {
  return [
    valve?.key,
    valve?.id,
    valve?.Id,
    valve?.name,
    valve?.Name,
    `${firstDefined(valve?.relayAddress, valve?.RelayAddress, "")}:${firstDefined(valve?.address, valve?.Address, "")}`,
  ].map(normalizeKey).filter(Boolean);
}

function itemId(item) {
  return firstDefined(item?.id, item?.Id);
}

function sameId(a, b) {
  const left = firstDefined(a);
  const right = firstDefined(b);
  return left !== undefined && right !== undefined && String(left) === String(right);
}

function findByName(items, wanted, label, nameFn = (item) => firstDefined(item?.name, item?.Name, item?.id)) {
  const target = normalizeKey(wanted);
  const match = items.find((item) => normalizeKey(nameFn(item)) === target);
  if (!match) throw new Error(`${label} not found: ${wanted}`);
  return match;
}

function resolvePairing(index, name) {
  const target = normalizeKey(name);
  const matches = index.pairings.filter((item) => normalizeKey(pairName(item)) === target);
  if (matches.length === 0) throw new Error(`Pairing not found: ${name}`);
  if (matches.length > 1) throw new Error(`Pairing name is ambiguous: ${name}`);
  return matches[0];
}

function resolveSensor(index, key) {
  // SDI-12 addresses are case-sensitive ("p" and "P" are different probes on one
  // board), so an exact board:address match always wins over the loose lookup.
  const exactKey = String(key || "").trim();
  const exact = index.sensors.find((sensor) =>
    `${firstDefined(sensor?.boardSerialId, sensor?.BoardSerialId, "")}:${firstDefined(sensor?.address, sensor?.Address, "")}` === exactKey);
  if (exact) return exact;
  const target = normalizeKey(key);
  const match = index.sensors.find((sensor) => sensorKeys(sensor).includes(target));
  if (!match) throw new Error(`Sensor not found: ${key}`);
  return match;
}

function resolveValve(index, key) {
  const target = normalizeKey(key);
  const match = index.valves.find((valve) => valveKeys(valve).includes(target));
  if (!match) throw new Error(`Valve not found: ${key}`);
  return match;
}

function resolvePairingValve(index, pairing) {
  const nestedValve = pairing?.valve || pairing?.Valve;
  if (nestedValve && firstDefined(nestedValve.address, nestedValve.Address) !== undefined) return nestedValve;

  const valveId = firstDefined(pairing?.valveId, pairing?.ValveId, nestedValve?.id, nestedValve?.Id);
  const valve = index.valves.find((candidate) => sameId(itemId(candidate), valveId));
  if (!valve) throw new Error(`Valve not found for pairing: ${pairName(pairing) || "unknown"}`);
  return valve;
}

function resolveGroup(index, name) {
  return findByName(index.groups, name, "Group");
}

function resolveCalibration(index, name) {
  return findByName(index.calibrations, name, "Calibration");
}

function pairingIds(pairing) {
  const sensorId = firstDefined(pairing.sensorId, pairing.SensorId, pairing.sensor?.id, pairing.sensor?.Id);
  const valveId = firstDefined(pairing.valveId, pairing.ValveId, pairing.valve?.id, pairing.valve?.Id);
  if (sensorId === undefined || valveId === undefined) {
    throw new Error(`Pairing is missing sensor/valve ids: ${pairName(pairing) || "unknown"}`);
  }
  return { sensorId, valveId };
}

function localPairingPatch(payload) {
  const patch = {};
  if ("target_vwc" in payload) patch.WTCPercentLimit = payload.target_vwc;
  if ("disable_watering" in payload && payload.disable_watering === true) patch.WTCPercentLimit = -999999;
  if ("open_time_seconds" in payload) patch.ValveOpenTime = Math.round(Number(payload.open_time_seconds) * 1000);
  if ("measurement_interval_seconds" in payload) {
    patch.MeasurementInterval = Math.round(Number(payload.measurement_interval_seconds) * 1000);
  }
  return patch;
}

function valveOperationBody(valve, operation) {
  const address = firstDefined(valve.address, valve.Address);
  const relayAddress = firstDefined(valve.relayAddress, valve.RelayAddress);
  if (address === undefined || relayAddress === undefined) {
    throw new Error(`Valve is missing address/relayAddress: ${firstDefined(valve.name, valve.id, "unknown")}`);
  }
  return { address, relayAddress, operation };
}

function valveIdentity(valve) {
  const body = valveOperationBody(valve, "IDENTITY");
  return `${body.relayAddress}:${body.address}`;
}

function resolveManualWaterValves(index, payload) {
  const valves = [];
  for (const name of asArray(payload.pairing_names)) {
    valves.push(resolvePairingValve(index, resolvePairing(index, name)));
  }
  for (const key of asArray(payload.valve_keys || payload.valves)) {
    valves.push(resolveValve(index, key));
  }

  const deduped = [];
  const seen = new Set();
  for (const valve of valves) {
    const identity = valveIdentity(valve);
    if (seen.has(identity)) continue;
    seen.add(identity);
    deduped.push(valve);
  }
  return deduped;
}

async function pulseValve(api, valve, durationSeconds, pulsePath, dryRun, commandId) {
  const identity = valveOperationBody(valve, "PULSE");
  const body = {
    address: identity.address,
    relayAddress: identity.relayAddress,
    durationMilliseconds: Math.round(durationSeconds * 1000),
    commandId,
    pulseId: `${commandId}:${identity.relayAddress}:${identity.address}`,
  };
  if (dryRun) return { dryRun: true, body };
  try {
    return await api.post(pulsePath, body);
  } catch (error) {
    const a = error?.admission;
    // Pass on a definite, bound refusal only. Never issue a second POST here.
    if (error?.code === "HTTP_ERROR" && error.status === 409 &&
        a?.code === "automatic_busy_before_open" && a.commandId === commandId &&
        a.pulseId === body.pulseId && a.address === Number(body.address) &&
        a.relayAddress === Number(body.relayAddress) && a.durationMilliseconds === body.durationMilliseconds) {
      error.refusedPulse = a;
    }
    throw error;
  }
}

function boardAddress(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim().startsWith("0x")) return Number.parseInt(value, 16);
  if (typeof value === "string") return Number.parseInt(value, 10);
  return value;
}

function calibrationPayload(payload) {
  const points = Array.isArray(payload.points) ? payload.points : [];
  const coefficients = payload.function_text || payload.polynomial_coefficients || payload.coefficients || "";
  return {
    name: payload.name,
    polynomialCoefficientsCommaDelimited: String(coefficients),
    readingsJSONString: JSON.stringify(points),
  };
}

function resolveRemapChanges(index, payload) {
  const raw = asArray(payload.changes);
  if (raw.length === 0) throw new Error("remap_pairing_valves requires changes");
  return raw.map((change) => {
    const pairing = resolvePairing(index, change.pairing_name);
    const ids = pairingIds(pairing);
    const sensor = resolveSensor(index, change.sensor_key);
    if (!sameId(itemId(sensor), ids.sensorId)) {
      throw new Error(`Configuration changed: ${change.pairing_name} is no longer on sensor ${change.sensor_key}`);
    }
    const fromValve = resolveValve(index, change.from_valve_key);
    if (!sameId(itemId(fromValve), ids.valveId)) {
      throw new Error(`Configuration changed: ${change.pairing_name} is no longer on valve ${change.from_valve_key}`);
    }
    const toValve = resolveValve(index, change.to_valve_key);
    return {
      pairingName: pairName(pairing),
      sensorKey: change.sensor_key,
      fromValveKey: change.from_valve_key,
      toValveKey: change.to_valve_key,
      sensorId: Number(ids.sensorId),
      fromValveId: Number(ids.valveId),
      toValveId: Number(itemId(toValve)),
      before: pairing,
    };
  });
}

function pairingOn(index, sensorId, valveId) {
  return index.pairings.find((item) => {
    try {
      const ids = pairingIds(item);
      return sameId(ids.sensorId, sensorId) && sameId(ids.valveId, valveId);
    } catch {
      return false;
    }
  });
}

function classifyRemap(index, changes) {
  const moved = changes.filter((change) => pairingOn(index, change.sensorId, change.toValveId)).length;
  const original = changes.filter((change) => pairingOn(index, change.sensorId, change.fromValveId)).length;
  if (moved === changes.length && original === 0) return "applied";
  if (original === changes.length && moved === 0) return "not_applied";
  return "unknown";
}

const carriedFields = [
  ["name", (item) => pairName(item)],
  ["group", (item) => firstDefined(item?.groupId, item?.GroupId, item?.group?.id)],
  ["target", (item) => firstDefined(item?.WTCPercentLimit, item?.wtcPercentLimit)],
  ["pulse", (item) => firstDefined(item?.ValveOpenTime, item?.valveOpenTime)],
  ["interval", (item) => firstDefined(item?.MeasurementInterval, item?.measurementInterval)],
  ["calibration", (item) => firstDefined(item?.calibrationId, item?.CalibrationId, item?.calibration?.id)],
];

function verifyRemap(index, changes) {
  const problems = [];
  for (const change of changes) {
    const after = pairingOn(index, change.sensorId, change.toValveId);
    if (!after) {
      problems.push(`${change.pairingName} is not on valve ${change.toValveKey}`);
      continue;
    }
    if (pairingOn(index, change.sensorId, change.fromValveId)) problems.push(`${change.pairingName} is still also on valve ${change.fromValveKey}`);
    for (const [label, read] of carriedFields) {
      if (String(read(after) ?? "") !== String(read(change.before) ?? "")) problems.push(`${change.pairingName} ${label} changed`);
    }
  }
  return problems;
}

function boundedInteger(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${label} must be an integer from ${min} to ${max}`);
  return value;
}

function resolveSettingsEntries(index, payload) {
  const raw = asArray(payload.pairings);
  if (raw.length === 0) throw new Error("restore_pairing_settings requires pairings");
  return raw.map((entry) => {
    const pairing = resolvePairing(index, entry.pairing_name);
    const ids = pairingIds(pairing);
    if (entry.sensor_key && !sameId(itemId(resolveSensor(index, entry.sensor_key)), ids.sensorId)) {
      throw new Error(`Configuration changed: ${entry.pairing_name} is no longer on sensor ${entry.sensor_key}`);
    }
    if (entry.valve_key && !sameId(itemId(resolveValve(index, entry.valve_key)), ids.valveId)) {
      throw new Error(`Configuration changed: ${entry.pairing_name} is no longer on valve ${entry.valve_key}`);
    }
    const disabled = entry.target_vwc === null || entry.target_vwc === undefined || entry.disable_watering === true;
    const target = disabled ? -999999 : Number(entry.target_vwc);
    if (!disabled && !(Number.isFinite(target) && target >= 0 && target <= 100)) throw new Error(`${entry.pairing_name}: target must be 0-100`);
    return {
      pairingName: pairName(pairing),
      sensorId: Number(ids.sensorId),
      valveId: Number(ids.valveId),
      WTCPercentLimit: Math.round(target),
      ValveOpenTime: boundedInteger(entry.valve_open_time_ms, 0, 120000, `${entry.pairing_name} pulse length`),
      MeasurementInterval: boundedInteger(entry.measurement_interval_ms, 30000, 3600000, `${entry.pairing_name} interval`),
    };
  });
}

function verifySettings(index, entries) {
  const problems = [];
  for (const entry of entries) {
    const after = pairingOn(index, entry.sensorId, entry.valveId);
    if (!after) {
      problems.push(`${entry.pairingName} is missing`);
      continue;
    }
    if (Number(firstDefined(after.WTCPercentLimit, after.wtcPercentLimit)) !== entry.WTCPercentLimit) problems.push(`${entry.pairingName} target`);
    if (Number(firstDefined(after.ValveOpenTime, after.valveOpenTime)) !== entry.ValveOpenTime) problems.push(`${entry.pairingName} pulse length`);
    if (Number(firstDefined(after.MeasurementInterval, after.measurementInterval)) !== entry.MeasurementInterval) problems.push(`${entry.pairingName} interval`);
  }
  return problems;
}

// Reviewed study setup can only add an unused sensor/outlet with watering
// disabled or change settings for named, unchanged pairs. No controller Stop.
async function applyRunningStudy(command, options) {
  const { api, dryRun } = options;
  const p = command.payload;
  if (String((await api.get("/system"))?.state).toLowerCase() !== "running") throw Error("Study setup needs a running controller");
  const index = await loadControllerIndex(api);
  const install = command.command_type === "create_pairing";
  const bindings = install ? [p] : asArray(p.study_bindings);
  if (!bindings.length || p.group_name || (!install && bindings.length !== p.pairing_names?.length)) throw Error("Incomplete study assignment");
  const calibrationId = install ? Number(itemId(resolveCalibration(index, p.calibration_name))) : null;
  const entries = bindings.map((binding, n) => {
    const sensors = index.sensors.filter(s => s.boardSerialId + ":" + s.address === binding.sensor_key);
    const valves = index.valves.filter(v => v.relayAddress + ":" + v.address === binding.valve_key);
    if (sensors.length !== 1 || valves.length !== 1) throw Error("Study sensor or outlet changed");
    const sensorId = Number(itemId(sensors[0])), valveId = Number(itemId(valves[0]));
    const patch = localPairingPatch(p);
    if (install) {
      if (!p.name || p.disable_watering !== true || !calibrationId || index.pairings.some(row =>
        normalizeKey(pairName(row)) === normalizeKey(p.name) ||
        Number(row.sensorId) === sensorId || Number(row.valveId) === valveId)) throw Error("New pairing must be free and disabled");
    } else {
      const row = resolvePairing(index, p.pairing_names[n]);
      if (pairName(row) !== binding.name || Number(row.sensorId) !== sensorId || Number(row.valveId) !== valveId ||
          (row.Calibration?.name ?? null) !== binding.calibration_name) throw Error("Study pairing changed");
      if (p.disable_watering === true) patch.ValveOpenTime = Number(row.ValveOpenTime);
    }
    return { pairingName: binding.name, sensorId, valveId, ...patch };
  });
  const body = { mode: install ? "install" : "settings", pairings: entries, ...(install ? { calibrationId } : {}) };
  if (dryRun) return { dryRun, action: "study_setup", body };
  const reply = await api.post("/study-pairings", body);
  const after = await loadControllerIndex(api);
  if (reply?.ok !== true || reply.applied !== entries.length || verifySettings(after,entries).length ||
      entries.some(entry => {
        const saved = pairingOn(after, entry.sensorId, entry.valveId);
        return !saved || pairName(saved) !== entry.pairingName || (install && Number(saved.calibrationId) !== calibrationId);
      }) || String((await api.get("/system"))?.state).toLowerCase() !== "running") {
    throw new IndeterminateMutationError("Running study setup could not be verified");
  }
  return { dryRun:false, action:"study_setup", applied:entries.length, controller:"running" };
}

export async function executeCommand(command, options) {
  const api = options.api;
  const dryRun = options.dryRun;
  const manualWaterMaxSeconds = options.manualWaterMaxSeconds;
  const payload = ensureObject(command.payload || {}, "payload");

  if (!supportedCommandTypes.has(command.command_type)) {
    throw new Error(`Unsupported command type: ${command.command_type}`);
  }

  if (command.command_type === "export_data") {
    return { skipped: true, reason: "export_data is handled by the portal download path" };
  }

  if (payload.live_study === true && ["create_pairing", "bulk_update_pairings"].includes(command.command_type)) {
    return applyRunningStudy(command, options);
  }

  if (command.command_type === "update_pairing") {
    await requireStopped(api, "update_pairing");
    const index = await loadControllerIndex(api);
    const pairing = resolvePairing(index, payload.pairing_name);
    const ids = pairingIds(pairing);
    const patch = localPairingPatch(payload);
    if (payload.new_name) {
      const duplicate = index.pairings.find((candidate) => {
        const candidateIds = pairingIds(candidate);
        return (
          normalizeKey(pairName(candidate)) === normalizeKey(payload.new_name) &&
          !(sameId(candidateIds.sensorId, ids.sensorId) && sameId(candidateIds.valveId, ids.valveId))
        );
      });
      if (duplicate) throw new Error(`Pairing name already exists: ${payload.new_name}`);
      patch.name = payload.new_name;
    }
    if (payload.group_name) patch.groupId = itemId(resolveGroup(index, payload.group_name));
    if (dryRun) return { dryRun, action: "update_pairing", ids, patch };
    return api.put(`/pairings/${encodeURIComponent(ids.sensorId)}/${encodeURIComponent(ids.valveId)}`, patch);
  }

  if (command.command_type === "bulk_update_pairings") {
    await requireStopped(api, "bulk_update_pairings");
    const index = await loadControllerIndex(api);
    const patch = localPairingPatch(payload);
    if (payload.group_name) patch.groupId = itemId(resolveGroup(index, payload.group_name));
    const results = [];
    for (const name of payload.pairing_names || []) {
      const ids = pairingIds(resolvePairing(index, name));
      results.push({ name, ids, patch });
      if (!dryRun) {
        await api.put(`/pairings/${encodeURIComponent(ids.sensorId)}/${encodeURIComponent(ids.valveId)}`, patch);
      }
    }
    return { dryRun, action: "bulk_update_pairings", results };
  }

  if (command.command_type === "create_pairing") {
    await requireStopped(api, "create_pairing");
    const index = await loadControllerIndex(api);
    const sensor = resolveSensor(index, payload.sensor_key);
    const valve = resolveValve(index, payload.valve_key);
    if (index.pairings.some((item) => normalizeKey(pairName(item)) === normalizeKey(payload.name))) {
      throw new Error(`Pairing name already exists: ${payload.name}`);
    }
    const group = payload.group_name ? resolveGroup(index, payload.group_name) : null;
    const body = {
      name: payload.name,
      sensorId: firstDefined(sensor.id, sensor.Id),
      valveId: firstDefined(valve.id, valve.Id),
      groupId: firstDefined(group?.id, group?.Id, null),
      ...localPairingPatch(payload),
    };
    if (dryRun) return { dryRun, action: "create_pairing", body };
    return api.post("/pairings", body);
  }

  if (command.command_type === "delete_pairing") {
    await requireStopped(api, "delete_pairing");
    const index = await loadControllerIndex(api);
    const ids = pairingIds(resolvePairing(index, payload.pairing_name));
    if (dryRun) return { dryRun, action: "delete_pairing", ids };
    return api.delete(`/pairings/${encodeURIComponent(ids.sensorId)}/${encodeURIComponent(ids.valveId)}`);
  }

  if (command.command_type === "create_group") {
    await requireStopped(api, "create_group");
    const body = {
      name: payload.group_name,
      type: payload.group_type === "none" ? "" : payload.group_type,
    };
    if (dryRun) return { dryRun, action: "create_group", body };
    return api.post("/groups", body);
  }

  if (command.command_type === "remove_group") {
    await requireStopped(api, "remove_group");
    const index = await loadControllerIndex(api);
    const group = resolveGroup(index, payload.group_name);
    const groupId = firstDefined(group.id, group.Id);
    if (dryRun) return { dryRun, action: "remove_group", groupId };
    return api.delete(`/groups/${encodeURIComponent(groupId)}`);
  }

  if (command.command_type === "create_calibration") {
    await requireStopped(api, "create_calibration");
    const body = calibrationPayload(payload);
    if (dryRun) return { dryRun, action: "create_calibration", body };
    return api.post("/calibrations", body);
  }

  if (command.command_type === "delete_calibration") {
    await requireStopped(api, "delete_calibration");
    const index = await loadControllerIndex(api);
    const calibration = resolveCalibration(index, payload.calibration_name);
    const calibrationId = firstDefined(calibration.id, calibration.Id);
    if (dryRun) return { dryRun, action: "delete_calibration", calibrationId };
    return api.delete(`/calibrations/${encodeURIComponent(calibrationId)}`);
  }

  if (command.command_type === "apply_calibration") {
    await requireStopped(api, "apply_calibration");
    const index = await loadControllerIndex(api);
    const calibration = resolveCalibration(index, payload.calibration_name);
    const calibrationId = firstDefined(calibration.id, calibration.Id);
    const results = [];
    for (const name of payload.pairing_names || []) {
      const ids = pairingIds(resolvePairing(index, name));
      const patch = { calibrationId };
      results.push({ name, ids, patch });
      if (!dryRun) {
        await api.put(`/pairings/${encodeURIComponent(ids.sensorId)}/${encodeURIComponent(ids.valveId)}`, patch);
      }
    }
    return { dryRun, action: "apply_calibration", results };
  }

  if (command.command_type === "remap_pairing_valves") {
    await requireStopped(api, "remap_pairing_valves");
    const index = await loadControllerIndex(api);
    const changes = resolveRemapChanges(index, payload);
    if (dryRun) return { dryRun, action: "remap_pairing_valves", changes };
    let applied;
    try {
      applied = await api.post("/pairings/remap", {
        remapId: String(payload.remap_id || command.id || "").slice(0, 120),
        changes: changes.map(({ pairingName, sensorId, fromValveId, toValveId }) => ({ pairingName, sensorId, fromValveId, toValveId })),
      });
    } catch (error) {
      if (!(error instanceof IndeterminateMutationError)) throw error;
      // The remap is a single controller transaction. Read back to learn whether it
      // committed before deciding the outcome is unknown.
      const outcome = classifyRemap(await loadControllerIndex(api), changes);
      if (outcome === "applied") applied = { recoveredByReadback: true };
      else if (outcome === "not_applied") throw new Error("remap_pairing_valves did not apply (confirmed by controller readback)");
      else throw error;
    }
    const after = await loadControllerIndex(api);
    const mismatches = verifyRemap(after, changes);
    if (mismatches.length) {
      throw new IndeterminateMutationError(`remap readback mismatch: ${mismatches.slice(0, 5).join("; ")}`);
    }
    return { dryRun, action: "remap_pairing_valves", applied: changes.length, controller: applied, readback: changes.map(({ pairingName, sensorKey, toValveKey }) => ({ pairingName, sensorKey, valveKey: toValveKey })) };
  }

  if (command.command_type === "restore_pairing_settings") {
    await requireStopped(api, "restore_pairing_settings");
    const index = await loadControllerIndex(api);
    const entries = resolveSettingsEntries(index, payload);
    if (dryRun) return { dryRun, action: "restore_pairing_settings", entries };
    const applied = await api.post("/pairings/settings", { pairings: entries.map(({ pairingName, sensorId, valveId, WTCPercentLimit, ValveOpenTime, MeasurementInterval }) => ({ pairingName, sensorId, valveId, WTCPercentLimit, ValveOpenTime, MeasurementInterval })) });
    const after = await loadControllerIndex(api);
    const mismatches = verifySettings(after, entries);
    if (mismatches.length) {
      throw new IndeterminateMutationError(`settings readback mismatch: ${mismatches.slice(0, 5).join("; ")}`);
    }
    return { dryRun, action: "restore_pairing_settings", applied: entries.length, controller: applied };
  }

  if (command.command_type === "manual_water") {
    const durationSeconds = Number(payload.duration_seconds || payload.seconds || 0);
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      throw new Error("manual_water requires a positive duration_seconds");
    }
    if (durationSeconds > manualWaterMaxSeconds) {
      throw new Error(`manual_water duration ${durationSeconds}s exceeds max ${manualWaterMaxSeconds}s`);
    }
    if (!dryRun && options.manualWaterEnabled !== true) {
      throw new Error("manual_water is disabled until the controller timed-pulse bench protocol is approved");
    }

    const index = await loadControllerIndex(api);
    const valves = resolveManualWaterValves(index, payload);
    if (valves.length === 0) throw new Error("manual_water requires at least one pairing_name or valve");
    const totalValveSeconds = durationSeconds * valves.length;
    const maxValveSeconds = options.manualWaterMaxValveSeconds ?? 120;
    if (totalValveSeconds > maxValveSeconds) {
      throw new Error(`manual_water budget ${totalValveSeconds} valve-seconds exceeds max ${maxValveSeconds}`);
    }

    const pulsePath = options.manualWaterPulsePath || "/valves/pulse";
    const pulseCommandId = command.id || (dryRun ? "dry-run" : null);
    if (!pulseCommandId) throw new Error("manual_water requires a command id for idempotent timed pulses");
    const pulses = [];
    for (const valve of valves) {
      pulses.push(await pulseValve(api, valve, durationSeconds, pulsePath, dryRun, pulseCommandId));
      if (!dryRun) await sleep(durationSeconds * 1000);
    }
    // Report what the controller recorded for each pulse: an operator taking manual
    // control ends a timed pulse early, and that must not read as a complete pulse.
    const interruptions = [];
    if (!dryRun) {
      for (const pulse of pulses) {
        const pulseId = pulse?.pulseId;
        if (!pulseId) {
          interruptions.push({ interruptedBy: "missing_pulse_id" });
          continue;
        }
        try {
          // The controller's own timer closes the valve at about this moment. A valve that is not
          // reported closed within five seconds was not a clean pulse.
          let status = null;
          for (const deadline = Date.now() + PULSE_CLOSE_WAIT_MS; ; await sleep(250)) {
            try {
              status = await api.get(`${pulsePath}/${encodeURIComponent(pulseId)}`);
            } catch (error) {
              // A brief status outage can recover. Never retry the POST that started the pulse.
              if (Date.now() >= deadline) throw error;
              continue;
            }
            if (status?.closedAt || status?.interruptedBy || status?.status === "close_failed" || Date.now() >= deadline) break;
          }
          // Keep controller evidence separate from the time at which the cloud heard about it.
          if (status?.interruptedBy) {
            interruptions.push({ pulseId, interruptedBy: status.interruptedBy, closedAt: status.closedAt ?? null });
          } else if (!status?.closedAt || status.status !== "closed") {
            interruptions.push({ pulseId, interruptedBy: "close_not_confirmed", status: status?.status ?? null });
          } else if (status.pulseId !== pulseId || status.commandId !== pulseCommandId ||
                     pulse.commandId !== pulseCommandId || status.startedAt !== pulse.startedAt) {
            interruptions.push({ pulseId, interruptedBy: "wrong_pulse_receipt" });
            continue;
          }
          if (status?.pulseId === pulseId && status.commandId === pulseCommandId) {
            pulse.status = status.status;
            pulse.closedAt = status.closedAt;
            pulse.outputTiming = status.outputTiming;
          }
        } catch (error) {
          interruptions.push({ pulseId, interruptedBy: "status_unavailable", error: String(error?.message || error).slice(0, 200) });
        }
      }
    }
    return {
      dryRun,
      action: "manual_water",
      failSafe: "controller_timed_pulse",
      durationSeconds,
      totalValveSeconds,
      valveCount: valves.length,
      pulses,
      ...(interruptions.length ? { interrupted: interruptions[0].interruptedBy, interruptions } : {}),
    };
  }

  if (command.command_type === "update_board_config") {
    await requireStopped(api, "update_board_config");
    const boards = Array.isArray(payload.boards) ? payload.boards : [];
    const boardConfigs = boards.map((board) => {
      const normalized = {
        ...board,
        address: boardAddress(board.address),
        resetPin: firstDefined(board.resetPin, board.reset_pin),
      };
      delete normalized.reset_pin;
      return normalized;
    });
    if (boardConfigs.length === 0) throw new Error("update_board_config requires boards");
    const body = { boardConfigs, updateHardwareService: true };
    if (dryRun) return { dryRun, action: "update_board_config", body };
    return api.post("/system/board-configs", body);
  }

  if (command.command_type === "initialize_sensors") {
    throw new Error("initialize_sensors is disabled in the production executor");
  }

  if (command.command_type === "update_system_state") {
    const desired = String(payload.state || "").trim().toLowerCase();
    const state = desired === "running" || desired === "run" ? "RUNNING" : desired === "stopped" || desired === "stop" ? "STOPPED" : "";
    if (!state) throw new Error(`Unsupported system state: ${payload.state}`);
    if (dryRun) return { dryRun, action: "update_system_state", state };
    return api.post("/system/state", { state });
  }

  throw new Error(`Unsupported command_type: ${command.command_type}`);
}

const syncAfterCommandTypes = new Set([
  "remap_pairing_valves",
  "restore_pairing_settings",
  "update_pairing",
  "bulk_update_pairings",
  "create_pairing",
  "delete_pairing",
  "create_group",
  "remove_group",
  "create_calibration",
  "delete_calibration",
  "apply_calibration",
  "manual_water",
  "update_board_config",
  "initialize_sensors",
  "update_system_state",
]);

export async function refreshOwnerHealthMirror(command, config, fetchImpl = globalThis.fetch) {
  if (command && config.dryRun) return { skipped: true, reason: "dry_run" };
  if (command && !syncAfterCommandTypes.has(command.command_type)) return { skipped: true, reason: "command_type" };
  if (command && (command.project_id !== config.projectId || command.device_id !== config.deviceId)) {
    return { ok: false, error: "Command and machine scope differ" };
  }
  // 1. This machine sends its configuration and current address itself, when it has an ingest token.
  let pushed = { skipped: true, reason: "missing_ingest_token" };
  if (config.ingestToken) {
    try {
      pushed = await publishConfiguration(config, fetchImpl);
    } catch (error) {
      pushed = { ok: false, error: error.message };
    }
  }
  // 2. The server then reads this machine's full health from its health program.
  const read = await requestHealthRead(command, config, fetchImpl);
  if (pushed.skipped) return read;
  if (read.skipped) return pushed;
  return { ok: pushed.ok !== false && read.ok !== false, pushed, read };
}

async function requestHealthRead(command, config, fetchImpl) {
  if (!config.syncOwnerHealthUrl || !config.syncOwnerHealthSecret) {
    return { skipped: true, reason: "missing_sync_owner_health_config" };
  }

  const projectId = config.projectId;
  const deviceId = config.deviceId;
  if (!projectId || !deviceId) return { skipped: true, reason: "missing_project_or_device_id" };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.stateSyncTimeoutMs);
  try {
    const response = await fetchImpl(config.syncOwnerHealthUrl, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.syncOwnerHealthSecret}`,
        "x-sync-owner-health-secret": config.syncOwnerHealthSecret,
      },
      body: JSON.stringify({
        project_id: projectId,
        device_id: deviceId,
        source: command ? "control_executor" : "control_executor_watchdog",
        include_config: Boolean(command),
      }),
    });
    const text = await response.text();
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text.slice(0, 500);
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      body,
    };
  } catch (error) {
    return {
      ok: false,
      error: error.message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function tick({ rpc, api, config }) {
  const command = await rpc.claim();
  if (!command) return false;

  let leaseRenewalInFlight = false;
  let leaseLost = false;
  let successfulMutations = 0;
  const assertLease = () => {
    if (leaseLost) throw new LeaseLostError("Command lease renewal failed; stopping before the next controller operation");
  };
  const leasedApi = {
    get: (...args) => {
      assertLease();
      return api.get(...args);
    },
    post: async (...args) => {
      assertLease();
      const result = await api.post(...args);
      successfulMutations += 1;
      return result;
    },
    put: async (...args) => {
      assertLease();
      const result = await api.put(...args);
      successfulMutations += 1;
      return result;
    },
    delete: async (...args) => {
      assertLease();
      const result = await api.delete(...args);
      successfulMutations += 1;
      return result;
    },
  };
  const leaseTimer = setInterval(async () => {
    if (leaseRenewalInFlight) return;
    leaseRenewalInFlight = true;
    try {
      await rpc.renew(command.id);
    } catch (error) {
      leaseLost = true;
      console.error("Command lease renewal failed", { id: command.id, error: error.message });
    } finally {
      leaseRenewalInFlight = false;
    }
  }, config.commandLeaseRenewMs);

  let finalStatus = "succeeded";
  let finalResult = {};
  let finalError = null;
  let quarantineReason = null;

  try {
    if (config.allowedCommandTypes?.length && !config.allowedCommandTypes.includes(command.command_type)) {
      throw new Error(`Command ${command.command_type} is not enabled on this controller`);
    }
    const result = await executeCommand(command, {
      api: leasedApi,
      dryRun: config.dryRun,
      manualWaterMaxSeconds: config.manualWaterMaxSeconds,
      manualWaterMaxValveSeconds: config.manualWaterMaxValveSeconds,
      manualWaterPulsePath: config.manualWaterPulsePath,
      manualWaterEnabled: config.manualWaterEnabled,
    });
    assertLease();
    const postCommandSync = await refreshOwnerHealthMirror(command, config);
    if (!config.dryRun && syncAfterCommandTypes.has(command.command_type) && postCommandSync.ok !== true) {
      throw new IndeterminateMutationError(
        `post-command controller readback failed; outcome is quarantined until authoritative state is reconciled`,
      );
    }
    finalResult = { ...result, post_command_sync: postCommandSync, executor_version: VERSION };
    if (config.dryRun && command.command_type !== "export_data") {
      finalStatus = "failed";
      finalError = "Controller executor is in dry-run mode; no controller mutation was applied";
    }
  } catch (error) {
    finalStatus = "failed";
    finalResult = { executor_version: VERSION, dryRun: config.dryRun };
    if (command.command_type === "manual_water" && !config.dryRun && !leaseLost &&
        successfulMutations === 0 && error.refusedPulse?.commandId === command.id) {
      finalResult.admission = error.refusedPulse;
    }
    finalError = error.message;
    if (
      error instanceof IndeterminateMutationError ||
      error instanceof LeaseLostError ||
      leaseLost ||
      successfulMutations > 0
    ) {
      quarantineReason = successfulMutations > 0
        ? `${error.message}; ${successfulMutations} earlier controller mutation(s) may already be applied`
        : error.message;
    }
  } finally {
    clearInterval(leaseTimer);
  }

  if (quarantineReason) {
    try {
      await rpc.quarantine(command.id, quarantineReason);
    } catch (error) {
      console.error("Could not record command quarantine; lease expiry remains the fail-closed backstop", {
        id: command.id,
        error: error.message,
      });
    }
    console.error("Quarantined command after indeterminate controller outcome", {
      id: command.id,
      type: command.command_type,
      error: quarantineReason,
    });
    return true;
  }

  try {
    await rpc.complete(command.id, finalStatus, finalResult, finalError);
  } catch (error) {
    console.error("Could not record final command status; command lease remains the fail-closed backstop", {
      id: command.id,
      intendedStatus: finalStatus,
      error: error.message,
    });
    return true;
  }

  if (finalStatus === "succeeded") {
    console.log("Completed command", { id: command.id, type: command.command_type, dryRun: config.dryRun });
  } else {
    console.error("Failed command", { id: command.id, type: command.command_type, error: finalError });
  }

  return true;
}

async function main() {
  const config = getConfig();
  assertRuntimeConfig(config);

  const api = createApiClient(
    config.localApiBase,
    globalThis.fetch,
    config.localApiTimeoutMs,
    config.controllerCommandSecret,
  );
  const rpc = createSupabaseRpcClient(config);
  console.log("Starting ExactH2O control executor", {
    version: VERSION,
    localApiBase: config.localApiBase,
    pollMs: config.pollMs,
    dryRun: config.dryRun,
    stateSyncMs: config.stateSyncMs,
    manualWaterMode: "controller_timed_pulse_only",
    manualWaterEnabled: config.manualWaterEnabled,
  });

  let stopping = false;
  process.on("SIGTERM", () => {
    stopping = true;
  });
  process.on("SIGINT", () => {
    stopping = true;
  });

  let nextStateSyncAt = 0;
  let nextReadinessReportAt = 0;
  let consecutivePollFailures = 0;
  do {
    if (Date.now() >= nextReadinessReportAt) {
      try {
        await reportControllerReadiness({ rpc, api });
      } catch (error) {
        console.error("Controller readiness heartbeat failed", { error: error.message });
      }
      nextReadinessReportAt = Date.now() + config.readinessReportMs;
    }
    try {
      const processedCommand = await tick({ rpc, api, config });
      consecutivePollFailures = 0;
      if (processedCommand) nextStateSyncAt = Date.now() + config.stateSyncMs;
      if (Date.now() >= nextStateSyncAt) {
        const syncResult = await refreshOwnerHealthMirror(null, config);
        if (syncResult?.ok === false) console.error("State mirror watchdog failed", syncResult);
        nextStateSyncAt = Date.now() + config.stateSyncMs;
      }
    } catch (error) {
      if (config.runOnce) throw error;
      consecutivePollFailures += 1;
      const retryMs = retryDelayMs(
        consecutivePollFailures,
        config.pollMs,
        config.pollRetryMaxMs,
      );
      console.error("Control executor poll failed; staying fail-closed and retrying", {
        error: error.message,
        consecutiveFailures: consecutivePollFailures,
        retryMs,
        dryRun: config.dryRun,
        manualWaterEnabled: config.manualWaterEnabled,
      });
      if (!stopping) await sleep(retryMs);
      continue;
    }
    if (!config.runOnce && !stopping) await sleep(config.pollMs);
  } while (!config.runOnce && !stopping);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
