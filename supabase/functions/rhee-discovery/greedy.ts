// One row per confirmed irrigation event. Save only scores that could
// compete with the weakest proposal. The full readings stay in the trace.
import { adaptivePolicy } from "../_shared/adaptive-sweep.mjs";
import { autoPairPolicy, twoSweep } from "../_shared/two-sweep.mjs";
import type { Sample } from "./model.ts";

const minimum = 0.03, separation = 2, epsilon = 1e-9;
export type GreedyRow = {
  pot: number;
  scores: Record<string, number>;
  candidate?: string;
  spikes: string[];
};

export function scorePulse(
  pot: number,
  keys: string[],
  before: Record<string, Sample[]>,
  after: Record<string, Sample[]>,
  opened: number,
  closed: number,
  due: number,
  early: Record<string, Sample[]> = {},
): GreedyRow {
  const row: GreedyRow = { pot, scores: {}, spikes: [] };
  const result = twoSweep(keys, before, after, opened, due);
  if (
    !Number.isSafeInteger(closed) || !Number.isSafeInteger(opened) ||
    Math.abs(closed - opened - autoPairPolicy.pulseSeconds * 1000) > 500 ||
    due !== closed + autoPairPolicy.waitAfterCloseMs || !keys.length ||
    result.missing.length || result.comparisons.length !== keys.length
  ) {
    throw Error("Incomplete or mistimed pulse window.");
  }
  for (const { key, mean, deltas } of result.comparisons) {
    const b = before[key], a = after[key];
    if (
      [...a, ...b].some((x) =>
        !Number.isSafeInteger(x.c) || !Number.isFinite(x.raw) || x.raw! <= 0
      ) ||
      Math.abs(b[1].v - b[0].v) > 0.1 + epsilon
    ) throw Error("Invalid reading or unstable baseline.");
    const rise = Math.min(...deltas);
    if (rise + epsilon >= minimum / separation) row.scores[key] = rise;
    if (
      [...(early[key] ?? []), ...a].some((x) =>
        x.v - mean + epsilon >= adaptivePolicy.minimum
      ) &&
      rise + epsilon < adaptivePolicy.minimum
    ) row.spikes.push(key);
  }
  const [top] = Object.keys(row.scores).sort((a, b) =>
    row.scores[b] - row.scores[a]
  );
  if (!top) return row;
  const b = before[top], raw = (b[0].raw! + b[1].raw!) / 2;
  const floor = Math.max(
    keys.length === 1 ? autoPairPolicy.minRiseVwcPoints : minimum,
    adaptivePolicy.driftFactor * Math.abs(b[1].v - b[0].v),
  );
  if (
    row.scores[top] + epsilon >= floor &&
    after[top].every((x) => x.raw! > raw) &&
    !row.spikes.length
  ) row.candidate = top;
  return row;
}

// Rank all pulses again when a new row arrives. The two-sided margin is
// against the original alternatives, including those already claimed. Never
// assign a runner-up by elimination or break a tie by valve order.
export function greedyMatches(rows: GreedyRow[]) {
  const used = new Set<string>(), selected = new Map<number, string>();
  const edges = rows.flatMap((r) =>
    r.candidate
      ? [{ pot: r.pot, key: r.candidate, score: r.scores[r.candidate], row: r }]
      : []
  );
  for (
    const { pot, key, score, row } of edges.sort((a, b) => b.score - a.score)
  ) {
    if (selected.has(pot) || used.has(key)) continue;
    const competes = (other: number) =>
      other * separation > score + epsilon ||
      other + epsilon >= adaptivePolicy.minimum;
    if (
      Object.keys(row.scores).some((k) =>
        k !== key && competes(row.scores[k])
      ) ||
      rows.some((r) =>
        r !== row && (r.spikes.includes(key) || competes(r.scores[key] ?? 0))
      )
    ) continue;
    selected.set(pot, key);
    used.add(key);
  }
  return selected;
}
