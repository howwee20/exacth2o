import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeState, publishValveEvents, publishValveEventsSafely, valveEvent } from '../src/publisher.mjs';

const pairings = [
  { sensorId: 7, valveId: 3, name: 'Pot 12', ValveOpenTime: 4000, Valve: { relayAddress: '0x20', address: 24 } },
  { sensorId: 8, valveId: 4, name: 'Pot 13', ValveOpenTime: 2000, Valve: { relayAddress: '0x20', address: 25 } },
];
const byPair = new Map(pairings.map((pairing) => [`${pairing.sensorId}-${pairing.valveId}`, pairing]));
const opened = (id, createdAt, pair = '7-3') => ({
  id, createdAt, level: 'info', source: 'StateMachine',
  message: `Opened Valve: ${pair}; measured=18.20 floor=20.00 trigger=19.50 recovery=none pulseCount=1`,
});

test('an automatic opening becomes one watering event named like the pot\'s readings', () => {
  const event = valveEvent(opened(41, '2026-12-10T12:00:00.000Z'), byPair, { changes: [] }, { deviceId: 'device-a', epoch: 'e1' });
  assert.deepEqual(event, {
    event_id: 'live-device:valve:device-a:e1:41',
    type: 'valve_event',
    source_valve_id: 3,
    valve_key: '0x20:24',
    pairing_name: 'Pot 12',
    action: 'open',
    duration_ms: 4000,
    reason: 'Automatic watering',
    source_class: 'automatic',
    pairing_resolved: true,
    recorded_at: '2026-12-10T12:00:00.000Z',
  });
  assert.equal(valveEvent(opened(41, '2026-12-10T12:00:00.000Z'), byPair, null, { epoch: 'legacy' }).event_id, 'live-device:valve:41');
});

test('a pot renamed later keeps the name it had when it was watered', () => {
  const history = { changes: [{ changedAt: '2026-12-11T00:00:00.000Z', mappings: [{ sensorId: 7, beforePairingName: 'Old 12', afterPairingName: 'Pot 12' }] }] };
  assert.equal(valveEvent(opened(1, '2026-12-10T12:00:00.000Z'), byPair, history).pairing_name, 'Old 12');
  assert.equal(valveEvent(opened(2, '2026-12-11T12:00:00.000Z'), byPair, history).pairing_name, 'Pot 12');
});

test('an opening for a pot that is no longer paired is still recorded, and other log rows are not', () => {
  const event = valveEvent(opened(5, '2026-12-10T12:00:00.000Z', '90-91'), byPair, null);
  assert.equal(event.pairing_name, '90-91');
  assert.equal(event.valve_key, 'unknown');
  assert.equal(event.duration_ms, null);
  assert.equal(event.source_valve_id, 91);
  assert.equal(event.pairing_resolved, false);
  assert.equal(valveEvent({ id: 6, createdAt: '2026-12-10T12:00:00.000Z', message: 'Closed Valve: 7-3' }, byPair, null), null);
  assert.equal(valveEvent({ id: 7, createdAt: '2026-12-10T12:00:00.000Z', message: 'Opened Valve: nonsense' }, byPair, null), null);
  assert.equal(valveEvent({ id: 8, createdAt: 'never', message: 'Opened Valve: 7-3;' }, byPair, null), null);
});

// A controller's log search and the cloud's one-copy-per-event rule, as the publisher sees them.
async function machine(logs, { failCloud = false, slowSearchMs = Infinity } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'publisher-valve-'));
  const original = globalThis.fetch;
  const cloud = new Map();
  const searches = [];
  const calls = { failCloud };
  globalThis.fetch = async (url, options = {}) => {
    const address = String(url);
    if (address.endsWith('/pairings')) return Response.json(pairings);
    if (address.endsWith('/logs/search')) {
      const body = JSON.parse(options.body);
      searches.push(body);
      assert.equal(body.message, 'Opened Valve:');
      const from = Date.parse(body.startDate);
      const to = Date.parse(body.endDate);
      if (to - from > slowSearchMs) return new Response('{"message":"Internal Server Error"}', { status: 500 });
      return Response.json(logs
        .filter((row) => Date.parse(row.createdAt) >= from && Date.parse(row.createdAt) <= to)
        .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
        .slice(0, body.limit));
    }
    if (address.includes('/rpc/device_ingest')) {
      if (calls.failCloud) return new Response('down', { status: 503 });
      let inserted = 0;
      let duplicates = 0;
      for (const event of JSON.parse(options.body).payload.events) {
        assert.equal(event.type, 'valve_event');
        if (cloud.has(event.event_id)) duplicates += 1;
        else { cloud.set(event.event_id, event); inserted += 1; }
      }
      return Response.json({ ok: true, inserted_readings: 0, inserted_valves: inserted, duplicate_events: duplicates });
    }
    throw new Error(`unexpected request ${address}`);
  };
  return {
    cloud, searches, calls,
    config: { apiBase: 'http://local/v1', supabaseUrl: 'http://cloud', anonKey: 'test', deviceToken: 'test', deviceId: 'device-a',
      statePath: join(dir, 'state'), healthPath: join(dir, 'health'), requestTimeoutMs: 1000, ingestBatchSize: 200, valveSearchLimit: 1000, bootstrapCursorId: 0 },
    close: async () => { globalThis.fetch = original; await rm(dir, { recursive: true, force: true }); },
  };
}

test('each opening reaches the cloud once, across passes and a restart', async () => {
  const logs = [opened(1, '2026-12-10T11:00:00.000Z'), opened(2, '2026-12-10T11:30:00.000Z', '8-4')];
  const pi = await machine(logs);
  try {
    let state = { epoch: 'e1', cursorId: 0 };
    const first = await publishValveEvents(pi.config, state, null, Date.parse('2026-12-10T12:00:00.000Z'));
    assert.equal(pi.cloud.size, 2);
    assert.deepEqual(first.lastPass, { checked: 2, uploaded: 2, duplicateEvents: 0 });
    assert.equal(first.pending, false);
    assert.equal(first.cursorAt, '2026-12-10T11:59:00.000Z');

    // The controller restarts: the saved place is kept, so nothing old is searched again.
    state = await initializeState(pi.config, JSON.parse(await readFile(pi.config.statePath)));
    logs.push(opened(3, '2026-12-10T12:04:30.000Z'));
    const second = await publishValveEvents(pi.config, state, null, Date.parse('2026-12-10T12:05:00.000Z'));
    assert.equal(pi.searches.at(-1).startDate, '2026-12-10T11:59:00.000Z');
    assert.equal(second.lastPass.uploaded, 1);

    // The newest opening is inside the last minute, so the next pass looks at it again and the cloud keeps one copy.
    const third = await publishValveEvents(pi.config, state, null, Date.parse('2026-12-10T12:05:20.000Z'));
    assert.deepEqual(third.lastPass, { checked: 1, uploaded: 0, duplicateEvents: 1 });
    assert.equal(pi.cloud.size, 3);
    assert.deepEqual([...pi.cloud.values()].map((event) => event.pairing_name), ['Pot 12', 'Pot 13', 'Pot 12']);
  } finally { await pi.close(); }
});

test('a machine sending its record for the first time starts where the cloud\'s copy stopped', async () => {
  const pi = await machine([opened(1, '2026-12-03T23:00:00.000Z'), opened(2, '2026-12-04T05:00:00.000Z')]);
  try {
    await publishValveEvents(pi.config, { epoch: 'e1' }, null, Date.parse('2026-12-12T12:00:00.000Z'));
    assert.equal(pi.searches[0].startDate, '2026-12-04T00:09:12.000Z');
    assert.deepEqual([...pi.cloud.keys()], ['live-device:valve:device-a:e1:2']);
  } finally { await pi.close(); }
  const later = await machine([]);
  try {
    await publishValveEvents(later.config, { epoch: 'e1' }, null, Date.parse('2027-03-22T00:00:00.000Z'));
    assert.equal(later.searches[0].startDate, '2027-03-01T00:00:00.000Z');
  } finally { await later.close(); }
});

test('a long backlog is sent in full, oldest first, however many rows one search can return', async () => {
  const start = Date.parse('2026-12-04T01:00:00.000Z');
  const logs = Array.from({ length: 2500 }, (_, index) => opened(index + 1, new Date(start + index * 5 * 60 * 1000).toISOString(), index % 2 ? '8-4' : '7-3'));
  const pi = await machine(logs);
  try {
    const state = { epoch: 'e1' };
    const now = start + 2500 * 5 * 60 * 1000 + 3600 * 1000;
    let passes = 0;
    let cursor;
    do { cursor = await publishValveEvents(pi.config, state, null, now); passes += 1; } while (cursor.pending && passes < 20);
    assert.equal(cursor.pending, false);
    assert.equal(pi.cloud.size, 2500);
    assert.deepEqual([...pi.cloud.keys()].slice(0, 2), ['live-device:valve:device-a:e1:1', 'live-device:valve:device-a:e1:2']);
    assert.ok(pi.searches.every((search) => search.limit === 1000));
  } finally { await pi.close(); }
});

test('a failed send keeps its place, reports the error, and never throws into the readings loop', async () => {
  const pi = await machine([opened(1, '2026-12-10T11:00:00.000Z')], { failCloud: true });
  const stderr = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const state = { epoch: 'e1', valve: { cursorAt: '2026-12-10T10:00:00.000Z', uploadedEvents: 0, duplicateEvents: 0 } };
    const failed = await publishValveEventsSafely(pi.config, state, null);
    assert.match(failed.lastError, /device_ingest failed: 503/);
    assert.equal(state.valve.cursorAt, '2026-12-10T10:00:00.000Z');
    pi.calls.failCloud = false;
    const recovered = await publishValveEventsSafely(pi.config, state, null);
    assert.equal(recovered.lastError, null);
    assert.equal(pi.cloud.size, 1);
  } finally { process.stderr.write = stderr; await pi.close(); }
});

test('a controller whose log is too large to search in one go is read in shorter stretches until it is caught up', async () => {
  const start = Date.parse('2026-12-04T01:00:00.000Z');
  const logs = Array.from({ length: 40 }, (_, index) => opened(index + 1, new Date(start + index * 6 * 3600 * 1000).toISOString()));
  const day = 24 * 3600 * 1000;
  const pi = await machine(logs, { slowSearchMs: 1.5 * day });
  const stderr = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const state = { epoch: 'e1' };
    const now = start + 10 * day;
    let passes = 0;
    do { await publishValveEventsSafely(pi.config, state, null, now); passes += 1; } while ((state.valve.pending || state.valve.lastError) && passes < 40);
    assert.equal(state.valve.lastError, null);
    assert.equal(state.valve.pending, false);
    assert.equal(pi.cloud.size, 40);
    assert.equal(state.valve.windowMs, undefined);
    assert.ok(passes < 20, `took ${passes} passes`);
  } finally { process.stderr.write = stderr; await pi.close(); }
});
