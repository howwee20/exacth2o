import { describe, expect, it } from "vitest";
import { experimentBriefHtml, experimentReadingsCsv, type ExperimentReportInput } from "./experimentReport";
import type { PortalExperiment } from "./experimentRegistry";
import type { PairingRow, SensorReading } from "./types";

// Matt Experiment 1 was recorded before plans kept a pot list. Its saved plan has no assignments at all, and the
// export stopped the page when it looked a pot up in a list that was not there.
describe("exporting a study recorded before plans kept a pot list", () => {
  const pairing = { id: 1, name: "Zone2-Pot41", zone: 2, pot_number: 41, source_sensor_id: 1, sensor_key: "D30GQN2D:p", source_valve_id: 1,
    valve_key: "0x20:9", wtc_percent_limit: 25, valve_open_time_ms: 2000, measurement_interval_ms: 600000 } as PairingRow;
  const experiment = { id: "matt-experiment", name: "Matt Experiment 1", shortDescription: "", mode: "controlled", status: "completed", wateringState: "off",
    groupNames: [], pairingNames: [pairing.name], endedAt: "2026-07-23T14:46:34Z", currentSpec: { name: "Matt Experiment 1" } } as unknown as PortalExperiment;
  const reading = { id: 1, pairing_name: pairing.name, sensor_key: pairing.sensor_key, raw_value: 2400, calibrated_value: 21.1, temperature: null,
    electrical_conductivity: null, device_recorded_at: "2026-07-23T14:41:00Z", server_received_at: "2026-07-23T14:41:05Z", quality_flags: null } as unknown as SensorReading;
  const input: ExperimentReportInput = { experiment, pairings: [pairing], readings: [reading], events: [], problems: [],
    startMs: Date.parse("2026-07-20T00:00:00Z"), endMs: Date.parse("2026-07-23T14:46:34Z"), generatedAt: Date.parse("2026-12-02T05:00:00Z"), source: "test" };

  it("writes the CSV", () => {
    const csv = experimentReadingsCsv(input);
    expect(csv).toContain("Zone2-Pot41");
    expect(csv).toContain("21.1");
  });
  it("writes the brief", () => {
    const page = experimentBriefHtml(input);
    expect(page).toContain("Matt Experiment 1");
    expect(page).toContain("41");
  });
});
