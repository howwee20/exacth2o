// The watering handler against stand-ins for the database and the command queue. No request leaves this file:
// "enqueue" is a recorder, and the system is one that does not exist (not Rhee, Walker or the testbed).
import assert from "node:assert/strict";
const assertEquals: (actual: unknown, expected: unknown) => void = (actual, expected) => assert.deepEqual(actual, expected);
import { inventoryFromDeviceConfig } from "./experiment-policy.mjs";
import { handleWateringAction, type PlanCommand, type WateringContext } from "./watering-action.ts";

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const project = "9c1f7c52-3d0b-4f6e-9a56-0d6f2f1a7b11";
const device = "made-up-controller";
const studyId = "5b0a9f0e-6f1d-4c8e-8a53-2f4a6f1c9d22";
const userId = "0f7d2c1a-9b3e-4d5f-8c6a-1e2b3c4d5e6f";
const letters = "ABCDEFGHIJKL";

function world({ limit = -999999, study = {}, fresh = true, runs = true }: { limit?: number; study?: Row; fresh?: boolean; runs?: boolean } = {}) {
  const pairings = Array.from({ length: 12 }, (_, index) => ({
    name: `Zone1-Pot${index + 1}`,
    Sensor: { boardSerialId: "D30GQN2D", address: letters[index] },
    Valve: { relayAddress: "0x20", address: String(index + 1) },
    WTCPercentLimit: limit,
    ValveOpenTime: 1000,
    MeasurementInterval: 600000,
  }));
  const tables: Record<string, Row[] | undefined> = {
    experiments: [{
      id: studyId, project_id: project, slug: "calibration-test", name: "Calibration Test", description: "", mode: "calibration",
      status: "active", watering_state: limit > -1000 ? "controller_managed" : "off", current_revision_id: "rev-1", created_by: userId,
      updated_at: "2026-12-02T12:00:00Z", visible_to_roles: ["admin", "researcher"], recording_state: "recording",
      watering_paused_at: null, watering_paused_policy: null, ...study,
    }],
    experiment_revisions: [{ id: "rev-1", spec: { name: "Calibration Test", kept_note: "from an earlier plan" } }],
    experiment_assignments: pairings.map((pairing, index) => ({
      revision_id: "rev-1", pairing_name: pairing.name, zone: 1, pot_number: index + 1, crop: null, treatment: null, block: null, substrate: null,
      target_vwc_percent: null, measurement_interval_minutes: 10, notes: null, sensor_key_snapshot: `D30GQN2D:${letters[index]}`,
    })),
    // Pots 1-7 have a saved measured match. Pots 8-12 were in the run and have none.
    rhee_discovery_runs: runs ? [{
      project_id: project, device_id: device,
      setup: { pots: pairings.map((_, index) => ({ pot: index + 1 })) },
      field_continuation: { pots: [4, 5, 6, 7, 8, 9, 10, 11, 12], field: [1, 2, 3].map((pot) => ({ pot, key: `D30GQN2D:${letters[pot - 1]}` })) },
      matches: [4, 5, 6, 7].map((pot) => ({ pot, name: `Zone1-Pot${pot}`, sensorKey: `D30GQN2D:${letters[pot - 1]}` })),
    }] : undefined,
    device_control_tokens: [{ project_id: project, device_id: device, id: "token", enabled: true, revoked_at: null }],
    device_control_quarantines: [],
    device_control_executor_status: [{
      project_id: project, device_id: device, dry_run: false, sync_ready: true, local_api_reachable: true, executor_version: "exacth2o-control-executor/0.7.0", controller_state:"RUNNING",
      observed_at: new Date(Date.now() - (fresh ? 5_000 : 3_600_000)).toISOString(),
    }],
  };
  const rpcs: { name: string; args: Row }[] = [];
  const queued: { command: PlanCommand; link: Row }[] = [];
  const admin = {
    from(table: string) {
      let rows = tables[table] ?? [];
      const missing = tables[table] === undefined ? { message: `no ${table}` } : null;
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => { rows = rows.filter((row) => row[column] === value); return query; },
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: missing }),
        then: (resolve: (value: { data: Row[]; error: Row | null }) => unknown) => resolve({ data: rows, error: missing }),
      };
      return query;
    },
    rpc(name: string, args: Row) {
      rpcs.push({ name, args });
      if (name === "request_experiment_watering_change") {
        const commands = args.compiled_plan.commands.length;
        return Promise.resolve({ data: [{ experiment_id: studyId, experiment_slug: "calibration-test", plan_id: commands ? "plan-1" : null,
          batch_id: commands ? "batch-1" : null, command_count: commands, watering_changed: commands > 0,
          recording_state: args.requested_action === "stop" ? "stopped" : "recording" }], error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
  const config = { device_id: device, updated_at: "2026-12-02T12:00:00Z", config_hash: "config-hash" };
  const context = (body: Row, role: "admin" | "researcher" = "researcher", failAt = -1): WateringContext => ({
    admin, body, projectId: project, role, userId, configState: config,
    inventory: inventoryFromDeviceConfig({ pairings, groups: [] }),
    enqueue: (command, link) => {
      queued.push({ command, link });
      return Promise.resolve(queued.length - 1 === failAt ? { id: null, error: "Controller command intake is paused" } : { id: `command-${queued.length}`, error: null });
    },
    ledger: {
      ensureApprovedOperation: () => Promise.resolve({ id: "operation-1" }),
      linkOperationResource: () => Promise.resolve(null),
      markOperationCompleted: () => Promise.resolve(null),
      markOperationFailed: () => Promise.resolve(null),
    },
  });
  return { context, rpcs, queued };
}
const targets = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`Zone1-Pot${index + 1}`, 30]));
const ask = (action: string, extra: Row = {}) => ({ action: "watering_preflight", watering_action: action, experiment_id: studyId, ...extra });

Deno.test("the review for Start automatic watering lists every pot, its target and how its sensor was assigned", async () => {
  const { context, rpcs, queued } = world();
  const review = await handleWateringAction(context(ask("start_watering", { targets })));
  assertEquals(review.status, 200);
  const body = review.body as Row;
  assertEquals([body.experiment_name, body.can_apply, body.reason, body.command_count, body.controller_pauses], ["Calibration Test", true, "", 1, false]);
  assertEquals(body.pots.length, 12);
  assertEquals(body.pots.map((pot: Row) => pot.sensor), [...Array(7).fill("matched"), ...Array(5).fill("by_order")]);
  assertEquals(body.pots.map((pot: Row) => pot.target_after), Array(12).fill(30));
  assertEquals(body.pots.every((pot: Row) => pot.watering_before === false && pot.watering_after === true && pot.valve_open_seconds === 1), true);
  // Reviewing changes nothing and queues nothing.
  assertEquals([rpcs.length, queued.length], [0, 0]);
});

Deno.test("with no saved AutoPair run, sensor assignment is reported as not recorded", async () => {
  const { context } = world({ runs: false });
  const body = (await handleWateringAction(context(ask("start_watering", { targets })))).body as Row;
  assertEquals(body.sensor_provenance_recorded, false);
  assertEquals(body.pots.map((pot: Row) => pot.sensor), Array(12).fill("not_recorded"));
});

Deno.test("applying queues only the reviewed plan, in order, through the command path", async () => {
  const { context, rpcs, queued } = world();
  const review = (await handleWateringAction(context(ask("start_watering", { targets })))).body as Row;
  const applied = await handleWateringAction(context({ ...ask("start_watering", { targets }), action: "watering_apply", confirm: true, review_token: review.review_token }));
  assertEquals(applied.status, 200);
  assertEquals([(applied.body as Row).status, (applied.body as Row).command_count], ["applying", 1]);
  assertEquals(rpcs.map((call) => call.name), ["request_experiment_watering_change"]);
  const request = rpcs[0].args;
  assertEquals([request.requested_action, request.requested_experiment_id, request.requested_actor_id, request.expected_revision_id, request.expected_config_hash],
    ["start_watering", studyId, userId, "rev-1", "config-hash"]);
  // The saved plan is this experiment with watering on, and keeps what an earlier plan recorded.
  assertEquals([request.reviewed_spec.name, request.reviewed_spec.mode, request.reviewed_spec.kept_note], ["Calibration Test", "calibration", "from an earlier plan"]);
  assertEquals(request.reviewed_spec.assignments.every((item: Row) => item.watering_enabled && item.target_vwc_percent === 30), true);
  // One reviewed settings change keeps other studies running.
  assertEquals(queued.map((item) => item.command.command_type), ["bulk_update_pairings"]);
  assertEquals(queued.map((item) => item.link.dependsOnCommandId), [null]);
  assertEquals(queued.every((item) => item.link.batchId === "batch-1" && item.link.experimentId === studyId), true);
  assertEquals(queued.map((item) => item.command.client_request_id), request.compiled_plan.commands.map((command: Row) => command.client_request_id));
  assertEquals(queued[0].command.payload.target_vwc, 30);
});

Deno.test("nothing is applied without the reviewed token, a confirmation, or the same plan", async () => {
  const { context, rpcs, queued } = world();
  const review = (await handleWateringAction(context(ask("start_watering", { targets })))).body as Row;
  const apply = (extra: Row) => handleWateringAction(context({ ...ask("start_watering", { targets }), action: "watering_apply", confirm: true, review_token: review.review_token, ...extra }));
  assertEquals((await apply({ review_token: "not-the-token" })).status, 409);
  assertEquals((await apply({ confirm: false })).status, 409);
  // Different targets than the ones reviewed.
  assertEquals((await apply({ targets: { ...targets, "Zone1-Pot1": 80 } })).status, 409);
  // A different action with the same token.
  assertEquals((await apply({ watering_action: "stop" })).status, 409);
  assertEquals((await handleWateringAction(context(ask("manual_water")))).status, 400);
  assertEquals([rpcs.length, queued.length], [0, 0]);
});

Deno.test("a change that changes nothing is refused and records nothing", async () => {
  const { context, rpcs, queued } = world();
  const review = (await handleWateringAction(context(ask("stop_watering")))).body as Row;
  assertEquals([review.can_apply, review.reason, review.command_count], [false, "Watering already off", 0]);
  const applied = await handleWateringAction(context({ ...ask("stop_watering"), action: "watering_apply", confirm: true, review_token: review.review_token }));
  assertEquals([applied.status, (applied.body as Row).error], [409, "Watering already off"]);
  assertEquals((await handleWateringAction(context(ask("pause")))).body.reason, "Watering off");
  assertEquals((await handleWateringAction(context(ask("resume")))).body.reason, "Not paused");
  assertEquals([rpcs.length, queued.length], [0, 0]);
});

Deno.test("Stop on a study that is not watering ends recording and sends no command", async () => {
  const { context, rpcs, queued } = world();
  const review = (await handleWateringAction(context(ask("stop")))).body as Row;
  assertEquals([review.can_apply, review.command_count, review.controller_pauses, review.recording_stops], [true, 0, false, true]);
  const applied = await handleWateringAction(context({ ...ask("stop"), action: "watering_apply", confirm: true, review_token: review.review_token }));
  assertEquals([applied.status, (applied.body as Row).status, (applied.body as Row).recording_state, (applied.body as Row).command_count], [200, "applied", "stopped", 0]);
  assertEquals(rpcs.map((call) => call.name), ["request_experiment_watering_change"]);
  assertEquals(rpcs[0].args.compiled_plan.commands, []);
  assertEquals(queued.length, 0);
});

Deno.test("Pause and Stop can only disable watering, and Resume restores what Pause kept", async () => {
  const on = world({ limit: 30 });
  for (const action of ["pause", "stop", "stop_watering"]) {
    const review = (await handleWateringAction(on.context(ask(action)))).body as Row;
    assertEquals([review.can_apply, review.command_count, review.watering_after], [true, 1, "off"]);
    assertEquals(review.pots.every((pot: Row) => pot.watering_before && !pot.watering_after && pot.target_before === 30 && pot.target_after === null), true);
    await handleWateringAction(on.context({ ...ask(action), action: "watering_apply", confirm: true, review_token: review.review_token }));
  }
  const updates = on.queued.filter((item) => item.command.command_type === "bulk_update_pairings");
  assertEquals(updates.length, 3);
  assert(updates.every((item) => item.command.payload.disable_watering === true && !("target_vwc" in item.command.payload)));

  const kept = [{ pairing_name: "Zone1-Pot2", target_vwc_percent: 35, valve_open_seconds: 4 }];
  const paused = world({ study: { watering_paused_at: "2026-12-02T12:30:00Z", watering_paused_policy: kept } });
  const review = (await handleWateringAction(paused.context(ask("resume")))).body as Row;
  assertEquals([review.can_apply, review.command_count], [true, 1]);
  assertEquals(review.pots.filter((pot: Row) => pot.watering_after).map((pot: Row) => [pot.pairing_name, pot.target_after, pot.valve_open_seconds]), [["Zone1-Pot2", 35, 4]]);
  await handleWateringAction(paused.context({ ...ask("resume"), action: "watering_apply", confirm: true, review_token: review.review_token }));
  assertEquals(paused.queued[0].command.payload, { live_study:true, study_bindings:[{name:"Zone1-Pot2",sensor_key:"D30GQN2D:B",valve_key:"0x20:2",calibration_name:null}], pairing_names: ["Zone1-Pot2"], measurement_interval_seconds: 600, target_vwc: 35, open_time_seconds: 4 });
});

Deno.test("an offline controller refuses a watering change and still allows a Stop that needs no command", async () => {
  const { context, rpcs, queued } = world({ fresh: false });
  const review = (await handleWateringAction(context(ask("start_watering", { targets })))).body as Row;
  assertEquals([review.can_apply, review.reason], [false, "Controller offline"]);
  const applied = await handleWateringAction(context({ ...ask("start_watering", { targets }), action: "watering_apply", confirm: true, review_token: review.review_token }));
  assertEquals(applied.status, 409);
  assertEquals([rpcs.length, queued.length], [0, 0]);
  assertEquals(((await handleWateringAction(context(ask("stop")))).body as Row).can_apply, true);
});

Deno.test("only someone who can see the experiment may review or change its watering", async () => {
  const { context, rpcs, queued } = world({ study: { visible_to_roles: ["admin"] } });
  assertEquals((await handleWateringAction(context(ask("start_watering", { targets }), "researcher"))).status, 404);
  assertEquals((await handleWateringAction(context(ask("start_watering", { targets }), "admin"))).status, 200);
  assertEquals((await handleWateringAction(context({ ...ask("start_watering"), experiment_id: "not-an-id" }))).status, 400);
  assertEquals([rpcs.length, queued.length], [0, 0]);
});

Deno.test("a completed experiment cannot change watering", async () => {
  const { context, rpcs } = world({ study: { status: "completed" } });
  for (const action of ["start_watering", "stop_watering", "pause", "resume", "stop"]) {
    assertEquals(((await handleWateringAction(context(ask(action, { targets })))).body as Row).reason, "Completed · read only");
  }
  assertEquals(rpcs.length, 0);
});

Deno.test("a step that cannot be queued stops the plan and marks it failed", async () => {
  const { context, rpcs, queued } = world();
  const review = (await handleWateringAction(context(ask("start_watering", { targets })))).body as Row;
  const applied = await handleWateringAction(context({ ...ask("start_watering", { targets }), action: "watering_apply", confirm: true, review_token: review.review_token }, "researcher", 0));
  assertEquals(applied.status, 409);
  assertEquals(queued.length, 1);
  assertEquals(rpcs.map((call) => call.name), ["request_experiment_watering_change", "mark_experiment_activation_enqueue_failed"]);
  assertEquals(rpcs[1].args.requested_plan_id, "plan-1");
});
