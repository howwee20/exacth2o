// One watering rule for every machine and every screen: a pot waters only with a 0-100 % target,
// a valve opening longer than 0 and a measurement interval longer than 0. Anything else is off.
// The Pi applies the same rule in controller/cron/src/services/WateringSafety.ts
// (isWateringConfigEnabled); fixtures/watering-cases.json keeps the two in step.

/** The controller's "watering off" target. */
export const WATERING_OFF_TARGET = -999999;

export const DEFAULT_VWC_WATERING_PULSE_SECONDS = 5;

/** Limits every editor uses, for one pot or many. */
export const WATERING_LIMITS = Object.freeze({
  targetPercent: { min: 0, max: 80 },
  openSeconds: { min: 0, max: 120 },
  intervalSeconds: { min: 30, max: 3600 },
});

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

/** Takes a stored pot ({wtc_percent_limit, valve_open_time_ms, measurement_interval_ms}). */
export function wateringOn(pot) {
  if (!pot || typeof pot !== 'object') return false;
  const target = pot.wtc_percent_limit;
  const openMs = pot.valve_open_time_ms;
  const intervalMs = pot.measurement_interval_ms;
  return finite(target) && target >= 0 && target <= 100
    && finite(openMs) && openMs > 0
    && finite(intervalMs) && intervalMs > 0;
}

/**
 * What an editor should show for a stored pot. An off pot stays off: its opening is shown only
 * when it is longer than 0, never raised to 1 s.
 */
export function wateringFields(pot) {
  const on = wateringOn(pot);
  const target = pot?.wtc_percent_limit;
  const openMs = pot?.valve_open_time_ms;
  const intervalMs = pot?.measurement_interval_ms;
  return {
    on,
    targetPercent: finite(target) && target >= 0 && target <= 100 ? target : null,
    openSeconds: finite(openMs) && openMs > 0 ? openMs / 1000 : null,
    intervalSeconds: finite(intervalMs) && intervalMs > 0 ? intervalMs / 1000 : null,
  };
}

/**
 * Checks what an editor is about to save, for one pot or many. A blank field (null, undefined or '')
 * keeps the pot's current value. Returns one message per bad field; an empty object means it is fine.
 * Values are a target percent, an opening in seconds and an interval in seconds.
 * @param {{ targetPercent?: number | string | null, openSeconds?: number | string | null, intervalSeconds?: number | string | null }} [input]
 * @returns {Record<string, string>}
 */
export function wateringFieldErrors(input = {}) {
  const { targetPercent, openSeconds, intervalSeconds } = input;
  const errors = {};
  const blank = (value) => value === null || value === undefined || value === '';
  const check = (key, value, { min, max }, label, unit) => {
    if (blank(value)) return;
    const number = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(number) || number < min || number > max) {
      errors[key] = `${label} must be ${min}-${max}${unit}.`;
    }
  };
  check('targetPercent', targetPercent, WATERING_LIMITS.targetPercent, 'Target', '%');
  check('openSeconds', openSeconds, WATERING_LIMITS.openSeconds, 'Valve time', ' s');
  check('intervalSeconds', intervalSeconds, WATERING_LIMITS.intervalSeconds, 'Interval', ' s');
  return errors;
}
