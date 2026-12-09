// An experiment's actual state, on any system, and the lifecycle actions that state allows.
//
//   Pause     suspends watering and keeps recording          Resume    restores the watering Pause suspended
//   Stop      ends watering and ends recording               Complete  freezes the record and releases the pots
//   Archive   keeps the record findable, read only           Restore   returns it to completed history
//   Delete    removes an archived record for good; the machine keeps its sensor readings
//
// Recording-only Pause, Resume and Stop are separate actions with "recording" in their names. A system without
// valves has no watering to pause: there Pause is shown unavailable, and Stop ends recording only.
import type { WateringReview } from "./experimentClient";
import type { PortalExperiment } from "./experimentRegistry";

export type StudyState = {
  unavailableReason?: string;
  phase: "active" | "paused" | "stopped" | "completed" | "archived";
  /** "none" on a system without valves. "applying" while the controller is taking new settings. */
  watering: "on" | "off" | "applying" | "none";
  recording: "recording" | "paused" | "stopped";
  wateringPausedAt: number | null;
  recordingPausedAt: number | null;
  recordingStoppedAt: number | null;
  endedAt: number | null;
};
export type StudyFacts = Pick<PortalExperiment, "status" | "wateringState" | "recordingState" | "recordingPauses" | "recordingStoppedAt" | "endedAt"> & {
  wateringPausedAt?: string | null;
};

const time = (value?: string | null) => { const ms = value ? Date.parse(value) : Number.NaN; return Number.isFinite(ms) ? ms : null; };

export function studyState(study: StudyFacts, { valves = true, nowMs = Date.now(), unavailableReason }: { valves?: boolean; nowMs?: number; unavailableReason?: string } = {}): StudyState {
  const endedAt = time(study.endedAt);
  const recording = study.recordingState ?? "recording";
  const watering = !valves ? "none" : study.status === "activating" ? "applying" : study.wateringState === "controller_managed" ? "on" : "off";
  const wateringPausedAt = valves ? time(study.wateringPausedAt) : null;
  const finished = study.status === "archived" ? "archived"
    : study.status === "completed" || (endedAt != null && endedAt <= nowMs) ? "completed" : null;
  return {
    ...(unavailableReason ? {unavailableReason} : {}),
    phase: finished ?? (wateringPausedAt != null ? "paused" : recording === "stopped" && watering !== "on" && watering !== "applying" ? "stopped" : "active"),
    watering,
    recording,
    wateringPausedAt,
    recordingPausedAt: recording === "paused" ? time((study.recordingPauses ?? []).filter(pause => !pause.to).at(-1)?.from) : null,
    recordingStoppedAt: time(study.recordingStoppedAt),
    endedAt,
  };
}

const local = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const stamp = (ms: number | null, format: (ms: number) => string) => ms == null ? "" : ` ${format(ms)}`;
const wateringLabel = (state: StudyState) => state.watering === "none" ? null
  : state.watering === "applying" ? "watering applying" : `watering ${state.watering}`;
const recordingLabel = (state: StudyState) => state.recording === "recording" ? "recording" : `recording ${state.recording}`;

/** The experiment's state as short labels, most important first. Used on the page, in confirmations and in exports. */
export function stateLabels(state: StudyState, format: (ms: number) => string = ms => local.format(ms)): string[] {
  const watering = wateringLabel(state);
  const labels = (...parts: (string | null)[]) => parts.filter((part): part is string => Boolean(part));
  if (state.phase === "archived") return labels("Archived", state.endedAt != null ? `completed${stamp(state.endedAt, format)}` : null, watering, "read only");
  if (state.phase === "completed") return labels(`Completed${stamp(state.endedAt, format)}`, watering, "read only");
  if (state.phase === "paused") return labels(`Paused${stamp(state.wateringPausedAt, format)}`, watering, recordingLabel(state));
  if (state.phase === "stopped") return labels(`${state.watering === "none" ? "Recording stopped" : "Stopped"}${stamp(state.recordingStoppedAt, format)}`, watering);
  if (state.recording === "paused") return labels(`Recording paused${state.recordingPausedAt != null ? ` since${stamp(state.recordingPausedAt, format)}` : ""}`, watering);
  if (state.recording === "stopped") return labels(`Recording stopped${stamp(state.recordingStoppedAt, format)}`, watering);
  return labels("Active", watering, "recording");
}

/** One short line for the page, or nothing while the experiment is simply running. */
export function stateLine(state: StudyState) {
  return state.phase === "active" && state.recording === "recording" ? null : stateLabels(state).join(" · ");
}

export type LifecycleChoice = "pause" | "resume" | "stop" | "pause_recording" | "resume_recording" | "stop_recording"
  | "complete" | "archive" | "restore" | "delete";
export type LifecycleItem = { choice: LifecycleChoice; label: string; disabled?: boolean; hint?: string };

/** The lifecycle actions in the More menu, in the same order on every system. */
export function lifecycleItems(state: StudyState, { canDelete = false }: { canDelete?: boolean } = {}): LifecycleItem[] {
  // Delete is offered only on an archived record, so nothing running or on Home can be deleted by one click.
  if (state.phase === "archived") return [{ choice: "restore", label: "Restore experiment" }, ...(canDelete ? [{ choice: "delete" as const, label: "Delete experiment" }] : [])];
  if (state.phase === "completed") return [{ choice: "archive", label: "Archive experiment" }];
  const items: LifecycleItem[] = [];
  const applying = state.watering === "applying";
  if (state.watering === "none") items.push({ choice: "pause", label: "Pause", disabled: true, hint: state.unavailableReason ?? "No valves" });
  else if (state.phase === "paused") items.push({ choice: "resume", label: "Resume", disabled: applying, hint: applying ? "Applying" : undefined });
  else items.push({ choice: "pause", label: "Pause", disabled: state.watering !== "on", hint: applying ? "Applying" : state.watering === "off" ? "Watering off" : undefined });
  // Stop has nothing left to end once recording has stopped and no pot is watering.
  if (state.recording !== "stopped" || state.watering === "on" || applying) items.push({ choice: "stop", label: "Stop", disabled: applying, hint: applying ? "Applying" : undefined });
  if (state.recording !== "stopped") {
    items.push(state.recording === "paused" ? { choice: "resume_recording", label: "Resume recording" } : { choice: "pause_recording", label: "Pause recording" });
    items.push({ choice: "stop_recording", label: "Stop recording" });
  }
  items.push({ choice: "complete", label: "Complete experiment" }, { choice: "archive", label: "Archive experiment" });
  return items;
}

/** What Delete does, as short labels. The same on every system. */
export const deleteFacts = ["Leaves the archive", "Notes and history removed", "Sensor readings kept", "Cannot be undone"] as const;

/** The one watering control on the experiment page. Nothing for a finished experiment. */
export function wateringControl(state: StudyState): { action: "start_watering" | "stop_watering"; label: string; disabled?: boolean; hint?: string } | null {
  if (state.phase === "completed" || state.phase === "archived") return null;
  if (state.watering === "none") return { action: "start_watering", label: "Start automatic watering", disabled: true, hint: state.unavailableReason ?? "No valves" };
  if (state.watering === "applying") return { action: "start_watering", label: "Start automatic watering", disabled: true, hint: "Applying" };
  return state.watering === "on" ? { action: "stop_watering", label: "Stop automatic watering" } : { action: "start_watering", label: "Start automatic watering" };
}

/** What the action does, as short labels taken from the reviewed plan. */
export function wateringFacts(review: WateringReview): string[] {
  const changing = review.pots.filter(pot => pot.changes).length;
  const facts = [
    review.watering_after === "on" ? `Watering on · ${review.pots.filter(pot => pot.watering_after).length} of ${review.pots.length} pots`
      : review.watering_changes ? `Watering off · ${review.pots.length} ${review.pots.length === 1 ? "pot" : "pots"}` : "Watering already off",
    review.watering_action === "stop" ? (review.recording_stops ? "Recording stops · cannot be resumed" : "Recording already stopped")
      : review.watering_action === "pause" ? "Recording continues" : null,
    review.watering_action === "stop" ? "Pots stay reserved until Complete" : null,
    review.command_count ? `${changing} ${changing === 1 ? "pot changes" : "pots change"} on the controller` : "No controller change",
    // The controller is shared: every experiment on the system waits while it takes the new settings.
    review.controller_pauses ? "Shared controller pauses while settings apply" : null,
  ];
  return facts.filter((fact): fact is string => Boolean(fact));
}

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
/** An archive row's state, date and size. */
export const archiveMeta = (study: { status: "completed" | "archived"; endedAt: string | null; potCount: number }) => {
  const ended = study.endedAt ? Date.parse(study.endedAt) : Number.NaN;
  return [study.status === "archived" ? "Archived" : "Completed", Number.isFinite(ended) ? day.format(ended) : null,
    `${study.potCount} ${study.potCount === 1 ? "pot" : "pots"}`].filter(Boolean).join(" · ");
};
