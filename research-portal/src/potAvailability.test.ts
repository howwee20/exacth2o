import { describe, expect, it, vi } from "vitest";

import { physicalPairings } from "./autocalibrate/fieldMap";
import { RHEE_MAP as FIELD_MAP } from "../../supabase/functions/_shared/fixtures/rhee-routes.mjs";
import { autopairBlockReason } from "./autocalibrate/selection";
import { experimentFieldPots } from "./ExperimentPotPicker";
import { activeExperimentPotOccupancy, experimentPotHolds, readingsForExperiment, type PortalExperiment } from "./experimentRegistry";
import { readingsForPairings } from "./pairingHistory";
import type { PairingRow, SensorReading } from "./types";
import { listedPots } from "../../supabase/functions/_shared/pot-availability.mjs";

vi.mock("./supabase", () => ({ supabase: {} }));

// Rhee as the Dec 2 audit found it. Pan runs on pots 65-76 under "Huiqiao-" names, Calibration
// Test on pots 1-12, and the valves of Pan's six even pots still carry an older pairing name.
const route = (pot: number) => { const row = FIELD_MAP.find((entry) => entry.pot === pot)!; return `0x${row.relayAddress!.toString(16)}:${row.channel}`; };
const row = (name: string, pot: number, sensor: string, watering = false): PairingRow => ({
  id: pot * 10 + name.length, name, zone: Math.ceil(pot / 25), pot_number: pot, source_sensor_id: pot, sensor_key: sensor,
  source_valve_id: pot, valve_key: route(pot), wtc_percent_limit: watering ? 35 : -999999, valve_open_time_ms: watering ? 4000 : 0, measurement_interval_ms: 600_000,
});
const panPots = Array.from({ length: 12 }, (_, index) => 65 + index);
const calPots = Array.from({ length: 12 }, (_, index) => 1 + index);
const pan = panPots.map((pot) => row(`Huiqiao-Zone3-Pot${pot}`, pot, `D30GQN2E:${String.fromCharCode(79 + pot - 65)}`, true));
const older = [66, 68, 70, 72, 74, 76].map((pot) => row(`Zone${Math.ceil(pot / 25)}-Pot${pot}`, pot, `D30GQN2D:old${pot}`));
const cal = calPots.map((pot) => row(`Zone1-Pot${String(pot).padStart(2, "0")}`, pot, `D30GQN2D:${String.fromCharCode(64 + pot)}`));
const pot49 = row("Zone2-Pot49", 49, "D30GQN2D:x");
const pot13 = row("Zone1-Pot13", 13, "D30GQN2D:M");
const pairings = [...cal, pot13, pot49, ...pan, ...older];
const study = (id: string, name: string, status: PortalExperiment["status"], rows: PairingRow[]): PortalExperiment => ({
  id, databaseId: `db-${id}`, name, shortDescription: "", mode: "controlled", status, groupNames: [], pairingNames: rows.map((item) => item.name),
  assignments: rows.map((item) => ({ pairing_name: item.name, zone: item.zone, pot_number: item.pot_number, crop: null, treatment: null, block: null, substrate: null,
    target_vwc_percent: null, measurement_interval_minutes: 10, sensor_key_snapshot: item.sensor_key, valve_key_snapshot: item.valve_key })),
});
const panStudy = study("pan", "Huiqiao Pan experiment", "active", pan);
const calStudy = study("calibration-test", "Calibration Test", "published_sensing", cal);
const qaStudy = study("qa", "QA Dec 2 Rhee lifecycle", "published_sensing", [pot49]);
const catalog = [panStudy, calStudy];

/** What the New experiment pot map offers. */
const builderPots = (experiments: readonly PortalExperiment[], editing?: string) => experimentFieldPots(FIELD_MAP, pairings, experimentPotHolds(experiments, editing))!;
/** What the Autopair page (Settings → Autopair) says about one pot. */
const autopair = (pot: number, experiments: readonly PortalExperiment[]) => {
  const physical = physicalPairings(pairings, FIELD_MAP);
  return physical.filter((item) => item.pot_number === pot).map((item) => autopairBlockReason(item, physical, experimentPotHolds(experiments), FIELD_MAP));
};

describe("one availability rule for study setup and both AutoPair screens", () => {
  it("holds back only the pots read through a sensor adapter that is not answering, and names the adapter", () => {
    const healthy = builderPots([]);
    const dark = experimentFieldPots(FIELD_MAP, pairings, experimentPotHolds([]), ["D30GQN2D"])!;
    // With no study running, the free pots read through D30GQN2D are the calibration pots, 13 and 49.
    const onAdapter = [...healthy.available].filter(([, pairing]) => pairing?.sensor_key.startsWith("D30GQN2D:")).map(([pot]) => pot);
    expect(onAdapter).toEqual(expect.arrayContaining([...calPots, 13, 49]));
    expect([...dark.sensorDown].sort((a, b) => a - b)).toEqual(onAdapter.sort((a, b) => a - b));
    for (const pot of onAdapter) {
      expect(dark.available.has(pot)).toBe(false);
      expect(dark.occupancy.get(pot)).toBe("Sensor adapter D30GQN2D not answering");
    }
    // Every other pot is exactly as free as before, and a pot waiting for AutoPair has no sensor to lose.
    expect(dark.available.size).toBe(healthy.available.size - onAdapter.length);
    expect(dark.unpaired).toEqual(healthy.unpaired);
    expect(dark.locked).toEqual(healthy.locked);
    expect(healthy.sensorDown.size).toBe(0);
  });

  it("counts pots a study holds, locked valves and unconfirmed valves apart from pots waiting for AutoPair", () => {
    const pots = builderPots(catalog);
    const inUse = [...pots.occupancy.keys()];
    for (const pot of [...inUse, ...pots.locked, ...pots.unconfirmed]) expect(pots.unpaired.has(pot)).toBe(false);
    for (const pot of pots.unpaired) expect(pots.available.get(pot)).toBeNull();
    expect(pots.unpaired.has(13)).toBe(false);
    expect(pots.unpaired.has(14)).toBe(true);
    expect([...pots.unconfirmed].sort((a, b) => a - b)).toEqual([63, 87, 88, 89, 90]);
    // Pan's pots are in use by a running study; they are never also "locked" or "unpaired".
    for (const pot of panPots) expect(pots.locked.has(pot) || pots.unpaired.has(pot)).toBe(false);
  });

  it("blocks Calibration Test pots 1-12 and Pan pots 65-76 in the New experiment picker, naming the study", () => {
    const pots = builderPots(catalog);
    for (const pot of calPots) {
      expect(pots.available.has(pot)).toBe(false);
      expect(pots.occupancy.get(pot)).toBe("In use by Calibration Test");
    }
    for (const pot of panPots) {
      expect(pots.available.has(pot)).toBe(false);
      expect(pots.occupancy.get(pot)).toBe("In use by Huiqiao Pan experiment");
    }
    expect(pots.available.get(13)?.name).toBe("Zone1-Pot13");
    expect(pots.available.get(49)?.name).toBe("Zone2-Pot49");
  });

  it("blocks the same pots on the Autopair page, where pots 1 and 2 used to read as ready", () => {
    for (const pot of calPots) expect(autopair(pot, catalog)).toEqual(["In use by Calibration Test"]);
    for (const pot of panPots) expect(autopair(pot, catalog).every((reason) => reason === "In use by Huiqiao Pan experiment")).toBe(true);
    expect(autopair(13, catalog)).toEqual([null]);
    expect(autopair(49, catalog)).toEqual([null]);
  });

  it("gives the same answer on both screens for every paired pot", () => {
    for (const experiments of [catalog, [...catalog, qaStudy], [panStudy]]) {
      const pots = builderPots(experiments);
      for (const pot of new Set(pairings.map((item) => item.pot_number))) {
        const free = autopair(pot, experiments).every((reason) => reason === null);
        expect([pot, pots.available.has(pot)]).toEqual([pot, free]);
      }
    }
  });

  it("locks pot 49 as soon as the catalog shows the study that took it, and frees it when that study completes", () => {
    expect(builderPots(catalog).available.has(49)).toBe(true);
    const taken = builderPots([...catalog, qaStudy]);
    expect(taken.available.has(49)).toBe(false);
    expect(taken.occupancy.get(49)).toBe("In use by QA Dec 2 Rhee lifecycle");
    expect(autopair(49, [...catalog, qaStudy])).toEqual(["In use by QA Dec 2 Rhee lifecycle"]);
    expect(builderPots([...catalog, { ...qaStudy, status: "completed" }]).available.has(49)).toBe(true);
  });

  it("AutoPair never exempts a study: its own pots stay held while it runs", () => {
    // Study setup lets Calibration Test keep its own pots while it is edited; AutoPair does not take them.
    expect(activeExperimentPotOccupancy(catalog, calStudy.databaseId, pairings).has("Zone1-Pot01")).toBe(false);
    expect(autopair(1, catalog)).toEqual(["In use by Calibration Test"]);
  });
});

describe("historical pot aliases", () => {
  const editingPan = () => listedPots(pairings, experimentPotHolds(catalog, panStudy.databaseId), { keep: panStudy.pairingNames });

  it("lists each of Pan's pots once in its editor: the six duplicate choices are gone", () => {
    const listed = editingPan();
    const panRows = listed.filter((pot) => panPots.includes(pot.pairing.pot_number));
    expect(panRows.map((pot) => pot.pairing.name)).toEqual(pan.map((item) => item.name));
    expect(panRows.every((pot) => pot.free)).toBe(true);
    expect(pairings.length - listed.length).toBe(6);
    for (const name of older.map((item) => item.name)) expect(listed.some((pot) => pot.pairing.name === name)).toBe(false);
  });

  it("holds an older name for another study, so it cannot be picked as a second pot 66", () => {
    const occupancy = activeExperimentPotOccupancy(catalog, undefined, pairings);
    expect(occupancy.get("Zone3-Pot66")).toEqual([{ experimentId: "db-pan", experimentName: "Huiqiao Pan experiment" }]);
    expect(occupancy.get("Zone4-Pot76")?.[0].experimentName).toBe("Huiqiao Pan experiment");
    expect(occupancy.has("Zone2-Pot49")).toBe(false);
  });

  it("loses and relabels no reading: every pairing keeps its own name, sensor and history", () => {
    const at = "2026-12-01T12:00:00.000Z";
    const reading = (item: PairingRow, id: number): SensorReading => ({ id, event_id: `e${id}`, pairing_name: item.name, sensor_key: item.sensor_key,
      raw_value: 1850, calibrated_value: 20, temperature: null, electrical_conductivity: null, device_recorded_at: at, server_received_at: at });
    const readings = [reading(pan[1], 1), reading(older[0], 2)];
    const before = JSON.stringify(pairings);
    editingPan();
    experimentPotHolds(catalog);
    // The inventory the rest of the portal reads is untouched.
    expect(JSON.stringify(pairings)).toBe(before);
    // Pan's record still holds only Pan's sensor; the older pairing's reading is still its own.
    expect(readingsForExperiment(readings, panStudy).map((item) => [item.pairing_name, item.sensor_key])).toEqual([["Huiqiao-Zone3-Pot66", "D30GQN2E:P"]]);
    expect(readingsForPairings(readings, pairings).map((item) => item.pairing_name).sort()).toEqual(["Huiqiao-Zone3-Pot66", "Zone3-Pot66"]);
    // The alias is still reachable from the pot it shares a valve with.
    const pot66 = editingPan().find((pot) => pot.pairing.pot_number === 66)!;
    expect(pot66.aliases.map((item) => [item.name, item.sensor_key])).toEqual([["Huiqiao-Zone3-Pot66", "D30GQN2E:P"], ["Zone3-Pot66", "D30GQN2D:old66"]]);
  });
});
