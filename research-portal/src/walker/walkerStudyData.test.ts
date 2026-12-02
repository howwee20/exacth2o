import { describe, expect, it } from "vitest";
import { presetTimeWindow } from "../charts/timeRangePresets";
import { overlayTimeBounds } from "../wateringOverlay";
import type { ChartSeries } from "../portalTypes";
import { recordedOnly } from "../recording";
import type { PairingRow, SensorReading } from "../types";
import { scopeWalkerSnapshot, walkerPairings, walkerRecording, type WalkerPortalExperiment } from "../walkerExperiments";
import { walkerDeviceId, walkerProjectId, type WalkerLiveSnapshot } from "../walkerObservation";
import { holdLivePoints, mergeTracePoints, walkerArchiveBucketMs, walkerArchivePoints, walkerArchiveWindow, walkerGapItems, walkerNotices, walkerReadingGaps, walkerRecordItems, walkerStudyBounds, withStoredPoints } from "./walkerStudyData";

const at = (value: string) => Date.parse(value);
const hour = 3_600_000;
// The live study "Test": started November 3, looked at on December 2 with a 72-hour live window.
const test: WalkerPortalExperiment = { id: "test", name: "Test", project_id: walkerProjectId, device_id: walkerDeviceId, sensor_ids: [1, 2],
  started_at: "2026-11-03T15:00:00Z", created_at: "2026-11-03T15:00:00Z", status: "active", recording_state: "recording" };
const now = at("2026-12-02T13:00:00Z");
const liveStart = now - 72 * hour;
const reading = (id: number, name: string, when: string, value: number): SensorReading => ({ id, event_id: "e" + id, pairing_name: name, sensor_key: "B:" + name,
  raw_value: 1800 + id, calibrated_value: value, temperature: 20, electrical_conductivity: 1, device_recorded_at: when, server_received_at: when });
const series = (name: string, times: number[]): ChartSeries => ({ name, kind: "pot", zone: 1, potNumber: 1, treatment: "unknown", plantGroup: "unknown", color: "#000",
  points: times.map(timestampMs => ({ timestampMs, value: 20 })), rawPointCount: times.length, expectedIntervalMs: 900_000, invalidCount: 0, duplicateCount: 0, conflictingDuplicateCount: 0 });

describe("a Walker study's whole period", () => {
  it("runs from its start to now, not from the start of the live window", () => {
    const bounds = walkerStudyBounds(test, now)!;
    expect(bounds).toEqual({ startMs: at("2026-11-03T15:00:00Z"), endMs: now });
    // "Entire experiment" selects all of it: 29 days, the empty ones included.
    const entire = overlayTimeBounds(bounds, presetTimeWindow(bounds, null))!;
    expect(Math.round((entire.endMs - entire.startMs) / (24 * hour))).toBe(29);
    expect(entire.startMs).toBe(bounds.startMs);
    // 14 days is 14 days, where the live window alone could only show 3.
    const fourteen = overlayTimeBounds(bounds, presetTimeWindow(bounds, 336))!;
    expect(Math.round((fourteen.endMs - fourteen.startMs) / hour)).toBe(336);
  });
  it("ends when the study was completed", () => {
    expect(walkerStudyBounds({ ...test, ended_at: "2026-11-20T00:00:00Z" }, now)!.endMs).toBe(at("2026-11-20T00:00:00Z"));
  });
  it("asks stored readings only for what the live window cannot show", () => {
    expect(walkerArchiveWindow(test, liveStart)).toEqual({ startMs: at("2026-11-03T15:00:00Z"), endMs: liveStart });
    // A study younger than the live window needs none.
    expect(walkerArchiveWindow({ ...test, started_at: "2026-12-01T22:00:00Z" }, liveStart)).toBeNull();
    // A study that ended before the live window is read to its end.
    expect(walkerArchiveWindow({ ...test, ended_at: "2026-11-10T00:00:00Z" }, liveStart)!.endMs).toBe(at("2026-11-10T00:00:00Z"));
  });
  it("keeps a month of 96 pots to a few hundred points each", () => {
    const window = walkerArchiveWindow(test, liveStart)!;
    const bucket = walkerArchiveBucketMs(window, 900_000);
    expect((window.endMs - window.startMs) / bucket).toBeLessThanOrEqual(600);
    expect(bucket).toBeGreaterThanOrEqual(900_000);
  });
});

describe("stored readings on the graph", () => {
  const window = { startMs: at("2026-11-03T15:00:00Z"), endMs: liveStart };
  const paused: WalkerPortalExperiment = { ...test, recording_pauses: [{ from: "2026-11-10T00:00:00Z", to: "2026-11-11T00:00:00Z" }] };
  const rows = [
    reading(1, "P1", "2026-11-03T14:00:00Z", 9),   // before the study
    reading(2, "P1", "2026-11-05T10:00:00Z", 20),
    reading(3, "P1", "2026-11-05T10:10:00Z", 22),
    reading(4, "P1", "2026-11-10T12:00:00Z", 50),  // while recording was paused
    reading(5, "P1", "2026-11-12T10:00:00Z", 30),
    reading(5, "P1", "2026-11-12T10:00:00Z", 30),  // the same row from two slices
    reading(6, "P2", "2026-11-05T10:00:00Z", -4),  // implausible, but recorded: kept as it is
    reading(7, "P1", "2026-11-30T23:00:00Z", 41),  // inside the live window: the live feed draws it
  ];
  it("leaves out everything outside the study's record and averages what shares a bucket", () => {
    const points = walkerArchivePoints(rows, paused, window, hour);
    expect(points.get("P1")!.map(point => [new Date(point.timestampMs).toISOString(), point.value])).toEqual([
      ["2026-11-05T10:00:00.000Z", 21],
      ["2026-11-12T10:00:00.000Z", 30],
    ]);
    expect(points.get("P2")!.map(point => point.value)).toEqual([-4]);
  });
  it("draws the same readings the export keeps", () => {
    // The export applies the recording rules to the same rows; the graph must not disagree with it.
    const exported = recordedOnly(rows.filter(row => at(row.device_recorded_at) >= window.startMs && at(row.device_recorded_at) < window.endMs), walkerRecording(paused));
    const exportedIds = new Set(exported.map(row => row.id));
    const drawn = walkerArchivePoints(rows, paused, window, 60_000);
    const drawnCount = [...drawn.values()].reduce((sum, points) => sum + points.length, 0);
    expect(drawnCount).toBe(exportedIds.size);
    expect(exportedIds.has(4)).toBe(false);
  });
  it("joins stored and live points once, and keeps the join closed as the live window slides", () => {
    const join = liveStart;
    const stored = new Map([["walker-sensor-1", [{ timestampMs: join - 2 * hour, value: 18 }, { timestampMs: join + hour, value: 99 }]]]);
    const first = [series("walker-sensor-1", [join, join + hour])];
    let held = holdLivePoints(new Map(), first, join);
    // An hour later the live window no longer reaches back to the join.
    const later = [series("walker-sensor-1", [join + hour, join + 2 * hour])];
    held = holdLivePoints(held, later, join);
    const drawn = withStoredPoints(later, stored, held, join)[0].points.map(point => point.timestampMs - join);
    expect(drawn).toEqual([-2 * hour, 0, hour, 2 * hour]);
    expect(withStoredPoints(later, stored, held, join)[0].points.find(point => point.timestampMs === join + hour)!.value).toBe(20);
    expect(mergeTracePoints([{ timestampMs: 2, value: 1 }], [{ timestampMs: 1, value: 1 }, { timestampMs: 2, value: 5 }]).map(point => point.value)).toEqual([1, 5]);
  });
});

describe("a paused study's own freshness", () => {
  it("does not take a live reading as the study's latest", () => {
    // Paused 12:38; the sensor physically read again at 12:50.
    const study: WalkerPortalExperiment = { ...test, started_at: "2026-12-02T12:00:00Z", sensor_ids: [1], recording_state: "paused", recording_pauses: [{ from: "2026-12-02T12:38:11Z" }] };
    const live = { project_id: walkerProjectId, device_id: walkerDeviceId, range_start: "2026-11-29T13:00:00Z", range_end: "2026-12-02T12:55:00Z",
      sensors: [{ source_sensor_id: 1, latest_reading_at: "2026-12-02T12:50:10Z", latest_calibrated_value: 31, live_point_count: 2 }],
      series: [{ source_sensor_id: 1, points: [{ at: "2026-12-02T12:37:52Z", average: 30 }, { at: "2026-12-02T12:50:10Z", average: 31 }] }] } as WalkerLiveSnapshot;
    const scoped = scopeWalkerSnapshot(live, study);
    expect(scoped.sensors[0].latest_reading_at).toBe("2026-12-02T12:37:52Z");
    expect(scoped.sensors[0].latest_calibrated_value).toBe(30);
    expect(scoped.latest_live_reading_at).toBe("2026-12-02T12:37:52Z");
    expect(scoped.series[0].points).toHaveLength(1);
  });
});

describe("device, study and value states are separate", () => {
  const formatTime = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  const pots = [{ name: "P1", latestMs: now - 5 * 60_000 }, { name: "P2", latestMs: now - 3 * hour }, { name: "P3", latestMs: null }];
  it("is quiet when the machine is online and every pot reports", () => {
    expect(walkerNotices({ connection: { label: "Online", tone: "online" }, study: test, pots: [pots[0]], nowMs: now, formatTime })).toEqual([]);
  });
  it("counts the study's own pots while the machine is online", () => {
    const notices = walkerNotices({ connection: { label: "Online", tone: "online" }, study: test, pots, nowMs: now, formatTime });
    expect(notices.map(item => item.sentence)).toEqual(["1 of 3 pots reporting"]);
    expect(notices[0].kind).toBe("missing-observations");
  });
  it("shows an unknown machine state as unavailable and does not guess about the pots", () => {
    const notices = walkerNotices({ connection: { label: "Status unavailable", tone: "unknown" }, study: test, pots, nowMs: now, formatTime });
    expect(notices.map(item => item.sentence)).toEqual(["Walker Pi status unavailable"]);
  });
  it("says offline since the last contact, once, without listing every pot", () => {
    const notices = walkerNotices({ connection: { label: "Offline", tone: "offline" }, lastContactAt: "2026-12-02T09:15:00Z", study: test, pots, nowMs: now, formatTime });
    expect(notices.map(item => item.sentence)).toEqual(["Walker Pi offline since 09:15"]);
  });
  it("expects no new readings from a paused, stopped or completed study", () => {
    for (const study of [{ ...test, recording_state: "paused" as const }, { ...test, recording_state: "stopped" as const }, { ...test, status: "completed" as const }]) {
      expect(walkerNotices({ connection: { label: "Online", tone: "online" }, study, pots, nowMs: now, formatTime })).toEqual([]);
    }
  });
});

describe("Walker experiment history", () => {
  const pairings: PairingRow[] = walkerPairings([1, 2, 3].map(n => ({ source_sensor_id: n, sensor_key: (n < 3 ? "D30GQN2S:" : "D30GQN2F:") + n, source_pairing_name: n + "-A", position_number: n, display_label: n + "-A", board_serial_id: n < 3 ? "D30GQN2S" : "D30GQN2F" })));
  it("lists plan versions and recording changes exactly as recorded", () => {
    const study: WalkerPortalExperiment = { ...test, status: "completed", ended_at: "2026-11-20T00:00:00Z", recording_state: "stopped", recording_stopped_at: "2026-11-15T00:00:00Z",
      recording_pauses: [{ from: "2026-11-05T00:00:00Z", to: "2026-11-06T00:00:00Z" }, { from: "2026-11-15T00:00:00Z", to: "2026-11-16T00:00:00Z" }] };
    const items = walkerRecordItems(study, [
      { version: 2, name: "Test", recorded_at: "2026-11-04T00:00:00Z", sensor_ids: [1, 2], plan: { mode: "observation", description: "", assignments: [{ sensor_id: 1, treatment: "Drought", target_vwc_percent: 10 } as never, { sensor_id: 2, treatment: "Control", target_vwc_percent: 30 } as never] } },
      { version: 1, name: "Test", recorded_at: "2026-11-03T15:00:00Z", sensor_ids: [1, 2], plan: null },
    ]).sort((a, b) => a.happenedAt - b.happenedAt || a.id.localeCompare(b.id));
    expect(items.map(item => item.title)).toEqual(["Plan version 1 recorded", "Plan version 2", "Recording paused", "Recording resumed", "Recording paused", "Recording stopped", "Experiment completed"]);
    expect(items[1].detail).toBe("2 pots · observation · Drought 10% VWC / Control 30% VWC");
    expect(items.every(item => item.kind === "plan" && item.basis === "recorded")).toBe(true);
  });
  it("leaves out a change that has no recorded time", () => {
    // An archived study records no archive time; nothing is invented for it.
    expect(walkerRecordItems({ ...test, status: "archived" }, []).map(item => item.title)).toEqual(["Sensor selection recorded"]);
  });
  it("reports a silent board once and does not call a recording pause a gap", () => {
    const window = { startMs: now - 24 * hour, endMs: now };
    const steady = Array.from({ length: 25 }, (_, n) => window.startMs + n * hour);
    const times = new Map([["3-A", steady]]);
    const gaps = walkerReadingGaps({ study: { ...test, sensor_ids: [1, 2, 3] }, times, pots: ["1-A", "2-A", "3-A"], window, nowMs: now });
    expect(gaps.map(gap => [gap.pairingName, gap.ongoing])).toEqual([["1-A", true], ["2-A", true]]);
    const items = walkerGapItems(gaps, pairings);
    expect(items.map(item => item.title)).toEqual(["No readings from Pots 1 and 2 (sensor board D30GQN2S) since then (24 h so far)"]);
    expect(items[0].pots).toEqual(["1-A", "2-A"]);
    // The same silence while the study was paused the whole time is not a gap.
    const paused = { ...test, sensor_ids: [1], recording_state: "paused" as const, recording_pauses: [{ from: new Date(window.startMs - hour).toISOString() }] };
    expect(walkerReadingGaps({ study: paused, times: new Map(), pots: ["1-A"], window, nowMs: now })).toEqual([]);
  });
  it("finds a gap between readings and closes it when they return", () => {
    const window = { startMs: now - 12 * hour, endMs: now };
    const times = new Map([["3-A", [0, 1, 2, 8, 9, 10, 11, 12].map(n => window.startMs + n * hour)]]);
    const gaps = walkerReadingGaps({ study: test, times, pots: ["3-A"], window, nowMs: now });
    expect(gaps).toEqual([{ pairingName: "3-A", startMs: window.startMs + 2 * hour, endMs: window.startMs + 8 * hour, ongoing: false }]);
    expect(walkerGapItems(gaps, pairings)[0].title).toBe("No readings from Pot 3 (sensor board D30GQN2F) for about 6 h");
  });
});
