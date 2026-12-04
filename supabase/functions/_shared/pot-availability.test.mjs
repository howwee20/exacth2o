// Run: node --test supabase/functions/_shared/pot-availability.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {RHEE_MAP as FIELD_MAP} from './fixtures/rhee-routes.mjs';
import {
  heldLabel, heldValveReason, listedPots, loadHoldingStudies, pairingHolders, potHolders, selectionConflicts, shownStudyName, studyHolds, valveIdentity,
} from './pot-availability.mjs';

// Rhee as the audit found it: Pan on 65-76 under "Huiqiao-" names, Calibration Test on 1-12, and
// six older pairings left on the valves of Pan's even pots.
const route = pot => { const row = FIELD_MAP.find(entry => entry.pot === pot); return `0x${row.relayAddress.toString(16)}:${row.channel}`; };
const zone = pot => Math.ceil(pot / 25);
const pairing = (name, pot, sensor, extra = {}) => ({name, pot_number: pot, sensor_key: sensor, valve_key: route(pot), wtc_percent_limit: -999999, valve_open_time_ms: 0, ...extra});
const panPots = Array.from({length: 12}, (_, i) => 65 + i);
const calPots = Array.from({length: 12}, (_, i) => 1 + i);
const panName = pot => `Huiqiao-Zone3-Pot${pot}`;
const oldName = pot => `Zone${zone(pot)}-Pot${pot}`;
const pan = panPots.map(pot => pairing(panName(pot), pot, `D30GQN2E:${String.fromCharCode(79 + pot - 65)}`, {wtc_percent_limit: 35, valve_open_time_ms: 4000}));
const old = [66, 68, 70, 72, 74, 76].map(pot => pairing(oldName(pot), pot, `D30GQN2D:old${pot}`));
const cal = calPots.map(pot => pairing(`Zone1-Pot${String(pot).padStart(2, '0')}`, pot, `D30GQN2D:${String.fromCharCode(64 + pot)}`));
const free49 = pairing('Zone2-Pot49', 49, 'D30GQN2D:x');
const pairings = [...cal, free49, ...pan, ...old];
const assignment = row => ({pairing_name: row.name, sensor_key_snapshot: row.sensor_key, valve_key_snapshot: row.valve_key, pot_number: row.pot_number});
const panStudy = {id: 'pan', name: 'Huiqiao Pan experiment', status: 'active', assignments: pan.map(assignment)};
const calStudy = {id: 'cal', name: 'Calibration Test', status: 'published_sensing', assignments: cal.map(assignment)};
const studies = [panStudy, calStudy];

test('a valve is one identity however its board address is written', () => {
  assert.equal(valveIdentity('0x20:18'), valveIdentity('32:18'));
  assert.equal(valveIdentity(' 0X20:18 '), '32:18');
  assert.equal(valveIdentity(''), '');
  assert.equal(valveIdentity('relay-board:2'), 'relay-board:2');
});

test('Calibration Test pots 1-12 and Pan pots 65-76 are held, each lock naming its study', () => {
  const holds = studyHolds(studies);
  for (const pot of calPots) assert.equal(heldLabel(potHolders(pot, holds, pairings, FIELD_MAP)), 'In use by Calibration Test');
  for (const pot of panPots) assert.equal(heldLabel(potHolders(pot, holds, pairings, FIELD_MAP)), 'In use by Huiqiao Pan experiment');
  assert.deepEqual(potHolders(49, holds, pairings, FIELD_MAP), []);
  assert.deepEqual(potHolders(13, holds, pairings, FIELD_MAP), []);
});

test('an older pairing name on a held valve is the same held pot', () => {
  const holds = studyHolds(studies);
  for (const alias of old) assert.deepEqual(pairingHolders(alias, holds, pairings).map(holder => holder.name), ['Huiqiao Pan experiment']);
  assert.deepEqual(selectionConflicts({studies, pairings, selectedNames: ['Zone3-Pot66', 'Zone2-Pot49']}),
    [{pairing_name: 'Zone3-Pot66', experiment_id: 'pan', experiment_name: 'Huiqiao Pan experiment'}]);
});

test('a study being edited is not locked out of its own pots, and completed studies hold nothing', () => {
  assert.deepEqual(selectionConflicts({studies, pairings, selectedNames: pan.map(row => row.name), exceptStudyId: 'pan'}), []);
  const done = [{...panStudy, status: 'completed'}, {...calStudy, status: 'archived'}];
  assert.deepEqual(selectionConflicts({studies: done, pairings, selectedNames: pairings.map(row => row.name)}), []);
});

test('a stale tab cannot claim pot 49 after another study took it', () => {
  const qa = {id: 'qa', name: 'QA Dec 2 Rhee lifecycle', status: 'published_sensing', assignments: [assignment(free49)]};
  assert.deepEqual(selectionConflicts({studies, pairings, selectedNames: ['Zone2-Pot49']}), []);
  assert.deepEqual(selectionConflicts({studies: [...studies, qa], pairings, selectedNames: ['Zone2-Pot49']}),
    [{pairing_name: 'Zone2-Pot49', experiment_id: 'qa', experiment_name: 'QA Dec 2 Rhee lifecycle'}]);
  // The same answer when the controller has since renamed the pairing: the sensor and valve still identify the pot.
  const renamed = pairings.map(row => row === free49 ? {...free49, name: 'Zone2-Pot49b'} : row);
  assert.equal(selectionConflicts({studies: [...studies, qa], pairings: renamed, selectedNames: ['Zone2-Pot49b']}).length, 1);
});

test('Pan\'s editor lists each of its twelve pots once, under the name Pan uses', () => {
  const editingPan = studyHolds(studies, {exceptStudyId: 'pan'});
  const listed = listedPots(pairings, editingPan, {keep: pan.map(row => row.name)});
  const panRows = listed.filter(row => panPots.includes(row.pairing.pot_number));
  assert.equal(panRows.length, 12);
  assert.deepEqual(panRows.map(row => row.pairing.name), pan.map(row => row.name));
  assert.ok(panRows.every(row => row.free));
  // The six older names are still there, unchanged, as aliases of the pot they share a valve with.
  const aliases = panRows.flatMap(row => row.aliases.filter(alias => alias !== row.pairing));
  assert.deepEqual(aliases.map(alias => alias.name).sort(), old.map(row => row.name).sort());
  assert.deepEqual(aliases.map(alias => alias.sensor_key).sort(), old.map(row => row.sensor_key).sort());
  // Unfiltered, the same inventory offers 43 entries; six of them were the duplicates.
  assert.equal(pairings.length - listed.length, 6);
});

test('another study sees Pan\'s pots once, locked, and cannot pick an older name', () => {
  const listed = listedPots(pairings, studyHolds(studies));
  const pot66 = listed.filter(row => row.pairing.pot_number === 66);
  assert.equal(pot66.length, 1);
  assert.equal(pot66[0].pairing.name, 'Huiqiao-Zone3-Pot66');
  assert.equal(pot66[0].free, false);
  assert.equal(pot66[0].reason, 'In use by Huiqiao Pan experiment');
  assert.equal(listed.find(row => row.pairing.name === 'Zone2-Pot49').free, true);
});

test('two pairings on a free valve are one pot, offered only when one of them is the pot\'s own', () => {
  const twoOff = [pairing('Zone1-Pot20', 20, 'A:1'), pairing('Old-Zone1-Pot20', 20, 'A:2')];
  const [ambiguous] = listedPots(twoOff, studyHolds([]));
  assert.equal(ambiguous.free, false);
  assert.equal(ambiguous.reason, 'More than one pairing uses this valve');
  const [watering] = listedPots([twoOff[0], {...twoOff[1], wtc_percent_limit: 30, valve_open_time_ms: 3000}], studyHolds([]));
  assert.equal(watering.free, true);
  assert.equal(watering.pairing.name, 'Old-Zone1-Pot20');
  const [kept] = listedPots(twoOff, studyHolds([]), {keep: ['Zone1-Pot20']});
  assert.equal(kept.free, true);
  assert.equal(kept.pairing.name, 'Zone1-Pot20');
});

test('pairings without a valve are separate pots (a sensor-only machine)', () => {
  const sensors = [{name: '96-d', sensor_key: 'D30GQN2F:d', valve_key: ''}, {name: '95-e', sensor_key: 'D30GQN2F:e', valve_key: ''}];
  assert.equal(listedPots(sensors, studyHolds([])).length, 2);
});

test('AutoPair is refused on a valve a running study holds, on a machine with or without a map', () => {
  assert.equal(heldValveReason({studies, pairings, valveKeys: [route(49), route(1)], map: FIELD_MAP}), 'Pot 1 is in use by Calibration Test.');
  assert.equal(heldValveReason({studies, pairings, valveKeys: [route(70)], map: FIELD_MAP}), 'Pot 70 is in use by Huiqiao Pan experiment.');
  assert.equal(heldValveReason({studies, pairings, valveKeys: [route(49), route(13)], map: FIELD_MAP}), null);
  assert.equal(heldValveReason({studies, pairings, valveKeys: ['36:1']}), 'Valve 36:1 is in use by Calibration Test.');
  // Each machine is judged against its own studies only.
  assert.equal(heldValveReason({studies: [], pairings: [], valveKeys: [route(1)], map: FIELD_MAP}), null);
});

test('the server reads only running studies and their current assignments, and fails closed', async () => {
  const asked = [];
  const table = rows => {
    const query = {select: columns => { asked.push(columns); return query; }, eq: () => query, in: (column, values) => { asked.push([column, values]); return Promise.resolve(rows); }};
    return query;
  };
  const db = failing => ({from: name => table(name === 'experiments'
    ? (failing ? {error: {message: 'down'}} : {data: [{id: 'cal', name: 'Calibration Test', status: 'published_sensing', current_revision_id: 'r2', visible_to_roles: ['admin', 'researcher']},
        {id: 'private', name: 'Admin trial', status: 'active', current_revision_id: 'p1', visible_to_roles: ['admin']}]})
    : {data: [{experiment_id: 'cal', revision_id: 'r2', pairing_name: 'Zone1-Pot01', pot_number: 1, sensor_key_snapshot: 'D30GQN2D:A', valve_key_snapshot: route(1)},
        {experiment_id: 'cal', revision_id: 'r1', pairing_name: 'Zone1-Pot13', pot_number: 13, sensor_key_snapshot: 'D30GQN2D:M', valve_key_snapshot: route(13)},
        {experiment_id: 'private', revision_id: 'p1', pairing_name: 'Zone1-Pot14', pot_number: 14, sensor_key_snapshot: 'D30GQN2D:N', valve_key_snapshot: route(14)}]})});
  const loaded = await loadHoldingStudies(db(false), 'project');
  // Only the current revision counts: pot 13 belonged to an earlier revision and is free.
  assert.deepEqual(loaded.map(study => [study.name, study.assignments.map(row => row.pot_number)]), [['Calibration Test', [1]], ['another active experiment', [14]]]);
  assert.deepEqual(asked.find(Array.isArray), ['status', ['published_sensing', 'activating', 'active', 'activation_failed']]);
  assert.equal(heldValveReason({studies: loaded, pairings: [], valveKeys: [route(1)], map: FIELD_MAP}), 'Pot 1 is in use by Calibration Test.');
  assert.equal(heldValveReason({studies: loaded, pairings: [], valveKeys: [route(13)], map: FIELD_MAP}), null);
  // A study a researcher cannot see still holds its pot, without being named. An administrator sees the name.
  assert.equal(heldValveReason({studies: loaded, pairings: [], valveKeys: [route(14)], map: FIELD_MAP}), 'Pot 14 is in use by another active experiment.');
  assert.equal((await loadHoldingStudies(db(false), 'project', {role: 'admin'}))[1].name, 'Admin trial');
  assert.equal(shownStudyName({name: 'Admin trial', visible_to_roles: ['admin']}), 'another active experiment');
  await assert.rejects(loadHoldingStudies(db(true), 'project'), /unavailable/);
});
