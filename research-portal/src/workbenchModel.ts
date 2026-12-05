/** Shared bucket shapes and request planning for the history view. Pure: no network, no DOM. */
import { type Measure } from "./waterline";

// ---------------------------------------------------------------- window and buckets

export type ResolvedWindow = {
  /** First bucket start sent to the server (aligned to the origin). */
  queryStartMs: number;
  endMs: number;
  bucketMs: number;
  /** Bucket boundaries fall on originMs + k × bucketMs; for an aligned comparison, the event. */
  originMs: number;
  aligned: boolean;
  /** True when the requested window was cut to the longest allowed. */
  clipped: boolean;
};

/** Calls of at most `rowLimit` pot-buckets each: pots split into chunks, long windows into segments. */
export function bucketRequestPlan(pairingNames: readonly string[], window: Pick<ResolvedWindow, "queryStartMs" | "endMs" | "bucketMs">, rowLimit = 1000) {
  const plan: { pairingNames: string[]; startMs: number; endMs: number }[] = [];
  const segmentSpan = Math.min(rowLimit * window.bucketMs, Math.max(window.bucketMs, Math.floor(120 * 86400000 / window.bucketMs) * window.bucketMs));
  for (let segmentStart = window.queryStartMs; segmentStart < window.endMs; segmentStart += segmentSpan) {
    const segmentEnd = Math.min(window.endMs, segmentStart + segmentSpan);
    const buckets = Math.ceil((segmentEnd - segmentStart) / window.bucketMs);
    const perCall = Math.max(1, Math.floor(rowLimit / Math.max(1, buckets)));
    for (let index = 0; index < pairingNames.length; index += perCall) {
      plan.push({ pairingNames: pairingNames.slice(index, index + perCall), startMs: segmentStart, endMs: segmentEnd });
    }
  }
  return plan;
}

// ---------------------------------------------------------------- statistics

export type PotBucket = {
  pairingName: string;
  startMs: number;
  readings: number;
  excluded: number;
  values: Record<Measure, number | null>;
};
