// Reconcile completed AutoPair trials without opening a valve. A delayed pulse
// cannot be proved impossible from VWC alone. Recovered matches always require
// explicit review, even when every remaining pot is resolved on a later retry.
import { adaptivePolicy, adaptiveSweep } from "../_shared/adaptive-sweep.mjs";
import { autoPairPolicy } from "../_shared/two-sweep.mjs";
import type { Match, Sample } from "./model.ts";

export const LATE_MS = 10 * 60_000;
type Trial = {
  pot: number;
  seconds: number;
  single?: boolean;
  command: string;
  before: Record<string, Sample[]>;
  after: Record<string, Sample[]>;
  queuedAt: number;
  openedAt?: number;
  closedAt?: number;
  acknowledgedAt?: number;
  baselinePasses?: number;
  recheckAt?: number;
  comparisonPasses?: number;
  eligible?: string[];
};
export type HeldMatch = { match: Match; sources: number[]; reason: string };
export type WeakSignal = {
  key: string;
  peak: number;
  median: number;
  readings: number;
  sustained: boolean;
};
type Window = {
  pot: number;
  opened: number;
  closed: number;
  last: number;
  trace: Trial;
  lateGap?: string;
  winner: string | null;
  delta?: number;
  quiet: boolean;
  weak?: WeakSignal;
};

function median(a: number[]) {
  const v = [...a].sort((x, y) => x - y);
  return (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2;
}
const mean = (b: Sample[]) => (b[0].v + b[1].v) / 2;
const valid = (a: Sample) =>
  Number.isSafeInteger(a.c) &&
  Number.isFinite(a.v) && Number.isFinite(a.raw) && a.raw! > 0;

// This lower band is diagnostic only. An isolated peak, drifting baseline,
// common movement across sensors or raw disagreement is not a weak wetting signal.
function weakSignal(
  t: Trial,
  timed: Record<string, Sample[]>,
): WeakSignal | undefined {
  const rows = Object.entries(timed).map(([key, points]) => {
    const b = t.before[key],
      initial = mean(b),
      raw = (b[0].raw! + b[1].raw!) / 2;
    const changes = points.map((s) => s.v - initial);
    return {
      key,
      changes,
      raw: points.map((s) => s.raw! - raw),
      drift: Math.abs(b[0].v - b[1].v),
      median: median(changes),
      peak: Math.max(...changes),
    };
  }).sort((a, b) => b.median - a.median);
  if (rows.length < 5) return;
  const [best, ...peers] = rows;
  const center = median(rows.map((x) => x.median));
  const noise = 1.4826 * median(rows.map((x) => Math.abs(x.median - center)));
  const lead = best.median - center;
  const runner = Math.max(0, peers[0].median);
  if (
    best.peak < Math.max(0.03, 4 * noise) ||
    best.median < Math.max(0.015, 3 * best.drift, 1.5 * runner) ||
    lead < 2 * noise || best.changes.some((v) => v <= best.drift) ||
    best.raw.some((v) => v <= 0) ||
    peers.some((x) => median(x.raw) >= median(best.raw) || x.peak >= best.peak)
  ) return;
  return {
    key: best.key,
    peak: best.peak,
    median: best.median,
    readings: best.changes.length,
    sustained: best.changes.length >= 4 && Math.min(...best.changes) >= 0.03 &&
      lead >= adaptivePolicy.noiseFactor * noise &&
      best.median >= adaptivePolicy.separation * runner,
  };
}

// Use acquisition times, not the order in which an HTTP response arrived.
// Fully observed negatives must include a *later* sample from every probe.
// Winners must come from the original two confirmations, never a later round.
export function inspectWindow(t: Trial, missing?: string): Window | undefined {
  const { eligible: keys, openedAt: opened, closedAt: closed, recheckAt: due } =
    t;
  if (
    !keys?.length || new Set(keys).size !== keys.length || !t.command ||
    t.single ||
    !opened || !closed || !due || !t.queuedAt || !t.acknowledgedAt ||
    ![opened, closed, due, t.queuedAt, t.acknowledgedAt].every(
      Number.isSafeInteger,
    ) ||
    t.queuedAt > opened + 1000 || closed > t.acknowledgedAt + 1000 ||
    t.seconds !== autoPairPolicy.pulseSeconds ||
    Math.abs(closed - opened - 1000 * t.seconds) > 500 ||
    due !== closed + autoPairPolicy.waitAfterCloseMs ||
    t.baselinePasses !== 2 || t.comparisonPasses !== 2 ||
    keys.length !== Object.keys(t.before).length ||
    keys.length !== Object.keys(t.after).length
  ) return;
  const timed: Record<string, Sample[]> = Object.create(null);
  const first: Record<string, Sample[]> = Object.create(null);
  const seen = new Set<string>();
  let late = true, last = closed;
  for (const key of keys) {
    const b = t.before[key], a = t.after[key];
    if (
      b?.length !== 2 || !a?.length || !b.every(valid) ||
      b[0].c! >= b[1].c! || b[1].c! >= opened ||
      Math.abs(b[1].v - b[0].v) > 0.10 ||
      a.some((x, j) =>
        !valid(x) || x.c! < opened || (j > 0 && x.c! <= a[j - 1].c!)
      )
    ) return;
    timed[key] = a.filter((x) => x.c! >= due);
    first[key] = timed[key].slice(0, 2);
    if (first[key].length !== 2) return;
    if (a.some((x) => x.v - mean(b) >= adaptivePolicy.minimum - 1e-9)) {
      seen.add(key);
    }
    if (timed[key].length < 3 || a.at(-1)!.c! < closed + LATE_MS) late = false;
    last = Math.max(last, a.at(-1)!.c!);
  }
  // A failed final read cannot support a winner for this outlet. It can
  // still provide negative evidence for a *different* sensor later. Require
  // two full initial sweeps, a full third sweep and exactly one missing last
  // sample from the fourth (or a later even) sweep. Never fill that gap.
  if (missing !== undefined) {
    const n = timed[missing]?.length;
    if (
      !n || n < 3 || n % 2 !== 1 || seen.size > 1 || keys.length < 2 ||
      keys.some((k) =>
        k !== missing && (timed[k].length !== n + 1 ||
          timed[k].at(-1)!.c! < closed + LATE_MS)
      )
    ) return;
    return {
      pot: t.pot,
      opened,
      closed,
      last,
      trace: t,
      quiet: false,
      winner: null,
      lateGap: missing,
      weak: weakSignal(t, timed),
    };
  }
  const result = adaptiveSweep(keys, t.before, first, opened, due);
  const winner = seen.size === 1 && result.winner && seen.has(result.winner)
    ? result.winner
    : null;
  const quiet = late && !seen.size;
  return {
    pot: t.pot,
    opened,
    closed,
    last,
    trace: t,
    quiet,
    winner,
    delta: winner
      ? Math.min(...first[winner].map((s) => s.v - mean(t.before[winner])))
      : undefined,
    weak: quiet ? weakSignal(t, timed) : undefined,
  };
}

// Resolve only negative source windows with physical timing and continuous
// coverage of this specific sensor. A missed sample, real conflict, ambiguous
// spike or rising baseline must keep the hold. Never infer from pot order.
export function isolatedResponse(
  held: HeldMatch,
  windows: Map<number, Window>,
): boolean {
  const { match, sources, reason } = held, key = match.sensorKey;
  const trial = windows.get(match.pot);
  if (
    reason !== "Matched" || match.installed || !sources.length || !trial ||
    trial.winner !== key ||
    !Number.isFinite(match.delta) || Math.abs(trial.delta! - match.delta) > 1e-8
  ) return false;
  const baseline = trial.trace.before[key];
  if (Math.abs(baseline[1].v - baseline[0].v) > 0.04) return false;
  return sources.every((pot) => {
    const prior = windows.get(pot);
    // A rapid scan immediately at the ten-minute boundary cannot rule out a
    // late response that would appear during the next two one-minute checks.
    // Require observed coverage through that interval before relaxing a hold.
    if (
      !prior || (!prior.quiet && !prior.lateGap) ||
      prior.last <
        prior.closed + LATE_MS + 2 * autoPairPolicy.waitAfterCloseMs ||
      prior.last >= trial.opened || prior.weak?.key === key ||
      prior.trace.command === trial.trace.command ||
      prior.closed + LATE_MS > baseline[1].c!
    ) return false;
    // Never use the partial trace as a baseline. The candidate must have
    // independently stayed quiet through the late window and been measured
    // twice again before the next valve opened.
    if (
      prior.lateGap && (prior.lateGap === key || baseline[0].c! <= prior.last)
    ) return false;
    const a = prior.trace.after[key], b = prior.trace.before[key];
    if (!a || !b || a.at(-1)!.c! > baseline[1].c!) return false;
    return a.every((x) => Math.abs(x.v - mean(b)) <= 0.04);
  });
}
