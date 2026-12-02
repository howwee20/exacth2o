import test from "node:test";
import assert from "node:assert/strict";
import { publishControllerReadings } from "../src/recorded-readings.mjs";
import { replayPendingBatch } from "../src/publisher-core.mjs";

const createdAt = "2026-12-02T04:01:22.000Z";
const row = { id: 19, sensorId: 821, createdAt, rawValue: 1826.85, temperature: 20.8, electricalConductivity: 0 };
const before = { acceptedAfter: "2026-07-26T00:00:00Z", cursor: 200, controllerReadingId: 16 };
test("publishes only recorded Walker samples and commits the local ID on acknowledgement", async () => {
  const urls = [];
  const fetchJson = async url => {
    urls.push(url.href);
    if (url.search) return { data: [row, { ...row, id: 18, sensorId: 9999 }] };
    return null;
  };
  let durable = before;
  const store = { write: async value => { durable = value; } };
  const sink = { send: async () => { throw Error("interrupted"); } };
  await assert.rejects(publishControllerReadings({ fetchJson, store, sink, state: before }), /interrupted/);
  assert.deepEqual(urls, ["http://api_svc:8888/v1/readings?page=1&pageSize=16", "http://api_svc:8888/v1/readings/17"]);
  assert.equal(durable.controllerReadingId, 16);
  assert.equal(durable.pending.controllerReadingId, 19);
  const rows = durable.pending.readings;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source_sensor_id, 821);
  assert.equal(rows[0].device_recorded_at, createdAt);
  assert.equal(rows[0].raw_value, row.rawValue);
  sink.send = async envelope => assert.deepEqual(envelope.readings, rows);
  const state = await replayPendingBatch({ sink, store, state: durable });
  assert.equal(state.controllerReadingId, 19);
  assert.equal(state.cursor, 201);
  assert.equal((await publishControllerReadings({ fetchJson, store, sink, state })).published, 0);
});
