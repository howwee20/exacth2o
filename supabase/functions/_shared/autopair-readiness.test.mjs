import assert from 'node:assert/strict';
import test from 'node:test';
import { autopairReadiness } from './autopair-readiness.mjs';

const now = Date.parse('2026-12-04T12:00:00Z');
const runtime = (status = {}) => ({
  controller_state: 'running',
  state_fresh_until: '2026-12-04T12:05:00Z',
  raw_status: { valve_lock: { checked: true, locked: false, reason: null }, relay_boards_missing: [], sensor_boards_dark: [], ...status },
});
const executor = { observed_at: '2026-12-04T11:59:00Z', local_api_reachable: true, dry_run: false };
const check = (rt, ex = executor) => autopairReadiness({ label: '4 Pot Testbed', runtime: rt, executor: ex, now });

test('a running, unlocked machine with every board answering is ready', () => {
  assert.deepEqual(check(runtime()), { ready: true, reasons: [], darkAdapters: [], connected: true });
});

test('a valve lock refuses AutoPair and says why', () => {
  const r = check(runtime({ valve_lock: { checked: true, locked: true, reason: 'valve watchdog: lease overrun' } }));
  assert.equal(r.ready, false);
  assert.deepEqual(r.reasons, ['Valves closing on 4 Pot Testbed: valve watchdog: lease overrun.']);
});

test('a controller that cannot say whether it is locked is never called ready', () => {
  assert.match(check(runtime({ valve_lock: undefined })).reasons[0], /needs the current controller release/);
  assert.match(check(runtime({ valve_lock: { checked: false, locked: false } })).reasons[0], /could not check its valves/);
});

test('a relay board that is not answering refuses AutoPair', () => {
  assert.deepEqual(check(runtime({ relay_boards_missing: ['0x24'] })).reasons, ['Relay board 0x24 is not answering.']);
});

test('a sensor adapter that is not answering stops its own pots, never the machine', () => {
  assert.deepEqual(check(runtime({ sensor_boards_dark: ['D30GQN2S'] })), { ready: true, reasons: [], darkAdapters: ['D30GQN2S'], connected: true });
});

test('the controller and command program must be fresh and live', () => {
  assert.deepEqual(check(null, null).reasons.slice(0, 2), ['4 Pot Testbed has not reported yet.', '4 Pot Testbed command program has not checked in recently.']);
  assert.match(check({ ...runtime(), controller_state: 'stopped' }).reasons[0], /not running/);
  assert.match(check({ ...runtime(), state_fresh_until: '2026-12-04T11:00:00Z' }).reasons[0], /not reported recently/);
  assert.match(check(runtime(), { ...executor, dry_run: true }).reasons[0], /practice mode/);
  assert.match(check(runtime(), { ...executor, local_api_reachable: false }).reasons[0], /cannot reach the controller/);
});

test('connected is false only when the controller or its command program is not reporting', () => {
  assert.equal(check(null, null).connected, false);
  assert.equal(check({ ...runtime(), controller_state: 'stopped' }).connected, false);
  assert.equal(check({ ...runtime(), state_fresh_until: '2026-12-04T11:00:00Z' }).connected, false);
  assert.equal(check(runtime(), { ...executor, observed_at: '2026-12-04T11:50:00Z' }).connected, false);
  assert.equal(check(runtime(), { ...executor, local_api_reachable: false }).connected, false);
  // Held valves, an old release, a missing board and practice mode hold back a pulse, not a study.
  assert.equal(check(runtime({ valve_lock: { checked: true, locked: true, reason: 'valve watchdog: lease overrun' } })).connected, true);
  assert.equal(check(runtime({ valve_lock: undefined })).connected, true);
  assert.equal(check(runtime({ relay_boards_missing: ['0x24'] })).connected, true);
  assert.equal(check(runtime(), { ...executor, dry_run: true }).connected, true);
});

test('on a GPIO-relay machine the relay agent\'s own lock decides, even with the watchdog clear', () => {
  // What Pi health uploads for the 4-pot testbed (controller/health valve_lock_health).
  const tripped = check(runtime({ valve_lock: { checked: true, locked: true, reason: 'GPIO relay lock: tripped' } }));
  assert.deepEqual(tripped, { ready: false, reasons: ['Valves closing on 4 Pot Testbed: GPIO relay lock: tripped.'], darkAdapters: [], connected: true });
  const unread = check(runtime({ valve_lock: { checked: false, locked: false, reason: 'the GPIO relay agent did not answer' } }));
  assert.deepEqual(unread, { ready: false, reasons: ['4 Pot Testbed could not check its valves: the GPIO relay agent did not answer.'], darkAdapters: [], connected: true });
  assert.deepEqual(check(runtime({ valve_lock: { checked: true, locked: false, reason: null } })), { ready: true, reasons: [], darkAdapters: [], connected: true });
});

test('a stopped controller takes no readings, so its silent adapters are not reported', () => {
  const stopped = { ...runtime({ sensor_boards_dark: ['D30GQN2D', 'D30GQN2E'] }), controller_state: 'STOPPED' };
  const r = check(stopped);
  assert.equal(r.ready, false);
  assert.deepEqual(r.darkAdapters, []);
  assert.deepEqual(check(runtime({ sensor_boards_dark: ['D30GQN2D'] })).darkAdapters, ['D30GQN2D']);
});
