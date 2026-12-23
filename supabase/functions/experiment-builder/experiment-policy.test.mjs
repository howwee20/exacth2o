import assert from "node:assert/strict";
import test from "node:test";
import {
  activeExperimentAssignmentConflicts,
  compileControlPlan,
  controllerCommandChannelIssue,
  inventoryFromDeviceConfig,
  needsRoutePositions,
  routePositions,
  normalizeDraft,
  occupancyRefusal,
  responseOutputText,
  safeInventoryForModel,
  validateDraft,
  validatePracticeDraft,
} from "./experiment-policy.mjs";

const config = {
  pairings: [{
    name: "Zone1-Pot15",
    groupId: 4,
    Sensor: { boardSerialId: "sensor-board", address: "0x10" },
    Valve: { relayAddress: "relay-board", address: "2" },
    Calibration: { name: "Field calibration" },
    WTCPercentLimit: 30,
    ValveOpenTime: 5000,
    MeasurementInterval: 600000,
  }],
  groups: [{ id: 4, name: "Trial pots" }],
};

test("inventory uses current config while the model inventory omits hardware keys", () => {
  const inventory = inventoryFromDeviceConfig(config);
  assert.equal(inventory[0].sensor_key, "sensor-board:0x10");
  assert.equal(inventory[0].valve_key, "relay-board:2");
  assert.deepEqual(safeInventoryForModel(inventory), [{
    pairing_name: "Zone1-Pot15",
    zone: 1,
    pot_number: 15,
    group: "Trial pots",
    calibration: "Field calibration",
    current_watering_enabled: true,
    current_target_vwc_percent: 30,
    current_valve_open_seconds: 5,
    current_measurement_interval_minutes: 10,
  }]);
});

test("active experiment assignments block accidental pot overlap", () => {
  const experiments = [{
    id: "00000000-0000-4000-8000-000000000001",
    name: "Current edit",
    status: "active",
    pairing_names: ["Zone1-Pot15"],
  }, {
    id: "00000000-0000-4000-8000-000000000002",
    name: "Other trial",
    status: "active",
    pairing_names: ["Zone1-Pot15", "Zone1-Pot16"],
  }, {
    id: "00000000-0000-4000-8000-000000000003",
    name: "Completed trial",
    status: "completed",
    pairing_names: ["Zone1-Pot17"],
  }];

  assert.deepEqual(
    activeExperimentAssignmentConflicts(
      experiments,
      ["Zone1-Pot15", "Zone1-Pot17"],
      "00000000-0000-4000-8000-000000000001",
    ),
    [{
      pairing_name: "Zone1-Pot15",
      experiment_id: "00000000-0000-4000-8000-000000000002",
      experiment_name: "Other trial",
    }],
  );
});

test("submit refuses a pot another study took while this tab was open, and names that study", () => {
  const inventory = [
    { name: "Zone2-Pot49", pot_number: 49, sensor_key: "D30GQN2D:x", valve_key: "0x20:1" },
    { name: "Huiqiao-Zone3-Pot66", pot_number: 66, sensor_key: "D30GQN2E:P", valve_key: "0x20:18" },
    { name: "Zone3-Pot66", pot_number: 66, sensor_key: "D30GQN2D:R", valve_key: "0x20:18" },
  ];
  const taken = [{
    id: "00000000-0000-4000-8000-000000000049",
    name: "QA Dec 2 Rhee lifecycle",
    status: "published_sensing",
    pairing_names: ["Zone2-Pot49"],
    assignments: [{ pairing_name: "Zone2-Pot49", pot_number: 49, sensor_key_snapshot: "D30GQN2D:x", valve_key_snapshot: "0x20:1" }],
  }, {
    id: "00000000-0000-4000-8000-000000000066",
    name: "Huiqiao Pan experiment",
    status: "active",
    pairing_names: ["Huiqiao-Zone3-Pot66"],
    assignments: [{ pairing_name: "Huiqiao-Zone3-Pot66", pot_number: 66, sensor_key_snapshot: "D30GQN2E:P", valve_key_snapshot: "0x20:18" }],
  }];
  // The stale tab still shows pot 49 as free and submits it.
  const stale = activeExperimentAssignmentConflicts(taken, ["Zone2-Pot49"], "", inventory);
  assert.equal(stale.length, 1);
  assert.equal(occupancyRefusal(stale[0], inventory), "Pot 49 is in use by QA Dec 2 Rhee lifecycle.");
  // An older pairing name on Pan's valve is Pan's pot.
  const alias = activeExperimentAssignmentConflicts(taken, ["Zone3-Pot66"], "", inventory);
  assert.deepEqual(alias.map((item) => item.experiment_name), ["Huiqiao Pan experiment"]);
  // Pan editing itself keeps its own pots; once the QA study completes, pot 49 is free again.
  assert.deepEqual(activeExperimentAssignmentConflicts(taken, ["Huiqiao-Zone3-Pot66"], taken[1].id, inventory), []);
  assert.deepEqual(activeExperimentAssignmentConflicts([{ ...taken[0], status: "completed" }], ["Zone2-Pot49"], "", inventory), []);
});

test("controlled experiments require an authorized, non-quarantined command channel", () => {
  const nowMs = Date.parse("2026-07-29T00:30:00.000Z");
  const readyExecutor = {
    observed_at: "2026-07-29T00:29:30.000Z",
    dry_run: false,
    sync_ready: true,
    local_api_reachable: true,
  };

  assert.deepEqual(
    controllerCommandChannelIssue(
      [{ enabled: true, revoked_at: null }],
      { active: true, reason: "command outcome is unknown" },
      readyExecutor,
      { nowMs },
    ),
    {
      code: "CONTROLLER_COMMAND_CHANNEL_QUARANTINED",
      message:
        "Controller changes are temporarily unavailable because the device command channel requires reconciliation.",
    },
  );

  assert.deepEqual(
    controllerCommandChannelIssue(
      [{ enabled: false, revoked_at: null }],
      { active: false },
      readyExecutor,
      { nowMs },
    ),
    {
      code: "CONTROLLER_COMMAND_CHANNEL_UNAVAILABLE",
      message:
        "Controller changes are temporarily unavailable because the device executor is not authorized.",
    },
  );

  assert.deepEqual(
    controllerCommandChannelIssue(
      [{ enabled: true, revoked_at: null }],
      { active: false },
      { ...readyExecutor, observed_at: "2026-07-29T00:20:00.000Z" },
      { nowMs },
    ),
    {
      code: "CONTROLLER_EXECUTOR_OFFLINE",
      message:
        "Controller changes are temporarily unavailable because the device executor is offline or stale.",
    },
  );

  assert.deepEqual(
    controllerCommandChannelIssue(
      [{ enabled: true, revoked_at: null }],
      { active: false },
      { ...readyExecutor, dry_run: true },
      { nowMs },
    ),
    {
      code: "CONTROLLER_EXECUTOR_DRY_RUN",
      message:
        "Controller changes are temporarily unavailable because the device executor is in verification-only mode.",
    },
  );

  assert.deepEqual(
    controllerCommandChannelIssue(
      [{ enabled: true, revoked_at: null }],
      { active: false },
      { ...readyExecutor, sync_ready: false },
      { nowMs },
    ),
    {
      code: "CONTROLLER_EXECUTOR_NOT_READY",
      message:
        "Controller changes are temporarily unavailable because controller readback is not configured.",
    },
  );

  assert.deepEqual(
    controllerCommandChannelIssue(
      [{ enabled: true, revoked_at: null }],
      { active: false },
      { ...readyExecutor, local_api_reachable: false },
      { nowMs },
    ),
    {
      code: "CONTROLLER_API_UNREACHABLE",
      message:
        "Controller changes are temporarily unavailable because the Pi controller API is not reachable.",
    },
  );

  assert.equal(
    controllerCommandChannelIssue(
      [{ enabled: true, revoked_at: null }],
      { active: false },
      readyExecutor,
      { nowMs },
    ),
    null,
  );
});

test("draft validation blocks invented pairings and incomplete watering settings", () => {
  const inventory = inventoryFromDeviceConfig(config);
  const result = validateDraft({
    name: "Trial",
    description: "",
    mode: "observation",
    start_date: null,
    assignments: [{
      pairing_name: "Zone9-Pot999",
      crop: null,
      treatment: null,
      block: null,
      substrate: null,
      watering_enabled: true,
      target_vwc_percent: 90,
      valve_open_seconds: null,
      measurement_interval_minutes: 10,
      notes: null,
    }],
    visibility_roles: ["researcher", "admin"],
    controller_changes_requested: true,
    questions: [],
  }, inventory);

  assert.deepEqual(result.draft.visibility_roles, ["admin", "researcher"]);
  assert.ok(result.messages.includes("Zone9-Pot999 is not in the current inventory."));
  assert.ok(result.messages.some((message) => message.includes("not in the current inventory")));
});

test("normalization preserves declared metadata and forces safe roles", () => {
  const draft = normalizeDraft({
    name: "  Maize run  ",
    mode: "calibration",
    assignments: [],
    visibility_roles: ["viewer"],
    questions: ["  Which substrate?  "],
  });
  assert.equal(draft.name, "Maize run");
  assert.equal(draft.mode, "calibration");
  assert.deepEqual(draft.visibility_roles, ["admin", "researcher"]);
  assert.deepEqual(draft.questions, ["Which substrate?"]);
});

test("control plan scopes changes to the reviewed study and never stops the controller", () => {
  const inventory = inventoryFromDeviceConfig(config);
  const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"];
  const result = compileControlPlan({
    name: "Controlled trial",
    description: "",
    mode: "controlled",
    start_date: null,
    assignments: [{
      pairing_name: "Zone1-Pot15",
      crop: null,
      treatment: "Control",
      block: null,
      substrate: null,
      watering_enabled: true,
      target_vwc_percent: 35,
      valve_open_seconds: 8,
      measurement_interval_minutes: 10,
      notes: null,
    }],
    visibility_roles: ["admin", "researcher"],
    controller_changes_requested: true,
    questions: [],
  }, inventory, () => ids.shift());

  assert.deepEqual(result.messages, []);
  assert.equal(result.plan.change_count, 1);
  assert.deepEqual(result.plan.commands.map((command) => command.command_type), [
    "bulk_update_pairings",
  ]);
  assert.equal(result.plan.requires_controller_stop, false);
  const selected = inventory.find(p => p.name === "Zone1-Pot15");
  assert.deepEqual(result.plan.commands[0].payload, {
    live_study: true,
    study_bindings: [{ name: selected.name, sensor_key:selected.sensor_key, valve_key:selected.valve_key, calibration_name:selected.calibration_name }],
    pairing_names: ["Zone1-Pot15"],
    measurement_interval_seconds: 600,
    target_vwc: 35,
    open_time_seconds: 8,
  });
});

test("observation plan disables watering while preserving sensing", () => {
  const inventory = inventoryFromDeviceConfig(config);
  const result = compileControlPlan({
    name: "Dry-down",
    description: "",
    mode: "observation",
    start_date: null,
    assignments: [{
      pairing_name: "Zone1-Pot15",
      crop: null,
      treatment: null,
      block: null,
      substrate: null,
      watering_enabled: false,
      target_vwc_percent: null,
      valve_open_seconds: null,
      measurement_interval_minutes: 10,
      notes: null,
    }],
    visibility_roles: ["admin", "researcher"],
    controller_changes_requested: true,
    questions: [],
  }, inventory, () => crypto.randomUUID());

  assert.equal(result.plan.change_count, 1);
  assert.equal(result.plan.requires_controller_stop, false);
  const selected = inventory.find(p => p.name === "Zone1-Pot15");
  assert.deepEqual(result.plan.commands[0].payload, {
    live_study: true,
    study_bindings: [{ name: selected.name, sensor_key:selected.sensor_key, valve_key:selected.valve_key, calibration_name:selected.calibration_name }],
    pairing_names: ["Zone1-Pot15"],
    measurement_interval_seconds: 600,
    disable_watering: true,
  });
});

test("practice experiments cannot change live watering or cadence", () => {
  const controlledInventory = inventoryFromDeviceConfig(config);
  const practiceDraft = {
    name: "Assistant Practice",
    description: "",
    mode: "observation",
    start_date: null,
    assignments: [{
      pairing_name: "Zone1-Pot15",
      crop: null,
      treatment: null,
      block: null,
      substrate: null,
      watering_enabled: false,
      target_vwc_percent: null,
      valve_open_seconds: null,
      measurement_interval_minutes: 10,
      notes: null,
    }],
    visibility_roles: ["admin", "researcher"],
    controller_changes_requested: true,
    questions: [],
  };
  assert.match(
    validatePracticeDraft("practice", practiceDraft, controlledInventory).join(" "),
    /must already be sensing only/i,
  );

  const sensingInventory = inventoryFromDeviceConfig({
    ...config,
    pairings: [{
      ...config.pairings[0],
      WTCPercentLimit: -1001,
    }],
  });
  assert.deepEqual(
    validatePracticeDraft("practice", practiceDraft, sensingInventory),
    [],
  );
  assert.match(
    validatePracticeDraft(
      "practice",
      {
        ...practiceDraft,
        assignments: [{
          ...practiceDraft.assignments[0],
          measurement_interval_minutes: 5,
        }],
      },
      sensingInventory,
    ).join(" "),
    /keep its current measurement interval/i,
  );
});

test("future starts cannot be mistaken for scheduled controller execution", () => {
  const inventory = inventoryFromDeviceConfig(config);
  const result = compileControlPlan({
    name: "Future trial",
    description: "",
    mode: "controlled",
    start_date: "2099-01-01T12:00:00.000Z",
    assignments: [{
      pairing_name: "Zone1-Pot15",
      crop: null,
      treatment: null,
      block: null,
      substrate: null,
      watering_enabled: true,
      target_vwc_percent: 35,
      valve_open_seconds: 8,
      measurement_interval_minutes: 10,
      notes: null,
    }],
    visibility_roles: ["admin", "researcher"],
    controller_changes_requested: true,
    questions: [],
  }, inventory);

  assert.equal(result.plan, null);
  assert.ok(result.messages.some((message) => message.includes("Future execution")));
});

test("response parser handles Responses API content", () => {
  assert.equal(responseOutputText({
    output: [{ content: [{ type: "output_text", text: "{\"name\":\"Trial\"}" }] }],
  }), "{\"name\":\"Trial\"}");
});

test("preserves the selected soil curve on calibration experiments only", () => {
  const calibration = {mode: "calibration", bench_calibration_name: "  Peat mix  "};
  assert.equal(normalizeDraft(calibration).bench_calibration_name, "Peat mix");
  assert.equal(normalizeDraft({...calibration, mode: "controlled"}).bench_calibration_name, undefined);
});

test("an off pot (target 40, 0 s opening) is off everywhere and stays off when its plan is saved", () => {
  const offConfig = { ...config, pairings: [{ ...config.pairings[0], WTCPercentLimit: 40, ValveOpenTime: 0 }] };
  const inventory = inventoryFromDeviceConfig(offConfig);
  assert.equal(safeInventoryForModel(inventory)[0].current_watering_enabled, false);
  const draft = {
    name: "Off pot",
    mode: "controlled",
    assignments: [{
      pairing_name: "Zone1-Pot15",
      watering_enabled: false,
      target_vwc_percent: 40,
      valve_open_seconds: null,
      measurement_interval_minutes: 10,
    }],
  };
  // Nothing changes, so the controller is asked for nothing; no 1 s opening appears.
  const same = compileControlPlan(draft, inventory, () => "id");
  assert.deepEqual(same.messages, []);
  assert.deepEqual(same.plan.commands, []);
  // A cadence change keeps it off: disable_watering, never an opening.
  const faster = compileControlPlan({ ...draft, assignments: [{ ...draft.assignments[0], measurement_interval_minutes: 5 }] }, inventory, () => "id");
  const update = faster.plan.commands.find((command) => command.command_type === "bulk_update_pairings");
  assert.deepEqual(update.payload, { pairing_names: ["Zone1-Pot15"], live_study:true,
    study_bindings:[{name:inventory[0].name, sensor_key:inventory[0].sensor_key, valve_key:inventory[0].valve_key, calibration_name:inventory[0].calibration_name}],
    measurement_interval_seconds: 300, disable_watering: true });
  assert.equal(JSON.stringify(faster.plan).includes("open_time_seconds"), false);
  assert.equal(faster.plan.changes[0].previous[0].watering_enabled, false);
  // A practice run treats it as sensing only.
  assert.deepEqual(validatePracticeDraft("practice run", draft, inventory), []);
  // A 0 interval is off too.
  const noInterval = inventoryFromDeviceConfig({ ...config, pairings: [{ ...config.pairings[0], MeasurementInterval: 0 }] });
  assert.equal(safeInventoryForModel(noInterval)[0].current_watering_enabled, false);
});

test("a controller with its own pairing names takes each pot from its confirmed valve route", () => {
  const pairing = (name, relayAddress, address, sensor) => ({
    name, groupId: null, WTCPercentLimit: 0, ValveOpenTime: 0, MeasurementInterval: 600000,
    Sensor: { boardSerialId: "D30GQN2P", address: sensor }, Valve: { relayAddress, address: String(address) },
    Calibration: { name: "Walker mix" },
  });
  const walker = { pairings: [
    pairing("27-C", "0x20", 3, "c"), pairing("28-D", "0x20", 4, "d"), pairing("29-E", "0x24", 29, "e"),
    pairing("30-F", "0x20", 9, "f"), pairing("Zone1-Pot05", "0x20", 3, "g"),
  ], groups: [] };
  const routes = [
    { pot_number: 51, status: "confirmed", relay_address: 32, channel: 3 },
    { pot_number: 52, status: "confirmed", relay_address: 32, channel: 4 },
    { pot_number: 29, status: "needs_confirmation", relay_address: 36, channel: 29 },
    // Two routes claiming one valve identify no pot.
    { pot_number: 60, status: "confirmed", relay_address: 32, channel: 9 },
    { pot_number: 61, status: "confirmed", relay_address: 32, channel: 9 },
  ];
  assert.equal(needsRoutePositions(walker), true);
  assert.equal(needsRoutePositions({ pairings: [walker.pairings[4]] }), false);
  const positions = routePositions(walker, routes);
  assert.deepEqual([...positions], [["27-C", { zone: 3, pot_number: 51 }], ["28-D", { zone: 3, pot_number: 52 }]]);
  // Without routes the controller's own names identify no pot, as before.
  assert.deepEqual(inventoryFromDeviceConfig(walker).map((pot) => pot.name), ["Zone1-Pot05"]);
  const inventory = inventoryFromDeviceConfig(walker, positions);
  assert.deepEqual(inventory.map(({ name, zone, pot_number, valve_key }) => [name, zone, pot_number, valve_key]), [
    ["27-C", 3, 51, "0x20:3"], ["28-D", 3, 52, "0x20:4"], ["Zone1-Pot05", 1, 5, "0x20:3"],
  ]);
});
