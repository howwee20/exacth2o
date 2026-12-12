import { describe, expect, it } from "vitest";
import { archiveMeta, lifecycleItems, stateLabels, stateLine, studyState, wateringControl, wateringFacts, type StudyFacts } from "./experimentState";
import { planItems, type AuditRow } from "./recordModel";
import type { WateringReview } from "./experimentClient";

const now = Date.parse("2026-12-02T15:00:00Z");
const fixed = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const study = (facts: Partial<StudyFacts> = {}, valves = true) =>
  studyState({ status: "active", wateringState: "off", recordingState: "recording", recordingPauses: [], ...facts }, { valves, nowMs: now });
const choices = (facts: Partial<StudyFacts> = {}, valves = true) => lifecycleItems(study(facts, valves)).map(item => item.disabled ? `${item.label} (${item.hint})` : item.label);

describe("an experiment's actual state", () => {
  it("names each state from what is recorded, in short labels", () => {
    expect(stateLabels(study({ wateringState: "controller_managed" }), fixed)).toEqual(["Active", "watering on", "recording"]);
    expect(stateLine(study({ wateringState: "controller_managed" }))).toBeNull();
    expect(stateLabels(study({ wateringPausedAt: "2026-12-02T13:05:00Z" }), fixed)).toEqual(["Paused 13:05", "watering off", "recording"]);
    expect(stateLabels(study({ recordingState: "stopped", recordingStoppedAt: "2026-12-02T13:05:00Z" }), fixed)).toEqual(["Stopped 13:05", "watering off"]);
    expect(stateLabels(study({ status: "completed", endedAt: "2026-12-02T13:06:00Z", recordingState: "stopped" }), fixed)).toEqual(["Completed 13:06", "watering off", "read only"]);
    expect(stateLabels(study({ status: "archived", endedAt: "2026-12-02T13:06:00Z" }), fixed)).toEqual(["Archived", "completed 13:06", "watering off", "read only"]);
    expect(stateLabels(study({ status: "activating" }), fixed)).toEqual(["Active", "watering applying", "recording"]);
  });
  it("keeps recording-only states apart from Pause and Stop, and reports watering as it is", () => {
    const pausedRecording = study({ wateringState: "controller_managed", recordingState: "paused", recordingPauses: [{ from: "2026-12-02T13:00:00Z" }] });
    expect(pausedRecording.phase).toBe("active");
    expect(stateLabels(pausedRecording, fixed)).toEqual(["Recording paused since 13:00", "watering on"]);
    // Recording stopped while the pots are still watered is not "Stopped".
    const stoppedRecording = study({ wateringState: "controller_managed", recordingState: "stopped", recordingStoppedAt: "2026-12-02T13:00:00Z" });
    expect(stoppedRecording.phase).toBe("active");
    expect(stateLabels(stoppedRecording, fixed)).toEqual(["Recording stopped 13:00", "watering on"]);
  });
  it("says nothing about watering on a system without valves", () => {
    expect(stateLabels(study({ recordingState: "paused", recordingPauses: [{ from: "2026-12-02T13:00:00Z" }] }, false), fixed)).toEqual(["Recording paused since 13:00"]);
    expect(stateLabels(study({ recordingState: "stopped", recordingStoppedAt: "2026-12-02T13:00:00Z" }, false), fixed)).toEqual(["Recording stopped 13:00"]);
    expect(stateLabels(study({ status: "archived", endedAt: "2026-12-02T13:06:00Z" }, false), fixed)).toEqual(["Archived", "completed 13:06", "read only"]);
    // A watering pause cannot exist there, whatever a row says.
    expect(study({ wateringPausedAt: "2026-12-02T13:05:00Z" }, false).phase).toBe("active");
  });
});

describe("the lifecycle menu", () => {
  it("lists only what can be used, in the same order, with the recording-only ones named apart", () => {
    // Watering starts and stops with the page's own button, so the list has no Pause, whether watering is on or off.
    expect(choices({ wateringState: "controller_managed" })).toEqual(["Pause recording", "Stop", "Complete"]);
    expect(choices()).toEqual(["Pause recording", "Stop", "Complete"]);
    // Resume is listed first, and only for an experiment that is paused.
    expect(choices({ wateringPausedAt: "2026-12-02T13:05:00Z" })).toEqual(["Resume", "Pause recording", "Stop", "Complete"]);
    expect(choices({ recordingState: "paused", recordingPauses: [{ from: "2026-12-02T13:00:00Z" }] })).toEqual(["Resume recording", "Stop", "Complete"]);
    expect(choices({ status: "activating" })).toEqual(["Pause recording", "Stop (Applying)", "Complete"]);
    expect(choices({ status: "activating", wateringPausedAt: "2026-12-02T13:05:00Z" })).toEqual(["Resume (Applying)", "Pause recording", "Stop (Applying)", "Complete"]);
    // Nothing running lists Pause, Stop recording or Archive.
    for (const facts of [{}, { wateringState: "controller_managed" as const }, { wateringPausedAt: "2026-12-02T13:05:00Z" }, { status: "activating" as const }]) {
      const labels = lifecycleItems(study(facts)).map(item => item.label);
      for (const gone of ["Pause", "Stop recording", "Archive"]) expect(labels).not.toContain(gone);
    }
  });
  it("has nothing left to stop once recording stopped and watering is off, and can still stop watering otherwise", () => {
    expect(choices({ recordingState: "stopped" })).toEqual(["Complete"]);
    expect(choices({ recordingState: "stopped", wateringState: "controller_managed" })).toEqual(["Stop", "Complete"]);
  });
  it("shows a system without valves the same menu, with no watering action in it", () => {
    expect(choices({}, false)).toEqual(["Pause recording", "Stop", "Complete"]);
    expect(choices({ recordingState: "stopped" }, false)).toEqual(["Complete"]);
    // A watering pause cannot exist there, so there is nothing to resume, whatever a row says.
    expect(choices({ wateringPausedAt: "2026-12-02T13:05:00Z" }, false)).toEqual(["Pause recording", "Stop", "Complete"]);
  });
  it("leaves a finished experiment only Archive or Restore", () => {
    expect(choices({ status: "completed", endedAt: "2026-12-02T13:06:00Z" })).toEqual(["Archive"]);
    expect(choices({ status: "archived", endedAt: "2026-12-02T13:06:00Z" })).toEqual(["Restore"]);
    expect(choices({ status: "archived" }, false)).toEqual(["Restore"]);
    // Delete is for an administrator, and only on an archived record.
    const admin = (facts: Partial<StudyFacts>) => lifecycleItems(study(facts), { canDelete: true }).map(item => item.label);
    expect(admin({ status: "archived" })).toEqual(["Restore", "Delete"]);
    expect(admin({ status: "completed" })).toEqual(["Archive"]);
    expect(admin({})).not.toContain("Delete");
  });
  it("gives the page one watering control that follows the real watering state", () => {
    expect(wateringControl(study())).toEqual({ action: "start_watering", label: "Start automatic watering" });
    expect(wateringControl(study({ wateringState: "controller_managed" }))).toEqual({ action: "stop_watering", label: "Stop automatic watering" });
    expect(wateringControl(study({ wateringPausedAt: "2026-12-02T13:05:00Z" }))?.action).toBe("start_watering");
    expect(wateringControl(study({ status: "activating" }))).toMatchObject({ disabled: true, hint: "Applying" });
    expect(wateringControl(study({}, false))).toMatchObject({ disabled: true, hint: "No valves" });
    expect(wateringControl(study({ status: "completed" }))).toBeNull();
    expect(wateringControl(study({ status: "archived" }))).toBeNull();
  });
});

describe("history and review wording", () => {
  const audit = (event_type: string, details: Record<string, unknown> = {}, id = event_type): AuditRow =>
    ({ id, event_type, revision_id: null, details, created_at: "2026-12-02T13:00:00Z", actor_id: null });
  it("never calls a save that sent nothing a watering request", () => {
    // Saves made before a zero-command plan stopped being recorded stay listed, with their count.
    const items = planItems([], [audit("activation_requested", { command_count: 0, plan_id: "a" }), audit("published_sensing")], []);
    expect(items.map(item => [item.title, item.detail])).toEqual([["Plan sent to controller", "0 controller commands"], ["Published for sensing", undefined]]);
  });
  it("titles controller entries by the watering they asked for", () => {
    const items = planItems([], [
      audit("paused", { command_count: 3, plan_id: "p" }),
      audit("activation_requested", { command_count: 3, plan_id: "p", final_watering_state: "off" }, "request"),
      audit("activation_succeeded", { plan_id: "p" }, "done"),
      audit("stopped", { command_count: 0, recording_stopped: true }),
      audit("restored", { status: "completed" }),
      audit("recording_paused"),
      // An entry whose plan's end state is not on record says only that a plan was applied.
      audit("activation_succeeded", { plan_id: "older" }, "older"),
    ], []);
    expect(items.map(item => [item.title, item.detail])).toEqual([
      ["Paused", "Watering off · recording continues · 3 controller commands"],
      ["Plan sent to controller · watering off", "3 controller commands"],
      ["Controller applied plan · watering off", undefined],
      ["Stopped", "Watering off · recording stopped · No controller change"],
      ["Restored to completed history", undefined],
      ["Recording paused", undefined],
      ["Controller applied plan", undefined],
    ]);
  });
  it("labels an archive row with its state, date and pots", () => {
    expect(archiveMeta({ status: "archived", endedAt: "2026-12-02T13:06:20Z", potCount: 1 })).toMatch(/^Archived · Dec 2, 2026 · 1 pot$/);
    expect(archiveMeta({ status: "completed", endedAt: null, potCount: 12 })).toBe("Completed · 12 pots");
  });
  it("states a watering review as short labels, including the shared controller pause", () => {
    const pot = (number: number, after: boolean) => ({ pairing_name: `Zone1-Pot${number}`, pot_number: number, watering_before: !after, target_before: after ? null : 30,
      watering_after: after, target_after: after ? 30 : null, planned_target: 30, valve_open_seconds: 1, changes: true, sensor: number < 8 ? "matched" as const : "by_order" as const });
    const review = (extra: Partial<WateringReview>): WateringReview => ({ experiment_id: "id", experiment_slug: "s", experiment_name: "Calibration Test", watering_action: "start_watering",
      can_apply: true, reason: "", command_count: 3, controller_pauses: true, watering_changes: true, recording_stops: false, watering_after: "on",
      pots: Array.from({ length: 12 }, (_, index) => pot(index + 1, true)), review_token: "t", ...extra });
    expect(wateringFacts(review({}))).toEqual(["Watering on · 12 of 12 pots", "12 pots change on the controller", "Shared controller pauses while settings apply"]);
    expect(wateringFacts(review({ watering_action: "pause", watering_after: "off", pots: [pot(1, false)] })))
      .toEqual(["Watering off · 1 pot", "Recording continues", "1 pot changes on the controller", "Shared controller pauses while settings apply"]);
    expect(wateringFacts(review({ watering_action: "stop", watering_after: "off", command_count: 0, controller_pauses: false, watering_changes: false, recording_stops: true })))
      .toEqual(["Watering already off", "Recording stops · cannot be resumed", "Pots stay reserved until Complete", "No controller change"]);
    // Every label is a label, not a sentence.
    for (const fact of wateringFacts(review({}))) expect(fact).not.toMatch(/\.$/);
  });
});
