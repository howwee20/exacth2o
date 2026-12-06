// What a Walker study page shows, worked out from Walker's own readings: the study's whole period,
// the part of it the live feed cannot supply, its history entries and its three separate states
// (is the machine reporting, are this study's pots reporting, is a value plausible).
import { potRangeText } from "../experimentFactors";
import type { HomeException } from "../homeExceptions";
import { freshnessThresholds } from "../measurementFreshness";
import type { ChartPoint, ChartSeries, TimeBounds } from "../portalTypes";
import type { RecordItem } from "../recordModel";
import { isRecordedAt } from "../recording";
import type { PairingRow, SensorReading } from "../types";
import { walkerRecording, type WalkerPlan, type WalkerPortalExperiment } from "../walkerExperiments";

const minute = 60_000;
const hour = 60 * minute;
export const walkerSystemName = "Walker Pi";
export const walkerTraceName = (sensorId: number) => `walker-sensor-${sensorId}`;

const time = (value?: string | null) => { const ms = value ? Date.parse(value) : Number.NaN; return Number.isFinite(ms) ? ms : null; };

/** The study's entire period: its start to its end, or to now while it runs. Days without readings are part of it. */
export function walkerStudyBounds(study: Pick<WalkerPortalExperiment, "started_at" | "ended_at">, nowMs: number): TimeBounds | null {
  const startMs = time(study.started_at);
  if (startMs == null) return null;
  const endMs = time(study.ended_at) ?? nowMs;
  return { startMs, endMs: Math.max(endMs, startMs + minute) };
}

/** The stretch of the study older than the live window. The live feed never reaches it; stored readings do. */
export function walkerArchiveWindow(study: Pick<WalkerPortalExperiment, "started_at" | "ended_at">, liveStartMs: number): TimeBounds | null {
  const startMs = time(study.started_at);
  if (startMs == null || !Number.isFinite(liveStartMs)) return null;
  const endMs = Math.min(time(study.ended_at) ?? Infinity, liveStartMs);
  return endMs - startMs > minute ? { startMs, endMs } : null;
}

/** Bucket width that keeps a long study to a few hundred points a pot, never finer than the live feed's. */
export function walkerArchiveBucketMs(window: TimeBounds, liveBucketMs: number) {
  return Math.max(minute, liveBucketMs, Math.ceil((window.endMs - window.startMs) / 600 / minute) * minute);
}

/**
 * Stored readings as trace points for the graph, averaged into buckets. Only readings inside the
 * study's record are used: nothing from a recording pause, after a stop or outside its dates.
 * The stored rows are untouched; the export reads them itself.
 */
export function walkerArchivePoints(
  readings: readonly SensorReading[],
  study: WalkerPortalExperiment,
  window: TimeBounds,
  bucketMs: number,
  idByName?: ReadonlyMap<string,number>,
): Map<string, ChartPoint[]> {
  const recording = walkerRecording(study);
  const floor = new Map(study.walker_study_probe_matches?.map(m=>[m.source_sensor_id, Date.parse(m.opened_at)]));
  const seen = new Set<number>();
  const buckets = new Map<string, Map<number, { sum: number; count: number; reading: SensorReading }>>();
  for (const reading of readings) {
    const at = Date.parse(reading.device_recorded_at), value = reading.calibrated_value;
    if (!Number.isFinite(at) || typeof value !== "number" || !Number.isFinite(value) || seen.has(reading.id)) continue;
    if (at < (floor.get(idByName?.get(reading.pairing_name) ?? -1) ?? -Infinity)) continue;
    if (at < window.startMs || at >= window.endMs || !isRecordedAt(at, recording)) continue;
    seen.add(reading.id);
    const pot = buckets.get(reading.pairing_name) ?? new Map();
    const key = Math.floor(at / bucketMs) * bucketMs;
    const bucket = pot.get(key) ?? { sum: 0, count: 0, reading };
    bucket.sum += value; bucket.count += 1;
    pot.set(key, bucket); buckets.set(reading.pairing_name, pot);
  }
  return new Map([...buckets].map(([name, pot]) => [name, [...pot].sort(([a], [b]) => a - b).map(([timestampMs, bucket]) => {
    const value = bucket.sum / bucket.count;
    // A bucket of one reading is that reading, at its own time.
    return bucket.count === 1 ? { timestampMs: Date.parse(bucket.reading.device_recorded_at), value, reading: bucket.reading }
      : { timestampMs, value, reading: { ...bucket.reading, calibrated_value: value, device_recorded_at: new Date(timestampMs).toISOString() } };
  })]));
}

/** One ascending run of points, one per time; a later list wins where two share a time. */
export function mergeTracePoints(...lists: (readonly ChartPoint[] | undefined)[]): ChartPoint[] {
  const byTime = new Map<number, ChartPoint>();
  for (const list of lists) for (const point of list ?? []) byTime.set(point.timestampMs, point);
  return [...byTime.values()].sort((a, b) => a.timestampMs - b.timestampMs);
}

/**
 * Live points seen so far, from `fromMs` on. The live window slides forward with every check; holding
 * what it already delivered keeps the join with the stored readings closed while the page stays open.
 */
export function holdLivePoints(previous: ReadonlyMap<string, ChartPoint[]>, live: readonly ChartSeries[], fromMs: number) {
  const next = new Map<string, ChartPoint[]>();
  for (const series of live) {
    next.set(series.name, mergeTracePoints(previous.get(series.name), series.points).filter(point => point.timestampMs >= fromMs));
  }
  return next;
}

/** The study's traces over its whole period: stored readings before the live window, live points after. */
export function withStoredPoints(
  live: readonly ChartSeries[],
  stored: ReadonlyMap<string, ChartPoint[]>,
  held: ReadonlyMap<string, ChartPoint[]>,
  joinMs: number,
): ChartSeries[] {
  return live.map(series => {
    const older = (stored.get(series.name) ?? []).filter(point => point.timestampMs < joinMs);
    const points = mergeTracePoints(older, held.get(series.name), series.points.filter(point => point.timestampMs >= joinMs));
    return { ...series, points, rawPointCount: points.length };
  });
}

// ---------------------------------------------------------------- freshness, three separate states

export type WalkerConnection = { label: string; tone: "online" | "offline" | "unknown" };

/**
 * Device freshness and study freshness as the standard page notices. Quiet when both are fine.
 * - The machine: offline, or status unavailable when its heartbeat is unknown. Never a guess.
 * - The study: how many of its pots are reporting, only while the machine is known to be online
 *   and the study is still recording.
 * A value's plausibility is separate again and is flagged on the pot itself.
 */
export function walkerNotices(input: {
  connection: WalkerConnection;
  lastContactAt?: string | null;
  study: Pick<WalkerPortalExperiment, "id" | "status" | "recording_state"> | null;
  /** Each pot's newest reading inside the study's record. */
  pots: readonly { name: string; latestMs: number | null }[];
  nowMs: number;
  formatTime: (ms: number) => string;
}): HomeException[] {
  const out: HomeException[] = [];
  const contact = time(input.lastContactAt);
  if (input.connection.tone === "unknown") {
    out.push({ kind: "controller-offline", scope: "installation", lastSeenAt: null, sentence: `${walkerSystemName} status unavailable` });
  } else if (input.connection.tone === "offline") {
    out.push({ kind: "controller-offline", scope: "installation", lastSeenAt: contact,
      sentence: contact != null ? `${walkerSystemName} offline since ${input.formatTime(contact)}` : `${walkerSystemName} offline` });
  }
  const recording = !input.study || ((input.study.status ?? "active") === "active" && (input.study.recording_state ?? "recording") === "recording");
  if (input.connection.tone !== "online" || !recording || !input.pots.length) return out;
  const { delayedMs } = freshnessThresholds(null);
  const silent = input.pots.filter(pot => pot.latestMs == null || input.nowMs - pot.latestMs > delayedMs);
  if (silent.length) {
    const label = `${input.pots.length - silent.length} of ${input.pots.length} pots reporting`;
    out.push({ kind: "missing-observations", scope: "experiment", experimentId: input.study?.id ?? "all-readings",
      pairingNames: silent.map(pot => pot.name), short: label, sentence: label });
  }
  return out;
}

// ---------------------------------------------------------------- history

export type WalkerRevision = { version: number; name: string; recorded_at: string; sensor_ids: number[]; plan: WalkerPlan | null };

function planGroups(plan: WalkerPlan | null) {
  if (!plan) return "";
  return [...new Set(plan.assignments.map(a => [a.treatment, a.target_vwc_percent == null ? null : `${a.target_vwc_percent}% VWC`].filter(Boolean).join(" ")))].filter(Boolean).join(" / ");
}

/** Plan versions and lifecycle changes, exactly as they are recorded. A change with no recorded time is left out. */
export function walkerRecordItems(study: WalkerPortalExperiment, revisions: readonly WalkerRevision[]): RecordItem[] {
  const items: RecordItem[] = [];
  const add = (id: string, at: number | null, title: string, detail: string | undefined, source: string) => {
    if (at == null) return;
    items.push({ id: `${study.id}:${id}`, kind: "plan", happenedAt: at, recordedAt: null, title, detail, pots: [], basis: "recorded", source });
  };
  for (const match of study.walker_study_probe_matches??[]) {
    const secs=(Date.parse(match.closed_at)-Date.parse(match.opened_at))/1000;
    const lag=(Date.parse(match.first_observed_at)-Date.parse(match.opened_at))/1000;
    items.push({id:study.id+":field-pulse:"+match.pot_number,kind:"watering",happenedAt:Date.parse(match.opened_at),recordedAt:null,
      title:"Pot "+match.pot_number+" watered",detail:secs.toFixed(1)+" s pulse · first rise observed "+lag.toFixed(1)+" s after opening",
      pots:[String(match.pot_number)],basis:"recorded",source:"walker_study_probe_matches"});
  }
  const ordered = revisions.slice().sort((a, b) => a.version - b.version);
  if (!ordered.length) add("created", time(study.created_at), "Sensor selection recorded", `${study.sensor_ids.length} pots`, "walker_portal_experiments");
  for (const revision of ordered) {
    add(`revision:${revision.version}`, time(revision.recorded_at), revision.version <= 1 ? `Plan version ${revision.version} recorded` : `Plan version ${revision.version}`,
      [`${revision.sensor_ids.length} pots`, revision.plan?.mode, planGroups(revision.plan)].filter(Boolean).join(" · "), "walker_experiment_revisions");
  }
  const stopped = time(study.recording_stopped_at);
  (study.recording_pauses ?? []).forEach((pause, index) => {
    const from = time(pause.from), to = time(pause.to);
    add(`pause:${index}`, from, "Recording paused", undefined, "walker_portal_experiments");
    // A pause that was still open when recording stopped was closed by the stop, not resumed.
    if (to != null && !(stopped != null && from === stopped)) add(`resume:${index}`, to, "Recording resumed", undefined, "walker_portal_experiments");
  });
  add("stopped", stopped, "Recording stopped", undefined, "walker_portal_experiments");
  if (study.status === "completed" || study.status === "archived") add("completed", time(study.ended_at), "Experiment completed", undefined, "walker_portal_experiments");
  return items;
}

/**
 * Stretches inside the study's record with no reading from a pot, from hourly presence. A pause or
 * the time after a stop is not a gap: the study was not recording then.
 */
export function walkerReadingGaps(input: {
  study: WalkerPortalExperiment;
  /** Reading times per pot inside the window, any order. */
  times: ReadonlyMap<string, readonly number[]>;
  pots: readonly string[];
  window: TimeBounds;
  nowMs: number;
  /** The shortest silence reported; anything shorter is ordinary spacing between readings. */
  minGapMs?: number;
}) {
  const { study, window } = input;
  const minGapMs = input.minGapMs ?? 2 * hour;
  const recording = walkerRecording(study);
  const stopped = time(study.recording_stopped_at);
  const startMs = Math.max(window.startMs, time(study.started_at) ?? window.startMs);
  const endMs = Math.min(window.endMs, time(study.ended_at) ?? Infinity, stopped ?? Infinity);
  // The record's own stretches: between pauses, before the stop.
  const spans: TimeBounds[] = [];
  let cursor = startMs;
  for (const pause of (recording.recordingPauses ?? []).map(p => ({ from: time(p.from), to: time(p.to) })).filter((p): p is { from: number; to: number | null } => p.from != null).sort((a, b) => a.from - b.from)) {
    if (pause.from > cursor) spans.push({ startMs: cursor, endMs: Math.min(pause.from, endMs) });
    cursor = Math.max(cursor, pause.to ?? Infinity);
  }
  if (cursor < endMs) spans.push({ startMs: cursor, endMs });
  const running = (study.status ?? "active") === "active" && (study.recording_state ?? "recording") === "recording" && endMs >= input.nowMs - minute;
  const gaps: { pairingName: string; startMs: number; endMs: number; ongoing: boolean }[] = [];
  for (const name of input.pots) {
    const all = (input.times.get(name) ?? []).slice().sort((a, b) => a - b);
    for (const span of spans) {
      if (span.endMs - span.startMs < minGapMs) continue;
      let previous = span.startMs;
      const last = span === spans.at(-1);
      for (const at of all) {
        if (at < span.startMs || at > span.endMs) continue;
        if (at - previous >= minGapMs) gaps.push({ pairingName: name, startMs: previous, endMs: at, ongoing: false });
        previous = at;
      }
      if (span.endMs - previous >= minGapMs) gaps.push({ pairingName: name, startMs: previous, endMs: span.endMs, ongoing: last && running });
    }
  }
  return gaps;
}

/** Gaps as history entries, in the standard wording. Pots that went silent together on one board are one entry. */
export function walkerGapItems(gaps: readonly { pairingName: string; startMs: number; endMs: number; ongoing: boolean }[], pairings: readonly PairingRow[], roundMs = hour): RecordItem[] {
  const byName = new Map(pairings.map(pairing => [pairing.name, pairing]));
  const runs = new Map<string, { startMs: number; endMs: number; ongoing: boolean; pots: string[]; board: string | null }>();
  for (const gap of gaps) {
    const board = byName.get(gap.pairingName)?.sensor_key.split(":")[0]?.trim() || null;
    const startMs = Math.floor(gap.startMs / roundMs) * roundMs, endMs = Math.ceil(gap.endMs / roundMs) * roundMs;
    const key = `${startMs}:${gap.ongoing ? "now" : endMs}:${board ?? "?"}`;
    const run = runs.get(key) ?? { startMs: gap.startMs, endMs: gap.endMs, ongoing: gap.ongoing, pots: [], board };
    run.startMs = Math.min(run.startMs, gap.startMs); run.endMs = Math.max(run.endMs, gap.endMs);
    run.pots.push(gap.pairingName);
    runs.set(key, run);
  }
  return [...runs.values()].map(run => {
    const hours = Math.max(1, Math.round((run.endMs - run.startMs) / hour));
    const numbers = run.pots.map(name => byName.get(name)?.pot_number).filter((value): value is number => value != null);
    const pots = numbers.length === run.pots.length ? potRangeText(numbers) : `${run.pots.length} pots`;
    return {
      id: `gap:${run.startMs}:${run.board}:${run.pots[0]}`, kind: "gap" as const, happenedAt: run.startMs, recordedAt: null,
      endAt: run.ongoing ? null : run.endMs, ongoing: run.ongoing,
      title: `No readings from ${pots}${run.board ? ` (sensor board ${run.board})` : ""} ${run.ongoing ? `since then (${hours} h so far)` : `for about ${hours} h`}`,
      pots: run.pots, basis: "derived" as const, source: "walker_live_telemetry_readings",
    };
  });
}
