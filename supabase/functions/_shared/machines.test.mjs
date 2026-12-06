import assert from 'node:assert/strict';
import test from 'node:test';
import {assertAutocalibrationRoutes} from './installation-field-map.mjs';
import {reportedAddress, buildMachine, loadMachine, machinePotForValve, machineRoute, machineValveBlockReason, shownMachine} from './machines.mjs';
import {RHEE_DEVICE_ID as FIELD_DEVICE_ID, RHEE_MAP, RHEE_PROJECT_ID as FIELD_PROJECT_ID, RHEE_ROUTES, rheeMachine} from './fixtures/rhee-routes.mjs';

const BENCH = {projectId: 'ef09cfa5-2efe-49bb-b628-3272300092f7', deviceId: 'a3aff410ae08406cbf6a3545df4c7472'};
const routes = [1, 2, 3, 4].map(n => ({pot_number: n, status: n === 4 ? 'needs_confirmation' : 'confirmed', relay_address: 32, channel: n}));
const record = {label: '4 Pot Testbed', calibration_enabled: true, pulse_seconds: 3, single_pulse_seconds: 5, protected_pots: [3], reader_secret: 'TESTBED_OWNER_HEALTH', hold_secret: 'EXACTH2O_TESTBED_HOLD_SECRET'};
const rheeEnv = {OWNER_HEALTH_BASE_URL: 'https://rhee.example/owner-health', OWNER_HEALTH_USER: 'rhee', OWNER_HEALTH_PASSWORD: 'rhee-pass', MATT_OWNER_HEALTH_USER: 'matt', MATT_OWNER_HEALTH_PASSWORD: 'matt-pass', EXACTH2O_MANUAL_HOLD_SECRET: 'rhee-hold'};

test('Rhee is built from its record and stored routes like every machine', () => {
  const rhee = rheeMachine(rheeEnv);
  assert.equal(rhee.enabled, true);
  assert.equal(rhee.map.length, 100);
  assert.deepEqual([rhee.pulseSeconds, rhee.singlePulseSeconds], [10, 10]);
  // Its reader is its own named secret at its balena address; no Rhee-only setting is read.
  assert.deepEqual(rhee.reader, {baseUrl: `https://${FIELD_DEVICE_ID}.balena-devices.com/owner-health`, user: 'matt', password: 'matt-pass'});
  assert.equal(rhee.holdSecret, 'rhee-hold');
  assert.ok(rhee.singleProbePattern.test('A') && !rhee.singleProbePattern.test('a'));
  assert.deepEqual(machineRoute(rhee.map, 1), {key: '0x24:1', name: 'Zone1-Pot01'});
  assert.throws(() => machineRoute(rhee.map, 65), /no available verified valve route/);
});

test('Rhee without a saved record is not a machine: there is no copy in code', () => {
  const rhee = buildMachine({projectId: FIELD_PROJECT_ID, deviceId: FIELD_DEVICE_ID, env: rheeEnv});
  assert.equal(rhee.registered, false);
  assert.equal(rhee.reader, null);
  assert.deepEqual(rhee.map, []);
});

test('another machine gets its own map from its confirmed routes', () => {
  const bench = buildMachine({...BENCH, record, routes, env: {}});
  assert.equal(bench.enabled, true);
  assert.deepEqual(bench.map.map(row => row.status), ['verified', 'verified', 'protected', 'unresolved']);
  assert.deepEqual(machineRoute(bench.map, 2), {key: '0x20:2', name: 'Zone1-Pot02'});
  assert.throws(() => machineRoute(bench.map, 3), /no available verified valve route/);
  assert.throws(() => machineRoute(bench.map, 4), /no available verified valve route/);
  assert.throws(() => machineRoute(bench.map, 5), /no available verified valve route/);
  assert.equal(machinePotForValve(bench.map, '0x20:1').pot, 1);
  assert.equal(machinePotForValve(bench.map, '0x24:1'), null, "Rhee's valve is not on this machine");
  assert.equal(machineValveBlockReason(bench.map, '32:1'), null);
  assert.match(machineValveBlockReason(bench.map, '32:3'), /protected/);
  assert.match(machineValveBlockReason(bench.map, '36:1'), /no confirmed physical pot route/);
  assert.deepEqual([bench.pulseSeconds, bench.singlePulseSeconds], [3, 5]);
  assert.equal(bench.singleProbePattern, null);
});

test('Rhee applies additional per-machine protections alongside its stored map', () => {
  const rhee = buildMachine({projectId: FIELD_PROJECT_ID, deviceId: FIELD_DEVICE_ID, record: {...record, protected_pots: [1, ...Array.from({length: 12}, (_, i) => 65 + i)]}, routes: RHEE_ROUTES});
  assert.throws(() => machineRoute(rhee.map, 1), /no available verified valve route/);
  assert.throws(() => machineRoute(rhee.map, 65), /no available verified valve route/);
  assert.equal(machineRoute(rhee.map, 2).key, '0x24:2');
});

test("a machine never borrows Rhee's reader, credentials or hold secret", () => {
  const bench = buildMachine({...BENCH, record, routes, env: rheeEnv});
  assert.equal(bench.reader, null);
  assert.equal(bench.holdSecret, null);
  const own = buildMachine({...BENCH, record, routes, env: {...rheeEnv, TESTBED_OWNER_HEALTH_USER: 'bench', TESTBED_OWNER_HEALTH_PASSWORD: 'bench-pass', EXACTH2O_TESTBED_HOLD_SECRET: 'bench-hold'}});
  assert.deepEqual(own.reader, {baseUrl: `https://${BENCH.deviceId}.balena-devices.com/owner-health`, user: 'bench', password: 'bench-pass'});
  assert.equal(own.holdSecret, 'bench-hold');
  assert.ok(!JSON.stringify(shownMachine(own)).includes('bench-pass'));
});

test('calibration stays off until it is enabled and a route is confirmed', () => {
  assert.equal(buildMachine({...BENCH}).enabled, false);
  assert.match(buildMachine({...BENCH}).reason, /not set up/);
  const off = buildMachine({...BENCH, record: {...record, calibration_enabled: false, disabled_reason: 'Sensors only.'}, routes});
  assert.deepEqual([off.enabled, off.reason], [false, 'Sensors only.']);
  const noRoutes = buildMachine({...BENCH, record, routes: []});
  assert.deepEqual([noRoutes.enabled, noRoutes.reason], [false, 'No valve route is confirmed on this system yet.']);
});

test('a registered system reached through another controller is refused, never treated as a new machine', async () => {
  for (const [projectId, deviceId, saved] of [[FIELD_PROJECT_ID, BENCH.deviceId, FIELD_DEVICE_ID], [BENCH.projectId, FIELD_DEVICE_ID, BENCH.deviceId]]) {
    const rows = {machine_installations: [{...record, device_id: saved}], manual_valve_routes: routes};
    const db = {from: table => { const q = {select: () => q, eq: () => q, maybeSingle: async () => ({data: null}), then: done => done({data: rows[table] ?? []})}; return q; }};
    await assert.rejects(loadMachine(db, projectId, deviceId), /controller changed/);
  }
});

test('unsafe saved values fall back to safe ones', () => {
  const odd = buildMachine({...BENCH, record: {...record, pulse_seconds: 60, single_pulse_seconds: 0, single_probe_pattern: '(', reader_base_url: 'http://plain.example', reader_secret: 'lower-case'}, routes, env: {'lower-case_USER': 'x', 'lower-case_PASSWORD': 'y'}});
  assert.deepEqual([odd.pulseSeconds, odd.singlePulseSeconds], [7, 7]);
  assert.equal(odd.singleProbePattern, null);
  assert.equal(odd.reader, null);
});

test("autocalibration commands are judged against the machine's own routes", () => {
  const bench = buildMachine({...BENCH, record, routes});
  const blockReason = key => machineValveBlockReason(bench.map, key);
  const pairings = [
    {name: 'Sensor One', Valve: {relayAddress: '0x20', address: '1'}},
    {name: 'Sensor Three', Valve: {relayAddress: '0x20', address: '3'}},
    {name: 'Borrowed', Valve: {relayAddress: '0x24', address: '1'}},
  ];
  const water = name => [{command_type: 'manual_water', payload: {pairing_names: [name]}}];
  assert.doesNotThrow(() => assertAutocalibrationRoutes({commands: water('Sensor One'), pairings, blockReason}));
  assert.throws(() => assertAutocalibrationRoutes({commands: water('Sensor Three'), pairings, blockReason}), /protected/);
  assert.throws(() => assertAutocalibrationRoutes({commands: water('Borrowed'), pairings, blockReason}), /no confirmed physical pot route/);
  assert.throws(() => assertAutocalibrationRoutes({commands: [{command_type: 'delete_pairing', payload: {}}], pairings, blockReason}), /not part of autocalibration/);
});

test('a machine without a fixed address uses the one it reported in the last minutes, and only if set up to', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const state = (url, seconds) => ({raw_status: {controller_url: url}, state_observed_at: new Date(now - seconds * 1000).toISOString()});
  const url = 'https://a-b.trycloudflare.com';
  assert.equal(reportedAddress(state(url, 30), now), url);
  assert.equal(reportedAddress(state(url, 200), now), null);
  assert.equal(reportedAddress(state('https://evil.example', 30), now), null);
  assert.equal(reportedAddress(state(url + '.evil.example', 30), now), null);
  assert.equal(reportedAddress(null, now), null);
  const at = extra => buildMachine({...BENCH, record: {...record, reader_base_url: null, ...extra}, routes, reported: url}).controllerBase;
  assert.equal(at({reports_address: true}), url);
  assert.notEqual(at({}), url);
  assert.equal(buildMachine({...BENCH, record: {...record, reader_base_url: null, reports_address: true}, routes}).controllerBase, null);
});

test('a machine that has gone quiet is waited for, not treated as having no reader', () => {
  const quiet = extra => buildMachine({...BENCH, record: {...record, reader_base_url: null, ...extra}, routes}).quiet;
  assert.equal(quiet({reports_address: true}), true);
  assert.equal(quiet({}), false);
  assert.equal(buildMachine({...BENCH, record: {...record, reader_base_url: null, reports_address: true}, routes, reported: 'https://a.trycloudflare.com'}).quiet, false);
});
test('new installations use seven seconds without altering explicit shorter hardware profiles',()=>{
  const {pulse_seconds:unused,single_pulse_seconds:single,...defaults}=record;
  const standard=buildMachine({...BENCH,record:defaults,routes});
  assert.deepEqual([standard.pulseSeconds,standard.singlePulseSeconds],[7,7]);
});
