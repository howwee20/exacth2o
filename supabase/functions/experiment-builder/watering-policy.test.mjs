import assert from "node:assert/strict";
import test from "node:test";
import { compileControlPlan, inventoryFromDeviceConfig, validatePracticeDraft } from "./experiment-policy.mjs";
import {
  channelLabel,
  practiceContext,
  reviewedState,
  sensorProvenance,
  studyDraft,
  pulseSecondsOrNull,
  wateringAction,
  wateringDraft,
  wateringPolicy,
  wateringReview,
} from "./watering-policy.mjs";

const letters = "ABCDEFGHIJKL";
const pairing = (pot, limit = -999999, prefix = "") => ({
  name: `${prefix}Zone1-Pot${pot}`,
  Sensor: { boardSerialId: "D30GQN2D", address: letters[pot - 1] },
  Valve: { relayAddress: "0x20", address: String(pot) },
  Calibration: { name: "matts greenhouse pots" },
  WTCPercentLimit: limit,
  ValveOpenTime: 1000,
  MeasurementInterval: 600000,
});
const inventoryFor = (pairings) => inventoryFromDeviceConfig({ pairings, groups: [] });
const rows = (count, prefix = "") => Array.from({ length: count }, (_, index) => ({
  pairing_name: `${prefix}Zone1-Pot${index + 1}`, zone: 1, pot_number: index + 1, crop: null, treatment: null, block: null,
  substrate: null, target_vwc_percent: null, measurement_interval_minutes: 10, notes: null,
  sensor_key_snapshot: `D30GQN2D:${letters[index]}`,
}));
const calibrationTest = { id: "study-1", name: "Calibration Test", description: "", mode: "calibration", status: "active",
  watering_state: "off", recording_state: "recording", current_revision_id: "rev-1", updated_at: "2026-12-02T12:00:00Z" };

test("only the five watering actions exist", () => {
  for (const action of ["start_watering", "stop_watering", "pause", "resume", "stop"]) assert.equal(wateringAction(action), action);
  for (const action of ["water", "manual_water", "", null, undefined, "complete"]) assert.equal(wateringAction(action), null);
});

test("the watering review uses the physical pot number for a legacy pairing name", () => {
  const pairingName = "52-X";
  const inventory = inventoryFromDeviceConfig({
    pairings: [{ ...pairing(1), name: pairingName }],
  }, new Map([[pairingName, { zone: 1, pot_number: 51 }]]));
  const base = studyDraft(calibrationTest, null, [{
    ...rows(1)[0], pairing_name: pairingName, pot_number: 51, target_vwc_percent: 25,
  }], inventory);
  const { draft, plan } = compileControlPlan(wateringDraft(base, "start_watering"), inventory);
  const review = wateringReview({ action: "start_watering", experiment: calibrationTest, base, next: draft, plan, inventory });
  assert.equal(review.can_apply, true);
  assert.equal(review.pots[0].pot_number, 51);
  assert.equal(review.pots[0].target_after, 25);
});

test("the experiment's own plan is the starting point, with cadence taken from the controller", () => {
  const inventory = inventoryFor([pairing(1), pairing(2, 35)]);
  const spec = { name: "old", assignments: [
    { pairing_name: "Zone1-Pot1", watering_enabled: false, target_vwc_percent: 28, valve_open_seconds: 3, measurement_interval_minutes: 5, treatment: "Dry" },
  ] };
  const draft = studyDraft(calibrationTest, spec, rows(2), inventory);
  assert.equal(draft.name, "Calibration Test");
  assert.equal(draft.mode, "calibration");
  // Pot 1 follows its saved plan; its cadence is the controller's 10 minutes, not the plan's stale 5.
  assert.deepEqual(draft.assignments[0], { pairing_name: "Zone1-Pot1", crop: null, treatment: "Dry", block: null, substrate: null,
    watering_enabled: false, target_vwc_percent: 28, valve_open_seconds: 3, measurement_interval_minutes: 10, notes: null });
  // Pot 2 has no saved plan entry, so it is described as the controller has it: watering at 35%.
  assert.equal(draft.assignments[1].watering_enabled, true);
  assert.equal(draft.assignments[1].target_vwc_percent, 35);
  assert.equal(draft.assignments[1].valve_open_seconds, 1);
  // A plan made from it that changes nothing asks the controller for nothing.
  assert.equal(compileControlPlan(wateringDraft(draft, "resume", { pausedPolicy: wateringPolicy(draft) }), inventory).plan.commands.length, 0);
});

test("Stop, Pause and Stop watering turn every pot off and keep the targets", () => {
  const inventory = inventoryFor([pairing(1, 30), pairing(2, 40)]);
  const base = studyDraft(calibrationTest, null, rows(2), inventory);
  for (const action of ["stop_watering", "pause", "stop"]) {
    const next = wateringDraft(base, action);
    assert.deepEqual(wateringPolicy(next), []);
    assert.deepEqual(next.assignments.map((item) => item.target_vwc_percent), [30, 40]);
    const { plan, messages } = compileControlPlan(next, inventory);
    assert.deepEqual(messages, []);
    assert.deepEqual(plan.commands.map((command) => command.command_type), ["bulk_update_pairings"]);
    assert.deepEqual(plan.commands[0].payload, { live_study:true, study_bindings:inventory.slice(0,2).map(({name,sensor_key,valve_key,calibration_name}) => ({name,sensor_key,valve_key,calibration_name})), pairing_names: ["Zone1-Pot1", "Zone1-Pot2"], measurement_interval_seconds: 600, disable_watering: true });
  }
});

test("Start waters the pots that have a target and leaves the rest off", () => {
  const inventory = inventoryFor([pairing(1), pairing(2), pairing(3)]);
  const base = studyDraft(calibrationTest, null, rows(3), inventory);
  assert.deepEqual(wateringPolicy(wateringDraft(base, "start_watering")), []);
  const next = wateringDraft(base, "start_watering", { targets: { "Zone1-Pot1": 30, "Zone1-Pot2": 30, "Zone1-Pot3": null } });
  assert.deepEqual(wateringPolicy(next), [
    { pairing_name: "Zone1-Pot1", target_vwc_percent: 30, valve_open_seconds: 1 },
    { pairing_name: "Zone1-Pot2", target_vwc_percent: 30, valve_open_seconds: 1 },
  ]);
  const { plan } = compileControlPlan(next, inventory);
  assert.deepEqual(plan.commands[0].payload, { live_study:true, study_bindings:inventory.slice(0,2).map(({name,sensor_key,valve_key,calibration_name}) => ({name,sensor_key,valve_key,calibration_name})), pairing_names: ["Zone1-Pot1", "Zone1-Pot2"], measurement_interval_seconds: 600, target_vwc: 30, open_time_seconds: 1 });
  // Text is not a target.
  assert.deepEqual(wateringPolicy(wateringDraft(base, "start_watering", { targets: { "Zone1-Pot1": "30" } })), []);
});

test("Start uses five seconds for a missing duration and keeps existing pulse settings", () => {
  const inventory = inventoryFor([{ ...pairing(1), ValveOpenTime: 0 }, pairing(2)]);
  const base = studyDraft(calibrationTest, null, rows(2), inventory);
  const targets = { "Zone1-Pot1": 25, "Zone1-Pot2": 25 };
  const next = wateringDraft(base, "start_watering", { targets });
  const { plan } = compileControlPlan(next, inventory);
  assert.deepEqual(plan.commands.map(command => command.payload.open_time_seconds), [5, 1]);
  assert.equal(wateringDraft(base, "stop_watering").assignments[0].valve_open_seconds, null);
});

test("Resume restores exactly what Pause kept", () => {
  const inventory = inventoryFor([pairing(1), pairing(2), pairing(3)]);
  const base = studyDraft(calibrationTest, { assignments: rows(3).map((row) => ({ ...row, watering_enabled: false, target_vwc_percent: 22, valve_open_seconds: 2 })) }, rows(3), inventory);
  const kept = [{ pairing_name: "Zone1-Pot2", target_vwc_percent: 35, valve_open_seconds: 4 }];
  assert.deepEqual(wateringPolicy(wateringDraft(base, "resume", { pausedPolicy: kept })), kept);
  assert.deepEqual(wateringPolicy(wateringDraft(base, "resume", { pausedPolicy: null })), []);
});

test("sensor provenance: Calibration Test pots 1-7 were matched, 8-12 were assigned by order", () => {
  const run = {
    setup: { name: "Calibration Test", pots: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((pot) => ({ pot, group: "A", target: null })) },
    progress: { matches: [4, 5, 6, 7].map((pot) => ({ pot, name: `Zone1-Pot${pot}`, sensorKey: `D30GQN2D:${letters[pot - 1]}`, valveKey: `0x20:${pot}`, delta: 40 })) },
    field_continuation: {
      pots: [4, 5, 6, 7, 8, 9, 10, 11, 12],
      field: [{ pot: 1, key: "D30GQN2D:A", before: 2017.27, after: 2034.01 }, { pot: 2, key: "D30GQN2D:B", before: 2029.11, after: 2119.26 }, { pot: 3, key: "D30GQN2D:C", before: 1994.22, after: 2037.33 }],
    },
  };
  const pots = rows(12).map((row) => ({ pairing_name: row.pairing_name, pot_number: row.pot_number, sensor_key: row.sensor_key_snapshot }));
  const provenance = sensorProvenance(pots, [run]);
  assert.deepEqual(pots.map((pot) => provenance.get(pot.pairing_name)),
    [...Array(7).fill("matched"), ...Array(5).fill("by_order")]);
  // With no saved run nothing can be said, and that is what is reported.
  assert.deepEqual([...sensorProvenance(pots, []).values()], Array(12).fill("not_recorded"));
  // A measured match for a different sensor says nothing about the sensor now on the pot.
  assert.equal(sensorProvenance([{ pairing_name: "Zone1-Pot4", pot_number: 4, sensor_key: "D30GQN2D:Z" }], [run]).get("Zone1-Pot4"), "not_recorded");
});

test("the review states what changes in short labels", () => {
  const inventory = inventoryFor(Array.from({ length: 12 }, (_, index) => pairing(index + 1)));
  const base = studyDraft(calibrationTest, null, rows(12), inventory);
  const review = (action, options = {}, experiment = calibrationTest, channelCode = null) => {
    const next = wateringDraft(base, action, options);
    const compiled = compileControlPlan(next, inventory);
    return wateringReview({ action, experiment, base, next: compiled.draft, plan: compiled.plan, inventory, provenance: new Map(), channelCode, messages: compiled.messages });
  };
  const targets = Object.fromEntries(rows(12).map((row) => [row.pairing_name, 30]));
  const start = review("start_watering", { targets });
  assert.equal(start.can_apply, true);
  assert.equal(start.command_count, 1);
  assert.equal(start.controller_pauses, false);
  assert.equal(start.pots.length, 12);
  assert.deepEqual(start.pots[0], { pairing_name: "Zone1-Pot1", pot_number: 1, watering_before: false, target_before: null, watering_after: true,
    target_after: 30, planned_target: 30, valve_open_seconds: 1, changes: true, sensor: "not_recorded" });
  assert.equal(review("start_watering").reason, "Set a target");
  assert.equal(review("stop_watering").reason, "Watering already off");
  assert.equal(review("pause").reason, "Watering off");
  assert.equal(review("resume").reason, "Not paused");
  assert.equal(review("start_watering", { targets }, { ...calibrationTest, mode: "observation" }).reason, "Sensing-only study");
  assert.equal(review("start_watering", { targets }, { ...calibrationTest, status: "completed" }).reason, "Completed · read only");
  assert.equal(review("start_watering", { targets }, { ...calibrationTest, status: "activating" }).reason, "Settings applying");
  assert.equal(review("start_watering", { targets }, calibrationTest, "CONTROLLER_EXECUTOR_OFFLINE").reason, "Controller offline");
  // Stop on a study that is not watering sends nothing and still ends recording.
  const stop = review("stop");
  assert.deepEqual([stop.can_apply, stop.command_count, stop.controller_pauses, stop.recording_stops, stop.watering_changes], [true, 0, false, true, false]);
  // An offline controller does not block a Stop that needs no command.
  assert.equal(review("stop", {}, calibrationTest, "CONTROLLER_EXECUTOR_OFFLINE").can_apply, true);
  assert.equal(review("stop", {}, { ...calibrationTest, recording_state: "stopped" }).reason, "Already stopped");
  for (const code of ["CONTROLLER_COMMAND_CHANNEL_QUARANTINED", "CONTROLLER_API_UNREACHABLE", "SOMETHING_NEW"]) assert.ok(channelLabel(code).length < 40);
});

test("a changed plan needs a new review", () => {
  const inventory = inventoryFor([pairing(1)]);
  const base = studyDraft(calibrationTest, null, rows(1), inventory);
  const state = (target, experiment = calibrationTest) => {
    const compiled = compileControlPlan(wateringDraft(base, "start_watering", { targets: { "Zone1-Pot1": target } }), inventory);
    return reviewedState({ action: "start_watering", experiment, configHash: "hash", next: compiled.draft, plan: compiled.plan, actorId: "user-1" });
  };
  assert.equal(state(30), state(30));
  assert.notEqual(state(30), state(31));
  assert.notEqual(state(30), state(30, { ...calibrationTest, updated_at: "2026-12-02T12:00:01Z" }));
});

test("a name with Test in it is not a practice run", () => {
  const inventory = inventoryFor([pairing(1, 30)]);
  const draft = { ...studyDraft(calibrationTest, null, rows(1), inventory) };
  // The request names the experiment. Its name is left out when the request is read for practice words.
  const context = practiceContext("Edit Calibration Test and water pot 1 to 30%", ["Calibration Test", draft.name]);
  assert.deepEqual(validatePracticeDraft(context, draft, inventory), []);
  assert.deepEqual(validatePracticeDraft(practiceContext("set calibration test to 30%", ["Calibration Test"]), draft, inventory), []);
  // A researcher who asks for a practice run still gets one that changes no watering.
  assert.match(validatePracticeDraft(practiceContext("make a practice experiment on pot 1", ["Calibration Test"]), draft, inventory).join(" "), /sensing only/);
  assert.match(validatePracticeDraft(practiceContext("this is just a test of Calibration Test", ["Calibration Test"]), draft, inventory).join(" "), /sensing only/);
});

test("a pot with a 0 s controller opening stays off until Start is explicitly requested", () => {
  const inventory = inventoryFor([{ ...pairing(1, 40), ValveOpenTime: 0 }]);
  const draft = studyDraft(calibrationTest, {}, rows(1), inventory);
  assert.equal(draft.assignments[0].watering_enabled, false);
  assert.equal(draft.assignments[0].valve_open_seconds, null);
  // Left alone it asks the controller for nothing.
  assert.equal(compileControlPlan(draft, inventory).plan.commands.length, 0);
  // An explicit Start uses the default, even if the live controller had no opening.
  const started = compileControlPlan(wateringDraft(draft, "start_watering", { targets: { "Zone1-Pot1": 40 } }), inventory);
  assert.equal(started.plan.commands[0].payload.open_time_seconds, 5);
  // Review screens call it off too.
  const paused = wateringDraft(draft, "pause");
  const review = wateringReview({ action: "pause", experiment: calibrationTest, base: draft, next: paused,
    plan: compileControlPlan(paused, inventory).plan, inventory });
  assert.equal(review.pots[0].watering_before, false);
  assert.equal(review.pots[0].target_before, null);
  assert.equal(review.reason, "Watering off");
});

test("a pulse length changes only how long watering pots open, and is reviewed like any other change", () => {
  // Three pots already watering at 25% with a 5 s opening, and one pot that is off.
  const inventory = inventoryFor([pairing(1, 25), pairing(2, 25), pairing(3, 25), pairing(4)]
    .map((item) => ({ ...item, ValveOpenTime: 5000 })));
  const spec = { assignments: [1, 2, 3].map((pot) => ({ pairing_name: `Zone1-Pot${pot}`, watering_enabled: true,
    target_vwc_percent: 25, valve_open_seconds: 5, measurement_interval_minutes: 10 }))
    .concat([{ pairing_name: "Zone1-Pot4", watering_enabled: false, target_vwc_percent: null, valve_open_seconds: null, measurement_interval_minutes: 10 }]) };
  const running = { ...calibrationTest, watering_state: "controller_managed" };
  const base = studyDraft(running, spec, rows(4), inventory);

  // With nothing chosen, Start on a running experiment changes nothing.
  const same = compileControlPlan(wateringDraft(base, "start_watering"), inventory);
  assert.equal(same.plan.commands.length, 0);
  assert.equal(wateringReview({ action: "start_watering", experiment: running, base, next: same.draft, plan: same.plan, inventory }).reason, "Watering already on");

  const next = wateringDraft(base, "start_watering", { pulseSeconds: 2 });
  // The pot that is off keeps the opening it had.
  assert.deepEqual(next.assignments.map((item) => item.valve_open_seconds), [2, 2, 2, 5]);
  assert.deepEqual(next.assignments.map((item) => item.target_vwc_percent), [25, 25, 25, null]);
  assert.deepEqual(next.assignments.map((item) => item.watering_enabled), [true, true, true, false]);
  const { draft, plan, messages } = compileControlPlan(next, inventory);
  assert.deepEqual(messages, []);
  const writes = plan.commands.filter((command) => command.command_type === "bulk_update_pairings");
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].payload.pairing_names, ["Zone1-Pot1", "Zone1-Pot2", "Zone1-Pot3"]);
  assert.equal(writes[0].payload.open_time_seconds, 2);
  assert.equal(writes[0].payload.target_vwc, 25);
  const review = wateringReview({ action: "start_watering", experiment: running, base, next: draft, plan, inventory });
  assert.equal(review.can_apply, true);
  assert.deepEqual(review.pots.map((pot) => pot.valve_open_seconds), [2, 2, 2, 5]);
  assert.deepEqual(review.pots.map((pot) => pot.changes), [true, true, true, false]);
  // The approval covers the pulse: a review of 2 s does not approve 3 s.
  const token = (seconds) => {
    const compiled = compileControlPlan(wateringDraft(base, "start_watering", { pulseSeconds: seconds }), inventory);
    return reviewedState({ action: "start_watering", experiment: running, configHash: "h", next: compiled.draft, plan: compiled.plan, actorId: "u" });
  };
  assert.notEqual(token(2), token(3));
});

test("only a pulse the editors accept is used", () => {
  for (const value of [1, 1.5, 2, 120]) assert.equal(pulseSecondsOrNull(value), value);
  for (const value of [0, 0.5, 2.25, 121, -2, "2", null, undefined, Number.NaN]) assert.equal(pulseSecondsOrNull(value), null);
});
