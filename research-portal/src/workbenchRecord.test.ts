import { describe, expect, it, vi } from "vitest";
import { readRecordPages } from "./recordClient";
import {
  calibrationStep,
  calibrationSegments,
  gapItems,
  newSince,
  planItems,
  settingsItems,
  type AssignmentRow,
  type CommandRow,
} from "./recordModel";
import type { PairingRow } from "./types";
import { bucketRequestPlan, type PotBucket } from "./workbenchModel";
vi.mock("./supabase", () => ({ supabase: {} }));

const hour = 3_600_000;
const day = 24 * hour;

function bucket(pot: number, startMs: number, vwc: number | null, readings = 6, excluded = 0): PotBucket {
  return { pairingName: `Zone1-Pot${pot}`, startMs, readings, excluded, values: { vwc, raw: vwc == null ? null : vwc * 15, temperature: null, ec: null } };
}

describe("workbench windows and requests", () => {
  it("splits requests at the API's 1000-row page", () => {
    const pots = Array.from({ length: 24 }, (_, index) => `Zone1-Pot${index + 1}`);
    const window = { queryStartMs: 0, endMs: 30 * day, bucketMs: hour };
    const plan = bucketRequestPlan(pots, window);
    for (const call of plan) expect(Math.ceil((call.endMs - call.startMs) / hour) * call.pairingNames.length).toBeLessThanOrEqual(1000);
    // Every pot-bucket is requested exactly once.
    const covered = plan.reduce((sum, call) => sum + Math.ceil((call.endMs - call.startMs) / hour) * call.pairingNames.length, 0);
    expect(covered).toBe(24 * 30 * 24);
  });
});

describe("record lane", () => {
  const rows = (revision: string, overrides: Partial<AssignmentRow>[]): AssignmentRow[] => overrides.map((item, index) => ({
    revision_id: revision, pairing_name: `Zone1-Pot${index + 1}`, pot_number: index + 1, treatment: "control", target_vwc_percent: 34, calibration_name_snapshot: "Substrate v1", ...item,
  }));

  it("describes what a plan version changed, pot by pot", () => {
    const items = planItems(
      [{ id: "r1", version: 1, source: "manual", created_at: "2026-09-28T09:00:00Z", created_by: null }, { id: "r2", version: 2, source: "manual", created_at: "2026-10-02T09:14:00Z", created_by: null }],
      [{ id: "a1", event_type: "revision_created", revision_id: "r2", details: { summary: "Deficit pots: target 22%" }, created_at: "2026-10-02T09:14:00Z", actor_id: null }],
      [...rows("r1", [{}, {}, {}]), ...rows("r2", [{ calibration_name_snapshot: "Substrate v2" }, { target_vwc_percent: 22 }, {}])],
    );
    const second = items.find((item) => item.id === "revision:r2");
    expect(second?.title).toBe("Plan version 2: Deficit pots: target 22%");
    expect(second?.detail).toContain("Planned target 34% → 22% for Pot 2");
    expect(second?.detail).toContain("Calibration in the plan Substrate v1 → Substrate v2 for Pot 1");
    expect(second?.pots.sort()).toEqual(["Zone1-Pot1", "Zone1-Pot2"]);
  });

  it("titles a plan sent to the controller by what it did to watering, and keeps every event", () => {
    const audit = (id: string, event_type: string, plan_id: string | null, command_count?: number) => ({ id, event_type, revision_id: "r1", details: { ...(plan_id ? { plan_id } : {}), ...(command_count == null ? {} : { command_count }) }, created_at: `2026-12-01T2${id.slice(-1)}:00:00Z`, actor_id: null });
    const revision = [{ id: "r1", version: 1, source: "manual", created_at: "2026-12-01T19:00:00Z", created_by: null }];
    const audits = [audit("a1", "activation_requested", "off-1", 3), audit("a2", "activation_succeeded", "off-1"), audit("a3", "activation_requested", "off-2", 1), audit("a4", "activation_requested", "on-1", 4), audit("a5", "activation_succeeded", "on-1"), audit("a6", "activation_requested", "unread", 0), audit("a7", "activation_failed", null)];
    const plans = [{ id: "off-1", final_watering_state: "off" }, { id: "off-2", final_watering_state: "off" }, { id: "on-1", final_watering_state: "controller_managed" }];
    const titles = planItems(revision, audits, rows("r1", [{}]), plans).filter((item) => item.id.startsWith("audit:")).map((item) => item.title);
    // A study whose watering is off never reads as a watering request, and both saves stay listed.
    expect(titles).toEqual([
      "Plan sent to controller · watering off", "Controller applied plan · watering off", "Plan sent to controller · watering off",
      "Watering activation requested", "Watering activated on the controller",
      "Plan sent to controller", "Controller plan failed",
    ]);
    const details = planItems(revision, audits, rows("r1", [{}]), plans).filter((item) => item.id.startsWith("audit:")).map((item) => item.detail);
    expect(details.slice(0, 4)).toEqual(["3 controller commands", undefined, "1 controller command", "4 controller commands"]);
    expect(details[5]).toBe("0 controller commands");
    // Without the plan states nothing claims watering either way.
    expect(planItems(revision, audits, rows("r1", [{}])).filter((item) => item.id.startsWith("audit:")).map((item) => item.title)).toEqual([
      "Plan sent to controller", "Controller applied plan", "Plan sent to controller", "Plan sent to controller", "Controller applied plan", "Plan sent to controller", "Controller plan failed",
    ]);
    expect(planItems(revision, audits, rows("r1", [{}]), plans).find((item) => item.id === "audit:a7")?.status).toBe("failed");
    expect(planItems(revision, [], rows("r1", [{}]))[0].detail).toBe("1 pot in the plan");
  });

  it("keeps when a command was requested apart from when the controller confirmed it", () => {
    const base: CommandRow = { id: "c", command_type: "apply_calibration", payload: { calibration_name: "Substrate v2", pairing_names: ["Zone1-Pot1", "Zone9-Pot99"] }, status: "succeeded", requested_at: "2026-10-06T09:10:00Z", confirmed_at: null, started_at: null, completed_at: "2026-10-06T09:14:00Z", error: null, experiment_id: null, requested_by: null };
    const [calibration] = settingsItems([base], ["Zone1-Pot1"], "e-1");
    expect(calibration).toMatchObject({ kind: "calibration", pots: ["Zone1-Pot1"], happenedAt: Date.parse("2026-10-06T09:14:00Z"), recordedAt: Date.parse("2026-10-06T09:10:00Z") });
    expect(calibration.calibration?.name).toBe("Substrate v2");
    const failed = settingsItems([{ ...base, id: "f", command_type: "update_board_config", payload: { board: "B5" }, status: "failed", error: "No ack" }], ["Zone1-Pot1"], "e-1");
    expect(failed[0].title).toMatch(/failed/);
    for (const status of ["canceled", "expired", "unknown"] as const) {
      const item = settingsItems([{ ...base, id: status, command_type: "update_board_config", status }], ["Zone1-Pot1"], null)[0];
      expect(item.status).toBe(status);
      expect(item.title).not.toMatch(/failed|did not complete/);
    }
    expect(settingsItems([{ ...base, id: "o", command_type: "update_pairing", payload: { pairing_name: "Zone9-Pot99" } }], ["Zone1-Pot1"], "e-1")).toEqual([]);
  });

  it("reports pots that went silent together on one board as one gap", () => {
    const pairing = (pot: number, board: string) => ({ name: `Zone1-Pot${pot}`, sensor_key: `${board}:${pot}` }) as PairingRow;
    const gaps = gapItems([
      { pairingName: "Zone1-Pot1", startMs: 0, endMs: 3 * hour, ongoing: true },
      { pairingName: "Zone1-Pot2", startMs: 0, endMs: 3 * hour, ongoing: true },
      { pairingName: "Zone1-Pot3", startMs: hour, endMs: 3 * hour, ongoing: false },
    ], [pairing(1, "B3"), pairing(2, "B3"), pairing(3, "B4")]);
    expect(gaps).toHaveLength(2);
    expect(gaps.find((item) => item.pots.length === 2)?.title).toMatch(/Pots 1 and 2 \(sensor board B3\) since then/);
    expect(gaps.every((item) => item.basis === "derived")).toBe(true);
  });

  it("counts only recorded rows by other people as new since the last look", () => {
    const items = [
      { id: "n", kind: "note" as const, happenedAt: 10, recordedAt: 50, title: "", pots: [], basis: "recorded" as const, source: "" },
      { id: "g", kind: "gap" as const, happenedAt: 60, recordedAt: null, title: "", pots: [], basis: "derived" as const, source: "" },
      { id: "o", kind: "plan" as const, happenedAt: 20, recordedAt: null, title: "", pots: [], basis: "recorded" as const, source: "" },
    ];
    expect([...newSince(items, 30)]).toEqual(["n"]);
    expect(newSince(items, null).size).toBe(0);
    expect(newSince([{ ...items[0], actorId: "me" }], 30, "me").size).toBe(0);
  });

  it("explains a calibration step with the raw output", () => {
    const at = 10 * hour;
    const series = (scale: number, rawShift = 0) => Array.from({ length: 12 }, (_, index) => {
      const startMs = at - 6 * 600_000 + index * 600_000;
      const raw = 500 + (startMs >= at ? rawShift : 0);
      const factor = startMs >= at ? scale : 0.065;
      return { pairingName: "Zone1-Pot1", startMs, readings: 1, excluded: 0, values: { vwc: raw * factor, raw, temperature: null, ec: null } };
    });
    expect(calibrationStep(series(0.065 * 1.07), at)?.conclusion).toBe("calibration");
    expect(calibrationStep(series(0.065 * 1.07, 40), at)?.conclusion).toBe("physical-too");
    expect(calibrationStep(series(0.065), at)?.conclusion).toBe("unclear");
    expect(calibrationStep([], at)).toBeNull();
  });
});

describe("record completeness", () => {
  it("reads histories beyond the server's first thousand rows", async () => {
    const rows = Array.from({ length: 1001 }, (_, id) => ({ id }));
    const result = await readRecordPages(async (from, to) => rows.slice(from, to + 1));
    expect(result).toEqual(rows);
  });
  it("fails explicitly when a history exceeds the bounded review limit", async () => {
    const rows = [1, 2, 3];
    await expect(readRecordPages(async (from, to) => rows.slice(from, to + 1), 2)).rejects.toThrow("review limit");
    expect(await readRecordPages(async (from, to) => [1, 2].slice(from, to + 1), 2)).toEqual([1, 2]);
  });
});

describe("scientific export and calibration safeguards", () => {
  it("does not join readings across missing calibration buckets", () => {
    const rows = [bucket(1, 0, 30), bucket(1, 600000, 31), bucket(1, 1800000, 33), bucket(1, 2400000, null), bucket(1, 3000000, 35)];
    expect(calibrationSegments(rows, "vwc").map((segment) => segment.length)).toEqual([2, 1, 1]);
  });
  it("requires paired raw/calibrated observations and never reports an infinite ratio", () => {
    const at = 3600000;
    const rows = [-2, -1, 0, 1].map((index) => bucket(1, at + index * 600000, index < 0 ? 0 : 30));
    rows.forEach((row) => { row.values.raw = 500; });
    expect(calibrationStep(rows, at)).toBeNull();
    rows[0].values.vwc = 30;
    rows[1].values.vwc = 30;
    rows[1].values.raw = null;
    expect(calibrationStep(rows, at)).toBeNull();
  });
});
