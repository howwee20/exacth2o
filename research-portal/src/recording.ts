// An experiment's recording state. Recording is the experiment's own record of its pots and is separate from
// irrigation: pausing or stopping it changes no watering. Readings taken while recording was paused, or after it
// stopped, stay in the telemetry store and are left out of this experiment's graphs and exports.
export type RecordingPause = { from: string; to?: string | null };
export type Recording = {
  recordingState?: "recording" | "paused" | "stopped";
  recordingPauses?: readonly RecordingPause[];
  recordingStoppedAt?: string | null;
};

const time = (value?: string | null) => { const ms = value ? Date.parse(value) : Number.NaN; return Number.isFinite(ms) ? ms : null; };

/** Whether a moment falls inside the experiment's record. */
export function isRecordedAt(ms: number, recording: Recording) {
  const stopped = time(recording.recordingStoppedAt);
  if (stopped != null && ms > stopped) return false;
  for (const pause of recording.recordingPauses ?? []) {
    const from = time(pause.from), to = time(pause.to);
    if (from != null && ms > from && (to == null || ms < to)) return false;
  }
  return true;
}

/** The readings that belong to the experiment's record. Everything is kept when recording never paused or stopped. */
export function recordedOnly<T extends { device_recorded_at: string }>(readings: readonly T[], recording: Recording): T[] {
  if (!recording.recordingStoppedAt && !recording.recordingPauses?.length) return readings as T[];
  return readings.filter(reading => { const ms = Date.parse(reading.device_recorded_at); return !Number.isFinite(ms) || isRecordedAt(ms, recording); });
}

const stamp = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** One short line for the page while recording is paused or stopped, or nothing while it is recording. */
export function recordingLine(recording: Recording) {
  if (recording.recordingState === "paused") {
    const since = time((recording.recordingPauses ?? []).filter(pause => !pause.to).at(-1)?.from);
    return `Recording paused${since != null ? ` since ${stamp.format(since)}` : ""} · watering unchanged`;
  }
  if (recording.recordingState === "stopped") {
    const at = time(recording.recordingStoppedAt);
    return `Recording stopped${at != null ? ` ${stamp.format(at)}` : ""} · watering unchanged`;
  }
  return null;
}
