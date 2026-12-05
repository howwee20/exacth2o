import { supabase } from "./supabase";
import { bucketRequestPlan, type PotBucket, type ResolvedWindow } from "./workbenchModel";

// ---------------------------------------------------------------- aggregates

export type FetchStats = { requests: number; rows: number; bytes: number; failed: number; ms: number };
export const emptyStats = (): FetchStats => ({ requests: 0, rows: 0, bytes: 0, failed: 0, ms: 0 });

type BucketRow = {
  pairing_name: string;
  bucket_start: string;
  readings: number;
  excluded: number;
  vwc_mean: number | null;
  raw_mean: number | null;
  temperature_mean: number | null;
  ec_mean: number | null;
};

async function inBatches<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>) {
  const out: R[] = [];
  for (let index = 0; index < items.length; index += size) {
    out.push(...(await Promise.all(items.slice(index, index + size).map(run))));
  }
  return out;
}

/**
 * Per-pot bucket aggregates for a window, in calls of at most 1000 rows (the API's page size).
 * A failed call is counted, not hidden: the caller reports incomplete data.
 */
export async function loadReadingBuckets(
  input: { projectId: string; deviceId: string; pairingNames: readonly string[]; window: Pick<ResolvedWindow, "queryStartMs" | "endMs" | "bucketMs">; exclusions: unknown[] },
  stats: FetchStats = emptyStats(),
) {
  const started = performance.now();
  const plan = bucketRequestPlan(input.pairingNames, input.window);
  const results = await inBatches(plan, 4, async (call) => {
    stats.requests += 1;
    const { data, error } = await supabase.rpc("portal_reading_buckets", {
      p_project_id: input.projectId,
      p_device_id: input.deviceId,
      p_pairing_names: call.pairingNames,
      p_start: new Date(call.startMs).toISOString(),
      p_end: new Date(call.endMs).toISOString(),
      p_bucket_seconds: Math.round(input.window.bucketMs / 1000),
      p_exclusions: input.exclusions,
    });
    if (error) {
      stats.failed += 1;
      return [] as BucketRow[];
    }
    const rows = (data ?? []) as BucketRow[];
    stats.rows += rows.length;
    stats.bytes += JSON.stringify(rows).length;
    return rows;
  });
  stats.ms += performance.now() - started;
  return results.flat().map((row): PotBucket => ({
    pairingName: row.pairing_name,
    startMs: Date.parse(row.bucket_start),
    readings: row.readings,
    excluded: row.excluded,
    values: { vwc: row.vwc_mean, raw: row.raw_mean, temperature: row.temperature_mean, ec: row.ec_mean },
  }));
}

export type ValveBucket = { pairingName: string; startMs: number; openings: number; commandedOpenMs: number };

/** Valve openings the controller recorded, per pot and bucket (controller events, not water). */
export async function loadValveOpenBuckets(
  input: { projectId: string; deviceId: string; pairingNames: readonly string[]; window: Pick<ResolvedWindow, "queryStartMs" | "endMs" | "bucketMs"> },
  stats: FetchStats = emptyStats(),
) {
  const plan = bucketRequestPlan(input.pairingNames, input.window);
  const results = await inBatches(plan, 4, async (call) => {
    stats.requests += 1;
    const { data, error } = await supabase.rpc("portal_valve_open_buckets", {
      p_project_id: input.projectId,
      p_device_id: input.deviceId,
      p_pairing_names: call.pairingNames,
      p_start: new Date(call.startMs).toISOString(),
      p_end: new Date(call.endMs).toISOString(),
      p_bucket_seconds: Math.round(input.window.bucketMs / 1000),
    });
    if (error) {
      stats.failed += 1;
      return [] as { pairing_name: string; bucket_start: string; openings: number; commanded_open_ms: number }[];
    }
    const rows = (data ?? []) as { pairing_name: string; bucket_start: string; openings: number; commanded_open_ms: number }[];
    stats.rows += rows.length;
    stats.bytes += JSON.stringify(rows).length;
    return rows;
  });
  return results.flat().map((row): ValveBucket => ({
    pairingName: row.pairing_name,
    startMs: Date.parse(row.bucket_start),
    openings: row.openings,
    commandedOpenMs: Number(row.commanded_open_ms) || 0,
  }));
}
