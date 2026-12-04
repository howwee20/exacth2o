// Run: node --test supabase/functions/_shared/machine-scope.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {commandMachineRefusal, commandTargets, machineOutputs} from './machine-scope.mjs';
import {RHEE_MAP as FIELD_MAP} from './fixtures/rhee-routes.mjs';
import {heldValveReason, reportedPairings} from './pot-availability.mjs';

const reported = (name, relay, channel, sensor = 'D30GQN2E:O') => ({name, Sensor: {boardSerialId: sensor.split(':')[0], address: sensor.split(':')[1]}, Valve: {relayAddress: relay, address: String(channel)}});
// Rhee's controller: pot 65 (Pan) on 0x20 channel 17, and the output of its unlinked pot 96 on 0x20 channel 38.
const rhee = {
  pairings: [reported('Huiqiao-Zone3-Pot65', '0x20', 17), reported('Zone1-Pot13', '0x24', 13, 'D30GQN2D:M')],
  valves: [{relayAddress: '0x20', address: '17'}, {relayAddress: '0x20', address: '38'}, {relayAddress: '0x24', address: '13'}],
  board_config: [{address: '0x24'}, {address: '0x20'}],
};
// Walker Pi records sensors only: no pairings with valves, no valve list, no relay boards.
const walker = {pairings: [], valves: [], board_config: []};
const water = name => ({command_type: 'manual_water', payload: {pairing_names: [name], duration_seconds: 3}});

test('a machine answers only for its own outputs', () => {
  assert.ok(machineOutputs(rhee).has('32:38'));
  assert.equal(machineOutputs(walker).size, 0);
});

test('a watering command for a Rhee pairing is refused when the request names Walker', () => {
  assert.equal(commandMachineRefusal({commands: [water('Huiqiao-Zone3-Pot65')], config: walker}), 'Huiqiao-Zone3-Pot65 is not a pairing on this machine.');
  // Walker has no row at all in the controller configuration table.
  assert.equal(commandMachineRefusal({commands: [water('Huiqiao-Zone3-Pot65')], config: null}), 'This machine has no valve controller.');
  // The same command on Rhee, where the pairing lives, passes this check.
  assert.equal(commandMachineRefusal({commands: [water('Huiqiao-Zone3-Pot65')], config: rhee}), null);
});

test("Rhee's 0x20 channel 38 cannot be paired or remapped on another machine", () => {
  const create = {command_type: 'create_pairing', payload: {name: 'Zone4-Pot96', sensor_key: 'D30GQN2F:d', valve_key: '0x20:38'}};
  assert.equal(commandMachineRefusal({commands: [create], config: walker}), 'Valve 0x20:38 is not on this machine.');
  assert.equal(commandMachineRefusal({commands: [create], config: rhee}), null);
  const bench = {pairings: [reported('Sensor One', '0x20', 1, 'D30GQN2Q:1')], valves: [1, 2, 3, 4].map(n => ({relayAddress: '0x20', address: String(n)})), board_config: []};
  assert.equal(commandMachineRefusal({commands: [create], config: bench}), 'Valve 0x20:38 is not on this machine.');
  const remap = {command_type: 'remap_pairing_valves', payload: {changes: [{pairing_name: 'Sensor One', from_valve_key: '0x20:1', to_valve_key: '0x24:13'}]}};
  assert.equal(commandMachineRefusal({commands: [remap], config: bench}), 'Valve 0x24:13 is not on this machine.');
});

test('an ambiguous pairing name is refused, and commands that open no valve are not judged here', () => {
  const twice = {...rhee, pairings: [...rhee.pairings, reported('zone1-pot13', '0x24', 14)]};
  assert.equal(commandMachineRefusal({commands: [water('Zone1-Pot13')], config: twice}), 'More than one pairing is named Zone1-Pot13 on this machine.');
  assert.equal(commandMachineRefusal({commands: [{command_type: 'update_system_state', payload: {state: 'stopped'}}], config: null}), null);
  assert.equal(commandMachineRefusal({commands: [{command_type: 'export_data', payload: {data_type: 'readings'}}], config: null}), null);
});

test('AutoPair commands are read for every pot they would touch, except the ones that put pots back', () => {
  const commands = [
    {command_type: 'update_system_state', payload: {state: 'stopped'}},
    {command_type: 'bulk_update_pairings', payload: {pairing_names: ['Zone1-Pot13'], disable_watering: true}},
    {command_type: 'restore_pairing_settings', payload: {pairings: [{pairing_name: 'Huiqiao-Zone3-Pot65', target_vwc: 35, valve_open_time_ms: 4000, measurement_interval_ms: 600000}]}},
  ];
  assert.deepEqual(commandTargets(commands, rhee.pairings, {settings: true, skip: ['restore_pairing_settings']}).valves, ['0x24:13']);
  assert.deepEqual(commandTargets(commands, rhee.pairings).valves, []);
});

test('an AutoPair pulse on a pot a running study holds is refused on submit', () => {
  const calibration = {id: 'cal', name: 'Calibration Test', status: 'published_sensing', assignments: [{pairing_name: 'Zone1-Pot13', pot_number: 13, sensor_key_snapshot: 'D30GQN2D:M', valve_key_snapshot: '0x24:13'}]};
  const targets = commandTargets([water('Zone1-Pot13')], rhee.pairings, {settings: true, skip: ['restore_pairing_settings']});
  assert.equal(heldValveReason({studies: [calibration], pairings: reportedPairings(rhee.pairings), valveKeys: targets.valves, map: FIELD_MAP}), 'Pot 13 is in use by Calibration Test.');
  assert.equal(heldValveReason({studies: [{...calibration, status: 'completed'}], pairings: reportedPairings(rhee.pairings), valveKeys: targets.valves, map: FIELD_MAP}), null);
});
