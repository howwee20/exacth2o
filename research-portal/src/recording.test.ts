import { describe, expect, it } from "vitest";
import { isRecordedAt, recordedOnly, recordingLine } from "./recording";

const at = (clock: string) => ({ device_recorded_at: `2026-12-02T${clock}:00Z` });
describe("an experiment's record", () => {
  it("keeps every reading while recording never paused or stopped", () => {
    const readings = [at("01:00"), at("02:00")];
    expect(recordedOnly(readings, {})).toBe(readings);
    expect(recordedOnly(readings, { recordingState: "recording", recordingPauses: [] })).toBe(readings);
  });
  it("leaves out readings taken during a pause and keeps the ones on either side", () => {
    const recording = { recordingPauses: [{ from: "2026-12-02T02:00:00Z", to: "2026-12-02T04:00:00Z" }] };
    expect(recordedOnly([at("01:00"), at("02:00"), at("03:00"), at("04:00"), at("05:00")], recording).map(r => r.device_recorded_at.slice(11, 16)))
      .toEqual(["01:00", "02:00", "04:00", "05:00"]);
  });
  it("leaves out everything after an open pause or a stop", () => {
    expect(isRecordedAt(Date.parse("2026-12-02T03:00:00Z"), { recordingState: "paused", recordingPauses: [{ from: "2026-12-02T02:00:00Z" }] })).toBe(false);
    expect(isRecordedAt(Date.parse("2026-12-02T03:00:00Z"), { recordingState: "stopped", recordingStoppedAt: "2026-12-02T02:00:00Z" })).toBe(false);
    expect(isRecordedAt(Date.parse("2026-12-02T01:00:00Z"), { recordingState: "stopped", recordingStoppedAt: "2026-12-02T02:00:00Z" })).toBe(true);
  });
  it("says so in one line and never mentions a change to watering", () => {
    expect(recordingLine({ recordingState: "recording" })).toBeNull();
    expect(recordingLine({ recordingState: "paused", recordingPauses: [{ from: "2026-12-02T02:00:00Z" }] })).toMatch(/^Recording paused since .* · watering unchanged$/);
    expect(recordingLine({ recordingState: "stopped", recordingStoppedAt: "2026-12-02T02:00:00Z" })).toMatch(/^Recording stopped .* · watering unchanged$/);
  });
});
