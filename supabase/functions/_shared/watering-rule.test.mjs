import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { wateringFieldErrors, wateringFields, wateringOn } from './watering-rule.mjs';

const cases = JSON.parse(readFileSync(new URL('./fixtures/watering-cases.json', import.meta.url), 'utf8'));
const pot = (c) => ({ wtc_percent_limit: c.target, valve_open_time_ms: c.openMs, measurement_interval_ms: c.intervalMs });

test('every shared case gives the same on/off answer as the Pi', () => {
  for (const c of cases) assert.equal(wateringOn(pot(c)), c.on, c.name);
});

test('an off pot opens as off and its 0 s opening is never raised to 1 s', () => {
  const fields = wateringFields({ wtc_percent_limit: 40, valve_open_time_ms: 0, measurement_interval_ms: 600000 });
  assert.deepEqual(fields, { on: false, targetPercent: 40, openSeconds: null, intervalSeconds: 600 });
  assert.equal(wateringFields({ wtc_percent_limit: -999999, valve_open_time_ms: 5000, measurement_interval_ms: 600000 }).targetPercent, null);
});

test('one pot or many: blank keeps the current value, and the limits are the same', () => {
  assert.deepEqual(wateringFieldErrors({}), {});
  assert.deepEqual(wateringFieldErrors({ targetPercent: '', openSeconds: null, intervalSeconds: undefined }), {});
  assert.deepEqual(wateringFieldErrors({ targetPercent: 40, openSeconds: 0, intervalSeconds: 600 }), {});
  assert.deepEqual(Object.keys(wateringFieldErrors({ targetPercent: 101, openSeconds: 121, intervalSeconds: 29 })),
    ['targetPercent', 'openSeconds', 'intervalSeconds']);
  assert.equal(wateringFieldErrors({ openSeconds: 'abc' }).openSeconds, 'Valve time must be 0-120 s.');
});
