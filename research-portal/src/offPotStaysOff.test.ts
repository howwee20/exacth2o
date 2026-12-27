import { describe, expect, it } from "vitest";
import { isWateringDisabled, restoreEntry, snapshotPots } from "./commissioning/topologyPlan";
import { assignmentForMode } from "./experimentSetup";
import { manualExperimentDraft } from "./experimentSpec";
import { validateExperimentDraft } from "./experimentValidation";
import { pairingTargetLabel, singlePairingEditorValues, singlePairingUpdatePayload } from "./settings/singlePairingEditor";
import { pairingWateringDisabled } from "./targetPresentation";
import type { PairingRow } from "./types";

// Target 40 with a 0 s opening: the controller does not water this pot.
const offPot: PairingRow = {
  id: 1,
  name: "Zone1-Pot7",
  zone: 1,
  pot_number: 7,
  group_name: "Bench A",
  source_sensor_id: 11,
  sensor_key: "board-a:1",
  source_valve_id: 21,
  valve_key: "0x20:1",
  wtc_percent_limit: 40,
  valve_open_time_ms: 0,
  measurement_interval_ms: 600_000,
};
const onPot: PairingRow = { ...offPot, id: 2, name: "Zone1-Pot8", pot_number: 8, sensor_key: "board-a:2", valve_key: "0x20:2", valve_open_time_ms: 5_000 };

// Loaded at run time so the type checker does not need declarations for the edge module.
const experimentPolicyPath = new URL("../../supabase/functions/experiment-builder/experiment-policy.mjs", import.meta.url).href;

describe("an off pot stays off when opened and saved", () => {
  it("every portal check calls it off", () => {
    expect(pairingWateringDisabled(offPot)).toBe(true);
    expect(isWateringDisabled(offPot)).toBe(true);
    expect(pairingWateringDisabled({ ...offPot, valve_open_time_ms: 5_000, measurement_interval_ms: 0 })).toBe(true);
    expect(pairingWateringDisabled(onPot)).toBe(false);
  });

  it("opens in the experiment draft as off and saves as off", async () => {
    const draft = manualExperimentDraft([offPot], [offPot.name]);
    draft.name = "Off pot trial";
    draft.mode = "controlled";
    expect(draft.assignments[0]).toMatchObject({ watering_enabled: false, target_vwc_percent: 40, valve_open_seconds: null });
    expect(assignmentForMode(offPot, "controlled")).toMatchObject({ watering_enabled: false, valve_open_seconds: null });
    expect(validateExperimentDraft(draft, [offPot])).toEqual([]);

    const { compileControlPlan } = await import(/* @vite-ignore */ experimentPolicyPath);
    const ids = ["a", "b", "c", "d"];
    const unchanged = compileControlPlan(draft, [offPot], () => ids.shift());
    expect(unchanged.messages).toEqual([]);
    expect(unchanged.plan.commands).toEqual([]);

    // Changing only the interval keeps it off: disable_watering, never an opening.
    draft.assignments[0].measurement_interval_minutes = 5;
    const changed = compileControlPlan(draft, [offPot], () => "id");
    const update = changed.plan.commands.find((command: { command_type: string }) => command.command_type === "bulk_update_pairings");
    expect(changed.plan.commands).toHaveLength(1);
    expect(update.payload).toStrictEqual({
      pairing_names: [offPot.name],
      live_study: true,
      study_bindings: [{
        name: offPot.name, sensor_key: offPot.sensor_key, valve_key: offPot.valve_key,
        calibration_name: offPot.calibration_name,
      }],
      measurement_interval_seconds: 300,
      disable_watering: true,
    });
    expect(JSON.stringify(changed.plan)).not.toContain("open_time_seconds");
  });

  it("opens in the settings editor as off and saves as off", () => {
    const editor = singlePairingEditorValues(offPot);
    expect(editor).toEqual({ wateringEnabled: false, target: "40", openSeconds: "", intervalSeconds: "600" });
    const payload = singlePairingUpdatePayload({
      pairingName: offPot.name, newName: offPot.name, groupName: "Bench A",
      wateringEnabled: editor.wateringEnabled, target: editor.target, openSeconds: editor.openSeconds, intervalSeconds: editor.intervalSeconds,
    });
    expect(payload).toEqual({ pairing_name: offPot.name, new_name: offPot.name, group_name: "Bench A", disable_watering: true, measurement_interval_seconds: 600 });
    expect(payload).not.toHaveProperty("open_time_seconds");
    expect(pairingTargetLabel(offPot)).toBe("Disabled");
    expect(pairingTargetLabel(onPot)).toBe("40%");
  });

  it("a blank interval keeps the current one", () => {
    const payload = singlePairingUpdatePayload({
      pairingName: offPot.name, newName: offPot.name, groupName: "Bench A",
      wateringEnabled: false, target: "40", openSeconds: "", intervalSeconds: "",
    });
    expect(payload).not.toHaveProperty("measurement_interval_seconds");
    expect(singlePairingEditorValues({ ...offPot, measurement_interval_ms: 0 }).intervalSeconds).toBe("");
  });

  it("an autocalibrate restore never switches an off pot on", () => {
    const [noInterval] = snapshotPots([{ ...offPot, valve_open_time_ms: 5_000, measurement_interval_ms: 0 }], [offPot.name]);
    expect(noInterval.wateringDisabled).toBe(true);
    expect(restoreEntry(noInterval)).toMatchObject({ target_vwc: null, valve_open_time_ms: 5_000, measurement_interval_ms: 30_000 });
    const [zeroOpening] = snapshotPots([offPot], [offPot.name]);
    expect(restoreEntry(zeroOpening)).toMatchObject({ target_vwc: 40, valve_open_time_ms: 0 });
  });
});
