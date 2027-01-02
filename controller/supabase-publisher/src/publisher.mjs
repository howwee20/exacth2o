import {randomUUID} from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

function positiveInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, maximum);
}

export function legacyCursorId(state) {
  if (Number.isInteger(Number(state?.cursorId))) {
    return Number(state.cursorId);
  }

  const ids = Array.isArray(state?.sentEventIds)
    ? state.sentEventIds
        .map((eventId) => Number(String(eventId).split(":").at(-1)))
        .filter(Number.isFinite)
    : [];

  return ids.length > 0 ? Math.max(...ids) : 0;
}

export function pairingNameAt(reading, currentPairing, pairingHistory) {
  const sensorId = Number(reading.sensorId);
  const recordedAt = Date.parse(reading.createdAt);
  let name = currentPairing?.name ?? null;

  for (const change of pairingHistory?.changes ?? []) {
    const changedAt = Date.parse(change.changedAt);
    const mapping = (change.mappings ?? []).find(
      (candidate) => Number(candidate.sensorId) === sensorId,
    );
    if (!mapping || !Number.isFinite(changedAt) || !Number.isFinite(recordedAt)) {
      continue;
    }
    name =
      recordedAt < changedAt
        ? mapping.beforePairingName
        : mapping.afterPairingName;
  }

  return name;
}

function sensorKey(pairing) {
  if (!pairing) return null;
  if (pairing.sensor_key) return pairing.sensor_key;
  const board = pairing.Sensor?.boardSerialId;
  const address = pairing.Sensor?.address;
  return board && address ? `${board}:${address}` : null;
}

export function readingEvent(row, pairing, pairingHistory, identity = {}) {
  return {
    event_id: identity.epoch && identity.epoch !== "legacy"
      ? `live-device:reading:${identity.deviceId}:${identity.epoch}:${row.id}`
      : `live-device:reading:${row.id}`,
    type: "sensor_reading",
    source_sensor_id: Number(row.sensorId),
    pairing_name: pairingNameAt(row, pairing, pairingHistory),
    sensor_key: sensorKey(pairing),
    recorded_at: row.createdAt,
    raw_value: row.rawValue,
    calibrated_value: row.calibratedValue,
    temperature: row.temperature,
    electrical_conductivity: row.electricalConductivity,
    unit: "vwc_pct",
    quality_flags: {
      source: "balena_managed_supabase_publisher",
      local_reading_id: Number(row.id),
    },
  };
}

// Every automatic valve opening is one row in the controller's own log:
// "Opened Valve: <sensorId>-<valveId>; measured=…". That row is the watering record.
const openedValvePrefix = "Opened Valve: ";

export function valveEvent(log, pairingsByPair, pairingHistory, identity = {}) {
  const message = String(log?.message ?? "");
  if (!message.startsWith(openedValvePrefix)) return null;
  const pairId = message.slice(openedValvePrefix.length).trim().split(/\s+/)[0].replace(/[;,:]+$/, "");
  const [sensorText, valveText, ...rest] = pairId.split("-");
  const sensorId = Number(sensorText);
  const valveId = Number(valveText);
  const id = Number(log.id);
  if (rest.length > 0 || !Number.isInteger(sensorId) || !Number.isInteger(valveId)) return null;
  if (!Number.isInteger(id) || !Number.isFinite(Date.parse(log.createdAt))) return null;

  const pairing = pairingsByPair.get(pairId) ?? null;
  const relay = pairing?.Valve?.relayAddress;
  const address = pairing?.Valve?.address;
  const duration = Number(pairing?.ValveOpenTime);
  return {
    event_id: identity.epoch && identity.epoch !== "legacy"
      ? `live-device:valve:${identity.deviceId}:${identity.epoch}:${id}`
      : `live-device:valve:${id}`,
    type: "valve_event",
    source_valve_id: valveId,
    valve_key: relay != null && address != null ? `${relay}:${address}` : "unknown",
    pairing_name:
      pairingNameAt({ sensorId, createdAt: log.createdAt }, pairing, pairingHistory) ?? pairId,
    action: "open",
    duration_ms: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
    reason: "Automatic watering",
    source_class: "automatic",
    pairing_resolved: Boolean(pairing),
    recorded_at: log.createdAt,
  };
}

export function selectOldestUnseenRows(
  pageResults,
  cursorId,
  snapshotId,
) {
  const rowsById = new Map();
  for (const result of pageResults) {
    for (const row of Array.isArray(result?.data) ? result.data : []) {
      const id = Number(row.id);
      if (id > cursorId && id <= snapshotId) rowsById.set(id, row);
    }
  }
  return [...rowsById.values()].sort((left, right) => Number(left.id) - Number(right.id));
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporaryPath, path);
}

function makeConfig() {
  return {
    apiBase:
      process.env.EXACTH2O_LOCAL_API_BASE || "http://api_svc:8888/v1",
    supabaseUrl:
      process.env.EXACTH2O_PUBLISHER_SUPABASE_URL ||
      process.env.SUPABASE_URL,
    anonKey:
      process.env.EXACTH2O_PUBLISHER_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY,
    deviceToken:
      process.env.EXACTH2O_PUBLISHER_DEVICE_TOKEN ||
      process.env.EXACTH2O_DEVICE_TOKEN,
    deviceId: process.env.EXACTH2O_DEVICE_ID,
    statePath:
      process.env.EXACTH2O_PUBLISHER_STATE || "/data/publisher-state.json",
    healthPath:
      process.env.EXACTH2O_PUBLISHER_HEALTH || "/data/publisher-health.json",
    pairingHistoryPath:
      process.env.EXACTH2O_PAIRING_HISTORY_PATH ||
      "/app/config/pairing-history.json",
    bootstrapCursorId: Math.max(
      0,
      Number.parseInt(
        process.env.EXACTH2O_PUBLISHER_BOOTSTRAP_CURSOR_ID || "0",
        10,
      ) || 0,
    ),
    publishIntervalMs: positiveInteger(
      process.env.EXACTH2O_PUBLISH_INTERVAL_MS,
      30000,
      3600000,
    ),
    catchupDelayMs: positiveInteger(
      process.env.EXACTH2O_PUBLISHER_CATCHUP_DELAY_MS,
      1000,
      60000,
    ),
    retryMinMs: positiveInteger(
      process.env.EXACTH2O_PUBLISHER_RETRY_MIN_MS,
      2000,
      60000,
    ),
    retryMaxMs: positiveInteger(
      process.env.EXACTH2O_PUBLISHER_RETRY_MAX_MS,
      60000,
      600000,
    ),
    requestTimeoutMs: positiveInteger(
      process.env.EXACTH2O_PUBLISHER_REQUEST_TIMEOUT_MS,
      30000,
      120000,
    ),
    pageSize: positiveInteger(
      process.env.EXACTH2O_READINGS_PAGE_SIZE,
      500,
      1000,
    ),
    maxPagesPerPass: positiveInteger(
      process.env.EXACTH2O_RECONCILE_MAX_PAGES,
      4,
      20,
    ),
    valveSearchLimit: positiveInteger(
      process.env.EXACTH2O_PUBLISHER_VALVE_SEARCH_LIMIT,
      1000,
      1000,
    ),
    ingestBatchSize: positiveInteger(
      process.env.EXACTH2O_INGEST_BATCH_SIZE,
      200,
      1000,
    ),
  };
}

function validateConfig(config) {
  const missing = [];
  if (!config.supabaseUrl) missing.push("EXACTH2O_PUBLISHER_SUPABASE_URL");
  if (!config.anonKey) missing.push("EXACTH2O_PUBLISHER_SUPABASE_ANON_KEY");
  if (!config.deviceToken) missing.push("EXACTH2O_PUBLISHER_DEVICE_TOKEN");
  if (!config.deviceId) missing.push("EXACTH2O_DEVICE_ID");
  if (missing.length > 0) {
    throw new Error(`missing publisher configuration: ${missing.join(", ")}`);
  }
}

function requestWithTimeout(config, url, init = {}) {
  return fetch(url, {
    ...init,
    signal: AbortSignal.timeout(config.requestTimeoutMs),
  });
}

async function localGet(config, path) {
  const response = await requestWithTimeout(config, `${config.apiBase}${path}`);
  if (!response.ok) {
    throw new Error(`GET ${path} failed: ${response.status}`);
  }
  return response.json();
}

async function localPost(config, path, body) {
  const response = await requestWithTimeout(
    config,
    `${config.apiBase}${path}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (!response.ok) {
    throw new Error(`POST ${path} failed: ${response.status}`);
  }
  return response.json();
}

async function ingest(config, events) {
  const response = await requestWithTimeout(
    config,
    `${config.supabaseUrl}/rest/v1/rpc/device_ingest`,
    {
      method: "POST",
      headers: {
        apikey: config.anonKey,
        Authorization: `Bearer ${config.anonKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        device_token: config.deviceToken,
        payload: {
          device_id: config.deviceId,
          sent_at: new Date().toISOString(),
          events,
        },
      }),
    },
  );

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`device_ingest failed: ${response.status} ${detail}`);
  }
  return response.json();
}

function pairingMap(pairingsResponse) {
  const pairings = Array.isArray(pairingsResponse)
    ? pairingsResponse
    : pairingsResponse?.data ?? [];
  return new Map(
    pairings.map((pairing) => [Number(pairing.sensorId), pairing]),
  );
}

async function cursorRecordedAt(config, cursorId) {
  if (cursorId <= 0) return null;
  const reading = await localGet(config, `/readings/${cursorId}`);
  return reading.createdAt;
}

export async function initializeState(config, state) {
  let cursorId = legacyCursorId(state);
  if (cursorId <= 0) cursorId = config.bootstrapCursorId;

  if (cursorId <= 0) {
    return {version: 3, epoch: state?.epoch || randomUUID(), cursorId: 0,
      cursorRecordedAt: "1970-01-01T00:00:00.000Z", uploadedEvents: 0, duplicateEvents: 0,
      ...(state?.valve ? {valve: state.valve} : {})};
  }

  return {
    version: 3,
    epoch: state.epoch || "legacy",
    cursorId,
    cursorRecordedAt:
      state?.cursorRecordedAt || (await cursorRecordedAt(config, cursorId).catch(() => null)),
    migratedLegacyState: Array.isArray(state?.sentEventIds),
    uploadedEvents: Number(state?.uploadedEvents || 0),
    duplicateEvents: Number(state?.duplicateEvents || 0),
    lastSuccessAt: state?.lastSuccessAt || state?.lastUploadedAt || null,
    ...(state?.valve ? {valve: state.valve} : {}),
  };
}

async function filteredPage(
  config,
  cursorAt,
  snapshotAt,
  page,
) {
  return localPost(config, "/readings/filtered", {
    startDate: cursorAt,
    endDate: snapshotAt,
    page,
    pageSize: config.pageSize,
  });
}

async function writeHealth(config, state, extra = {}) {
  await writeJsonAtomic(config.healthPath, {
    ok: true,
    checkedAt: new Date().toISOString(),
    lastSuccessAt: state.lastSuccessAt,
    cursorId: state.cursorId,
    latestKnownId: state.latestKnownId,
    pending: state.pending,
    consecutiveFailures: 0,
    duplicateEvents: state.duplicateEvents,
    lastPass: state.lastPass,
    resetDetectedAt: state.resetDetectedAt ?? null,
    valve: state.valve ?? null,
    ...extra,
  });
}

async function writeFailureHealth(config, state, error, consecutiveFailures) {
  await writeJsonAtomic(config.healthPath, {
    ok: false,
    checkedAt: new Date().toISOString(),
    lastSuccessAt: state?.lastSuccessAt ?? null,
    cursorId: state?.cursorId ?? null,
    latestKnownId: state?.latestKnownId ?? null,
    pending: state?.pending ?? null,
    consecutiveFailures,
    lastError: error instanceof Error ? error.message : String(error),
  });
}

export async function reconcileOnce(config, state, pairingHistory) {
  validateConfig(config);
  const [latestResponse, pairingsResponse] = await Promise.all([
    localGet(config, "/readings?page=1&pageSize=1"),
    localGet(config, "/pairings"),
  ]);
  if (!Array.isArray(latestResponse?.data)) {
    throw new Error("local readings endpoint returned an invalid row list");
  }
  if (!Array.isArray(pairingsResponse) && !Array.isArray(pairingsResponse?.data)) {
    throw new Error("local pairings endpoint returned an invalid row list");
  }
  const snapshot = latestResponse.data[0];
  if (latestResponse.data.length && (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot))) {
    throw new Error("local readings endpoint returned an invalid reading");
  }

  // An empty, successfully read database is normal before the first sensor
  // observation. It still sends the authenticated heartbeat below, with no
  // fabricated readings. Invalid responses and request failures never get here.
  state.latestKnownId = snapshot ? Number(snapshot.id) : 0;
  if (!Number.isSafeInteger(state.latestKnownId) || (snapshot && state.latestKnownId < 1)) {
    throw new Error("local readings endpoint returned an invalid reading identity");
  }
  if (state.cursorId > 0) {
    // Compare the row at our durable cursor, not just the latest numeric ID.
    // A restored database can already have grown beyond the old sequence.
    const cursorResponse = snapshot ? await requestWithTimeout(config, `${config.apiBase}/readings/${state.cursorId}`) : null;
    if (cursorResponse && !cursorResponse.ok && cursorResponse.status !== 404) throw new Error(`Cursor verification failed: ${cursorResponse.status}`);
    const cursorRow = cursorResponse?.ok ? await cursorResponse.json() : null;
    const reset = !cursorRow || state.latestKnownId < state.cursorId ||
      (state.cursorRecordedAt && Date.parse(cursorRow.createdAt) !== Date.parse(state.cursorRecordedAt));
    if (reset) {
      state.epoch = randomUUID();
      state.cursorId = 0;
      state.cursorRecordedAt = "1970-01-01T00:00:00.000Z";
      state.resetDetectedAt = new Date().toISOString();
      await writeJsonAtomic(config.statePath, state); // establish identity before sending
    } else if (!state.cursorRecordedAt) state.cursorRecordedAt = cursorRow.createdAt;
  }
  if (state.cursorId >= state.latestKnownId) {
    const result = await ingest(config, []);
    state.lastSuccessAt = new Date().toISOString();
    state.pending = false;
    state.lastResult = result;
    state.lastPass = { checked: 0, uploaded: 0, duplicateEvents: 0 };
    await writeJsonAtomic(config.statePath, state);
    await writeHealth(config, state);
    return state;
  }

  const firstPage = await filteredPage(
    config,
    state.cursorRecordedAt,
    snapshot.createdAt,
    1,
  );
  const totalPages = positiveInteger(firstPage?.pagination?.totalPages, 1);
  const firstOldestPage = Math.max(
    1,
    totalPages - config.maxPagesPerPass + 1,
  );
  const pageNumbers = [];
  for (let page = totalPages; page >= firstOldestPage; page -= 1) {
    pageNumbers.push(page);
  }
  const pageResults = await Promise.all(
    pageNumbers.map((page) =>
      page === 1 && totalPages === 1
        ? firstPage
        : filteredPage(
            config,
            state.cursorRecordedAt,
            snapshot.createdAt,
            page,
          ),
    ),
  );
  const rows = selectOldestUnseenRows(
    pageResults,
    state.cursorId,
    state.latestKnownId,
  );
  if (rows.length === 0) {
    throw new Error(
      `reconciliation made no progress: cursor=${state.cursorId} latest=${state.latestKnownId}`,
    );
  }

  const bySensorId = pairingMap(pairingsResponse);
  let uploaded = 0;
  let duplicateEvents = 0;
  let lastResult = null;
  for (let offset = 0; offset < rows.length; offset += config.ingestBatchSize) {
    const batch = rows.slice(offset, offset + config.ingestBatchSize);
    const events = batch.map((row) =>
      readingEvent(row, bySensorId.get(Number(row.sensorId)), pairingHistory, {deviceId: config.deviceId, epoch: state.epoch}),
    );
    lastResult = await ingest(config, events);
    uploaded += Number(lastResult?.inserted_readings ?? events.length);
    duplicateEvents += Number(lastResult?.duplicate_events ?? 0);
    const lastRow = batch.at(-1);
    state.cursorId = Number(lastRow.id);
    state.cursorRecordedAt = lastRow.createdAt;
    state.uploadedEvents += Number(lastResult?.inserted_readings ?? 0);
    state.duplicateEvents += Number(lastResult?.duplicate_events ?? 0);
    state.lastSuccessAt = new Date().toISOString();
    state.pending = state.cursorId < state.latestKnownId;
    state.lastResult = lastResult;
    await writeJsonAtomic(config.statePath, state);
  }

  state.lastPass = {
    checked: rows.length,
    uploaded,
    duplicateEvents,
    pages: pageNumbers.length,
    snapshotId: Number(snapshot.id),
  };
  await writeJsonAtomic(config.statePath, state);
  await writeHealth(config, state, { lastPass: state.lastPass });
  return state;
}

// Until 2026-12-04 00:09:11 UTC the cloud copied each machine's waterings out of its health page.
// That copy stopped then, so a machine sending its own record for the first time starts just after it.
const valveRecordStartMs = Date.parse("2026-12-04T00:09:12.000Z");
const valveLookbackMs = 21 * 24 * 60 * 60 * 1000;
// A row can reach the log a moment after the time stamped on it; never close a window nearer than this to now.
const valveSettleMs = 60 * 1000;
const valveMinWindowMs = 10 * 60 * 1000;

function valveCursor(state, nowMs) {
  const saved = state.valve;
  if (saved && Number.isFinite(Date.parse(saved.cursorAt))) return saved;
  return {
    cursorAt: new Date(Math.max(valveRecordStartMs, nowMs - valveLookbackMs)).toISOString(),
    uploadedEvents: 0,
    duplicateEvents: 0,
  };
}

async function openedValveLogs(config, fromMs, toMs) {
  const rows = await localPost(config, "/logs/search", {
    message: "Opened Valve:",
    startDate: new Date(fromMs).toISOString(),
    endDate: new Date(toMs).toISOString(),
    limit: config.valveSearchLimit,
  });
  if (!Array.isArray(rows)) throw new Error("local log search returned no list");
  return rows;
}

// Sends every automatic valve opening since the last pass, oldest first, and remembers how far it got.
export async function publishValveEvents(config, state, pairingHistory, nowMs = Date.now()) {
  validateConfig(config);
  const cursor = valveCursor(state, nowMs);
  state.valve = cursor;
  const fromMs = Date.parse(cursor.cursorAt);
  // A search that failed last time (a long stretch of a large log can outlast the controller's own
  // time limit) is tried again over the shorter stretch that was saved then.
  let toMs = Math.min(nowMs, fromMs + (Number(cursor.windowMs) > 0 ? Number(cursor.windowMs) : Infinity));
  let rows = null;
  for (let failures = 0; rows === null;) {
    try {
      const found = await openedValveLogs(config, fromMs, toMs);
      // The search returns the newest rows up to its limit. A full answer may hide older rows, so
      // halve the stretch until the answer is complete, and leave the rest for the next pass.
      if (found.length < config.valveSearchLimit) rows = found;
      else if (toMs - fromMs < 2000) throw new Error("valve log search cannot be narrowed further");
      else toMs = fromMs + Math.floor((toMs - fromMs) / 2);
    } catch (error) {
      failures += 1;
      if (toMs - fromMs <= valveMinWindowMs || failures >= 3) throw error;
      toMs = fromMs + Math.max(valveMinWindowMs, Math.floor((toMs - fromMs) / 2));
      cursor.windowMs = toMs - fromMs;
      await writeJsonAtomic(config.statePath, state);
    }
  }
  // Once one search covers everything new again, the shorter stretch is forgotten.
  if (cursor.windowMs && toMs >= nowMs) delete cursor.windowMs;

  const pairingsResponse = await localGet(config, "/pairings");
  const pairings = Array.isArray(pairingsResponse) ? pairingsResponse : pairingsResponse?.data ?? [];
  const byPair = new Map(pairings.map((pairing) => [`${pairing.sensorId}-${pairing.valveId}`, pairing]));
  // Rows are chosen by time alone, starting at the cursor itself, so a row that reached the log late is
  // still sent. The cloud keeps one copy of each event, so a row sent twice is counted as a duplicate.
  const unseen = rows
    .filter((row) => Date.parse(row.createdAt) >= fromMs)
    .sort((left, right) =>
      Date.parse(left.createdAt) - Date.parse(right.createdAt) || Number(left.id) - Number(right.id));

  let uploaded = 0;
  let duplicateEvents = 0;
  for (let offset = 0; offset < unseen.length; offset += config.ingestBatchSize) {
    const batch = unseen.slice(offset, offset + config.ingestBatchSize);
    const events = batch
      .map((row) => valveEvent(row, byPair, pairingHistory, { deviceId: config.deviceId, epoch: state.epoch }))
      .filter(Boolean);
    if (events.length > 0) {
      const result = await ingest(config, events);
      uploaded += Number(result?.inserted_valves ?? 0);
      duplicateEvents += Number(result?.duplicate_events ?? 0);
      cursor.uploadedEvents += Number(result?.inserted_valves ?? 0);
      cursor.duplicateEvents += Number(result?.duplicate_events ?? 0);
    }
    const sentThroughMs = Math.min(Date.parse(batch.at(-1).createdAt), nowMs - valveSettleMs);
    if (sentThroughMs > Date.parse(cursor.cursorAt)) cursor.cursorAt = new Date(sentThroughMs).toISOString();
    await writeJsonAtomic(config.statePath, state);
  }

  // Everything up to the end of this window is sent. Move the start of the next search there.
  const settledMs = Math.min(toMs, nowMs - valveSettleMs);
  if (settledMs > Date.parse(cursor.cursorAt)) cursor.cursorAt = new Date(settledMs).toISOString();
  cursor.pending = toMs < nowMs;
  cursor.lastSuccessAt = new Date().toISOString();
  cursor.lastError = null;
  cursor.lastPass = { checked: unseen.length, uploaded, duplicateEvents };
  await writeJsonAtomic(config.statePath, state);
  return cursor;
}

// The watering record rides beside the readings and must never hold them up.
export async function publishValveEventsSafely(config, state, pairingHistory, nowMs = Date.now()) {
  try {
    return await publishValveEvents(config, state, pairingHistory, nowMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    state.valve = { ...(state.valve ?? {}), lastError: message, lastErrorAt: new Date().toISOString() };
    process.stderr.write(`${JSON.stringify({ ok: false, phase: "valve_events", error: message })}\n`);
    return state.valve;
  }
}

const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function main() {
  const config = makeConfig();
  const pairingHistory = await readJson(config.pairingHistoryPath, {
    changes: [],
  });
  let stopping = false;
  let consecutiveFailures = 0;
  let retryMs = config.retryMinMs;
  let state = null;
  let lastValvePassAt = 0;
  process.on("SIGTERM", () => {
    stopping = true;
  });
  process.on("SIGINT", () => {
    stopping = true;
  });

  const savedState = await readJson(config.statePath, {});
  while (!stopping && !state) {
    try {
      validateConfig(config);
      state = await initializeState(config, savedState);
      await writeJsonAtomic(config.statePath, state);
    } catch (error) {
      consecutiveFailures += 1;
      await writeFailureHealth(
        config,
        savedState,
        error,
        consecutiveFailures,
      );
      process.stderr.write(
        `${JSON.stringify({
          ok: false,
          phase: "startup",
          consecutiveFailures,
          retryMs,
          error: error instanceof Error ? error.message : String(error),
        })}\n`,
      );
      await sleep(retryMs);
      retryMs = Math.min(config.retryMaxMs, retryMs * 2);
    }
  }
  if (!state) return;

  process.stdout.write(
    `${JSON.stringify({
      service: "supabase_publisher",
      deviceId: config.deviceId,
      apiBase: config.apiBase,
      cursorId: state.cursorId,
      pageSize: config.pageSize,
      maxPagesPerPass: config.maxPagesPerPass,
      ingestBatchSize: config.ingestBatchSize,
    })}\n`,
  );
  consecutiveFailures = 0;
  retryMs = config.retryMinMs;

  while (!stopping) {
    try {
      state = await reconcileOnce(config, state, pairingHistory);
      consecutiveFailures = 0;
      retryMs = config.retryMinMs;
      if (Date.now() - lastValvePassAt >= config.publishIntervalMs || state.valve?.pending) {
        lastValvePassAt = Date.now();
        await publishValveEventsSafely(config, state, pairingHistory);
        await writeHealth(config, state);
      }
      process.stdout.write(
        `${JSON.stringify({
          ok: true,
          cursorId: state.cursorId,
          latestKnownId: state.latestKnownId,
          pending: state.pending,
          lastPass: state.lastPass,
          lastResult: state.lastResult,
          valve: state.valve ?? null,
        })}\n`,
      );
      await sleep(state.pending ? config.catchupDelayMs : config.publishIntervalMs);
    } catch (error) {
      consecutiveFailures += 1;
      await writeFailureHealth(
        config,
        state,
        error,
        consecutiveFailures,
      );
      process.stderr.write(
        `${JSON.stringify({
          ok: false,
          consecutiveFailures,
          retryMs,
          error: error instanceof Error ? error.message : String(error),
        })}\n`,
      );
      await sleep(retryMs);
      retryMs = Math.min(config.retryMaxMs, retryMs * 2);
    }
  }
}

const entryPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (entryPath === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exit(1);
  });
}
