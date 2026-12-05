import { describe, expect, it } from "vitest";
import { measurementFreshness } from "./measurementFreshness";
import {
  orderHomeExperiments, latestMeasurementByPot,
  reportingCoverage,
  withReportingCoverage,
  pairingTargetText,
  targetLinesForPairings
} from "./experimentMeasurement";
import { pairingWateringDisabled, presentTarget, wateringDisabledTarget } from "./targetPresentation";
import type { PortalExperiment } from "./experimentRegistry";
import type { PairingRow } from "./types";

function pairing(name: string, overrides: Partial<PairingRow> = {}): PairingRow {
  return {
    id: 1,
    name,
    zone: 1,
    pot_number: Number(name.replace(/\D/g, "")) || 1,
    source_sensor_id: 1,
    sensor_key: `board:${name}`,
    source_valve_id: 1,
    valve_key: `0x20:${name}`,
    wtc_percent_limit: 30,
    valve_open_time_ms: 3000,
    measurement_interval_ms: 600_000,
    ...overrides,
  };
}

const active = { status: "active" as const, wateringState: "controller_managed" as const, mode: "controlled" as const };

describe("presentTarget", () => {
  it("keeps an intentional 0% target distinct from no target, disabled watering, sensing only and completion", () => {
    expect(presentTarget({ target: 0 }).label).toBe("Target 0% VWC");
    expect(presentTarget({ target: 0 }).kind).toBe("zero_target");
    expect(presentTarget({ target: null }).label).toBe("No target set");
    expect(presentTarget({ target: wateringDisabledTarget }).label).toBe("Watering disabled");
    expect(presentTarget({ target: 30, sensingOnly: true }).label).toBe("Sensing only");
    expect(presentTarget({ target: 30, experimentStatus: "completed" }).label).toBe("Completed · target was 30% VWC");
    expect(presentTarget({ target: 30 }).label).toBe("Target 30% VWC");
    expect(presentTarget({ target: 30, distinctTargets: [25, 30] }).kind).toBe("mixed");
  });

  it("matches the controller's rule for when watering is disabled", () => {
    expect(pairingWateringDisabled(pairing("Pot 1", { wtc_percent_limit: -999_999 }))).toBe(true);
    expect(pairingWateringDisabled(pairing("Pot 1", { valve_open_time_ms: 0 }))).toBe(true);
    expect(pairingWateringDisabled(pairing("Pot 1", { wtc_percent_limit: 0 }))).toBe(false);
    expect(pairingWateringDisabled(pairing("Pot 1", { measurement_interval_ms: 0 }))).toBe(true);
  });
});

describe("targetLinesForPairings", () => {
  const treatment = (item: PairingRow) => (item.pot_number % 2 ? "control" : "drought") as "control" | "drought";

  it("draws one labelled line per treatment with a single applied target", () => {
    const lines = targetLinesForPairings([
      pairing("Pot 1", { wtc_percent_limit: 35 }),
      pairing("Pot 3", { wtc_percent_limit: 35 }),
      pairing("Pot 2", { wtc_percent_limit: 20 }),
    ], treatment, active);
    expect(lines).toEqual([
      { value: 35, label: "Current control target 35%", tone: "control" },
      { value: 20, label: "Current drought target 20%", tone: "drought" },
    ]);
  });

  it("draws nothing for mixed, disabled or completed groups", () => {
    expect(targetLinesForPairings([pairing("Pot 1", { wtc_percent_limit: 35 }), pairing("Pot 3", { wtc_percent_limit: 30 })], treatment, active)).toEqual([]);
    expect(targetLinesForPairings([pairing("Pot 1", { valve_open_time_ms: 0 })], treatment, active)).toEqual([]);
    expect(targetLinesForPairings([pairing("Pot 1")], treatment, { ...active, wateringState: "off" })).toEqual([{ value: 30, label: "Current target 30% · plan sensing only", tone: "control" }]);
    expect(targetLinesForPairings([pairing("Pot 1")], treatment, { ...active, status: "completed" })).toEqual([]);
  });

  it("describes each pot's target for tooltips", () => {
    expect(pairingTargetText(pairing("Pot 1", { wtc_percent_limit: 0 }), active)).toBe("Target 0% VWC");
    expect(pairingTargetText(pairing("Pot 1", { wtc_percent_limit: -999_999 }), active)).toBe("Watering disabled");
    expect(pairingTargetText(pairing("Pot 1"), { ...active, mode: "observation" })).toBe("Controller target 30% VWC · plan sensing only");
    expect(pairingTargetText(pairing("Pot 1", { valve_open_time_ms: 0 }), { ...active, mode: "observation" })).toBe("Watering disabled");
  });
});

describe("reporting coverage", () => {
  it("does not let one live pot make a silent experiment look current", () => {
    const now = Date.parse("2026-10-07T16:00:00Z");
    const pots = Array.from({ length: 12 }, (_, index) => ({ name: `Pot ${index + 1}`, measurement_interval_ms: 120_000 }));
    const latest = latestMeasurementByPot([
      { pairing_name: "Pot 1", device_recorded_at: new Date(now - 60_000).toISOString() },
      ...pots.slice(1).map((p) => ({ pairing_name: p.name, device_recorded_at: new Date(now - 60 * 3_600_000).toISOString() })),
    ]);
    const coverage = reportingCoverage(pots, latest, now);
    expect(coverage).toEqual({ reporting: 1, total: 12 });
    const freshness = withReportingCoverage(measurementFreshness({ measuredAt: now - 60_000, expectedIntervalMs: 120_000, nowMs: now }), coverage);
    expect(freshness.state).toBe("partial");
    expect(freshness.label).toBe("1 of 12 reporting");
    expect(freshness.detail).toMatch(/^1 of 12 pots have a current reading/);
    // All reporting: unchanged.
    expect(withReportingCoverage(measurementFreshness({ measuredAt: now, nowMs: now }), { reporting: 12, total: 12 }).state).toBe("current");
  });
});

describe("home experiment ordering", () => {
  it("places the current run first and keeps completed numbered runs together", () => {
    const make = (name: string, status: PortalExperiment["status"]): PortalExperiment => ({
      id: name, name, status, mode: "controlled", shortDescription: "", pairingNames: [], groupNames: [],
    });
    const runs = [make("SWC Saturation Calibration", "completed"), make("Matt Experiment 10", "completed"),
      make("Matt Experiment 2", "completed"), make("Huiqiao Pan experiment", "active"), make("Matt Experiment 1", "completed")];
    expect(orderHomeExperiments(runs).map(run => run.name)).toEqual([
      "Huiqiao Pan experiment", "Matt Experiment 1", "Matt Experiment 2", "Matt Experiment 10", "SWC Saturation Calibration",
    ]);
    expect(runs[0].name).toBe("SWC Saturation Calibration");
  });
});
