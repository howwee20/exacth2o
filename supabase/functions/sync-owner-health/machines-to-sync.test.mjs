import test from 'node:test';
import assert from 'node:assert/strict';
import {machinesToSync} from './machines-to-sync.mjs';
import {RHEE_DEVICE_ID, RHEE_PROJECT_ID, RHEE_ROUTES} from '../_shared/fixtures/rhee-routes.mjs';

const BENCH = {project_id: 'ef09cfa5-2efe-49bb-b628-3272300092f7', device_id: 'a3aff410ae08406cbf6a3545df4c7472'};
const RHEE = {project_id: RHEE_PROJECT_ID, device_id: RHEE_DEVICE_ID};
const WALKER = {project_id: '33333333-3333-4333-8333-333333333331', device_id: 'balena:a1c4ace2b367fbee8521f1aff6a6329b'};
const records = {
  [RHEE.project_id]: {...RHEE, label: 'Rhee', calibration_enabled: true, reader_secret: 'MATT_OWNER_HEALTH'},
  [BENCH.project_id]: {...BENCH, label: '4 Pot Testbed', calibration_enabled: true, reader_secret: 'EXACTH2O_TESTBED_READER', reports_address: true},
  [WALKER.project_id]: {...WALKER, label: 'Walker Pi', reader_secret: 'EXACTH2O_WALKER_READER', reports_address: true},
};
const now = new Date().toISOString();
function db() {
  const asked = [];
  const from = table => {
    const filters = {};
    const q = {
      select: () => q,
      eq: (column, value) => { filters[column] = value; return q; },
      maybeSingle: async () => ({data: rows(table, filters)[0] ?? null}),
      then: done => done({data: rows(table, filters)}),
    };
    asked.push(table);
    return q;
  };
  const rows = (table, f) => {
    const match = row => Object.entries(f).every(([k, v]) => row[k] === v || (k === 'id' && row.id === v));
    if (table === 'machine_installations') return Object.values(records).filter(match);
    if (table === 'manual_valve_routes') return f.project_id === RHEE.project_id ? RHEE_ROUTES : [];
    if (table === 'projects') return [{id: f.id, organization_id: '11111111-1111-4111-8111-111111111111'}];
    if (table === 'device_runtime_state') {
      if (f.project_id === RHEE.project_id) return [{device_name: 'plain-feather'}];
      if (f.project_id === BENCH.project_id) return [{device_name: '4 Pot Testbed', raw_status: {controller_url: 'https://bench-x.trycloudflare.com'}, state_observed_at: now}];
      return [];
    }
    return [];
  };
  return {from, asked};
}
const env = {MATT_OWNER_HEALTH_USER: 'matt', MATT_OWNER_HEALTH_PASSWORD: 'm', EXACTH2O_TESTBED_READER_USER: 'bench', EXACTH2O_TESTBED_READER_PASSWORD: 'b'};

test('a scheduled sync reads every machine that can be read, each with its own address and login', async () => {
  const found = await machinesToSync(db(), {}, env);
  assert.deepEqual(found.map(m => [m.label, m.baseUrl, m.user, m.deviceName]), [
    ['Rhee', `https://${RHEE_DEVICE_ID}.balena-devices.com/owner-health`, 'matt', 'plain-feather'],
    ['4 Pot Testbed', 'https://bench-x.trycloudflare.com', 'bench', '4 Pot Testbed'],
  ]);
});

test('a machine without its own login or address is left out, never given another machine\'s', async () => {
  const found = await machinesToSync(db(), {}, {MATT_OWNER_HEALTH_USER: 'matt', MATT_OWNER_HEALTH_PASSWORD: 'm'});
  assert.deepEqual(found.map(m => m.label), ['Rhee']);
});

test('a request naming one machine reads only that machine', async () => {
  assert.deepEqual((await machinesToSync(db(), BENCH, env)).map(m => m.label), ['4 Pot Testbed']);
  assert.deepEqual(await machinesToSync(db(), {project_id: BENCH.project_id}, env), []);
  assert.deepEqual(await machinesToSync(db(), {project_id: BENCH.project_id, device_id: RHEE.device_id}, env), []);
});
