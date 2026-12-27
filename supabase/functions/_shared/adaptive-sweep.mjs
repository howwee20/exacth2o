/// <reference types="./adaptive-sweep.d.mts" />
import {autoPairPolicy, twoSweep} from "./two-sweep.mjs";

// The two full timed sweeps and their acquisition checks are shared with legacy runs.
// A score is an observed separation, never a probability of a correct physical route.
export const adaptivePolicy = Object.freeze({
  version: 1, minimum: 0.10, noiseFactor: 6, driftFactor: 3, separation: 4,
});
const epsilon = 1e-9;
function median(xs) {
  const a = [...xs].sort((x, y) => x - y);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
}
export function adaptiveSweep(keys, before, after, opened, due) {
  const legacy = twoSweep(keys, before, after, opened, due);
  const hold = reason => ({...legacy, winner: null, reason, adaptive: null});
  if (!keys.length || legacy.missing.length || legacy.comparisons.length !== keys.length) return hold(legacy.reason);
  const drift = keys.map(k => before[k][1].v - before[k][0].v);
  if (drift.some(x => Math.abs(x) > 0.10 + epsilon)) return hold("Unstable baseline");
  const center = median(drift);
  const noise = 1.4826 * median(drift.map(x => Math.abs(x - center)));
  const floor = Math.max(adaptivePolicy.minimum, adaptivePolicy.noiseFactor * noise);
  const ranked = legacy.comparisons.map(({key, deltas}, i) => {
    const base = (before[key][0].raw + before[key][1].raw) / 2;
    const raw = after[key].map(s => s.raw - base);
    return {key, deltas, raw, rise: Math.min(...deltas), drift: Math.abs(drift[i])};
  }).sort((a,b) => b.rise - a.rise);
  const [top,...others] = ranked;
  // Without a competitor we still need positive evidence at the original absolute floor.
  const required = Math.max(floor, adaptivePolicy.driftFactor * top.drift,
    others.length ? 0 : autoPairPolicy.minRiseVwcPoints);
  if (keys.some(k => [...before[k],...after[k]].some(s => !Number.isFinite(s.raw) || s.raw <= 0))) {
    return hold("Missing raw reading");
  }
  if (top.rise + epsilon < required) return hold("No sustained rise above noise");
  if (others.some(r => r.rise + epsilon >= floor)) return hold("Multiple probes rose");
  for (const pass of [0,1]) {
    const rival = Math.max(0, ...others.map(r => r.deltas[pass]));
    if (top.deltas[pass] + epsilon < adaptivePolicy.separation * rival) return hold("Competing probe response");
    if (top.raw[pass] <= Math.max(0, ...others.map(r => r.raw[pass]))) return hold("Raw response disagrees");
  }
  // A wet probe can settle down towards a plateau. Its own decrease need not
  // force the entire fleet through another pair of scans. Never fast-track a
  // moving peer, a rising transient, or a peak that has already lost over half.
  const falling = top.deltas[0] - top.deltas[1] > 0.10 + epsilon &&
    top.deltas[1] >= top.deltas[0] / 2 && others.length > 0;
  return {...legacy, winner: top.key, reason: "Matched", adaptive: {
    required, noise, runnerUp: others[0]?.rise ?? null, falling,
    review: legacy.winner !== top.key || falling,
  }};
}
