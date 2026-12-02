import { publishObservationBatch, walkerSensorCatalog } from "./publisher-core.mjs";

const readingsUrl = "http://api_svc:8888/v1/readings";
const catalog = new Map(walkerSensorCatalog.map(sensor => [sensor.sourceSensorId, sensor]));
const batchSize = 48;

export async function publishControllerReadings({ fetchJson, state, store, sink }) {
  const page = await fetchJson(new URL(readingsUrl + "?page=1&pageSize=16"));
  if (!Array.isArray(page?.data)) throw new Error("Invalid Walker readings page");
  if (!page.data.length) return { state, published: 0, more: false };
  const latest = Math.max(...page.data.map(row => row.id));
  if (!Number.isSafeInteger(latest) || latest < 1) throw new Error("Invalid Walker reading ID");
  if (state.controllerReadingId == null) {
    state = { ...state, controllerReadingId: latest - 1 };
    await store.write(state);
  }
  if (!Number.isSafeInteger(state.controllerReadingId) || state.controllerReadingId < 0 ||
      latest < state.controllerReadingId) throw new Error("Walker reading cursor is out of range");

  const end = Math.min(latest, state.controllerReadingId + batchSize);
  if (end === state.controllerReadingId) return { state, published: 0, more: false };
  const recent = new Map(page.data.map(row => [row.id, row]));
  const observations = [];
  for (let id = state.controllerReadingId + 1; id <= end; id += 1) {
    const row = recent.get(id) ?? await fetchJson(new URL(readingsUrl + "/" + id), { allowMissing: true });
    if (!row) continue;
    if (row.id !== id) throw new Error("Walker reading ID mismatch");
    const sensor = catalog.get(row.sensorId);
    if (!sensor) continue;
    const captured = Date.parse(row.createdAt);
    if (!Number.isFinite(captured)) throw new Error("Invalid Walker reading timestamp");
    if (captured <= Date.parse(state.acceptedAfter)) continue;
    observations.push({
      sensor,
      recordedAt: row.createdAt,
      payload: { data: [{
        sensorAddress: sensor.address,
        volumetricWaterContent: row.rawValue,
        temperature: row.temperature,
        electricalConductivity: row.electricalConductivity,
      }] },
    });
  }
  if (observations.length) {
    state = await publishObservationBatch({ observations, controllerReadingId: end, sink, store, state });
  } else {
    state = { ...state, controllerReadingId: end };
    await store.write(state);
  }
  return { state, published: observations.length, more: end < latest };
}
