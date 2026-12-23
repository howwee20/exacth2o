import assert from "node:assert/strict";
import test from "node:test";
import {
  createApiClient,
  createSupabaseRpcClient,
  executeCommand,
  fetchJsonWithTimeout,
  getConfig,
  IndeterminateMutationError,
  reportControllerReadiness,
  assertRuntimeConfig,
  retryDelayMs,
  stripTrailingSlash,
  tick,
} from "../src/control-executor.mjs";

const commandId = "11111111-1111-4111-8111-111111111111";

function apiFixture(overrides = {}) {
  const calls = [];
  const state = overrides.state || "STOPPED";
  const data = {
    pairings: [{ name: "Pot 41", sensorId: 41, valveId: 141 }],
    sensors: [{ id: 41, name: "Sensor 41", boardSerialId: "A", address: 1 }],
    valves: [{ id: 141, name: "Valve 41", relayAddress: 3, address: 7 }],
    groups: [{ id: 1, name: "Bench" }],
    calibrations: [{ id: 9, name: "Cal A" }],
    ...overrides.data,
  };

  return {
    calls,
    api: {
      async get(path) {
        calls.push(["GET", path]);
        if (path === "/system") return { state };
        if (path === "/pairings") return data.pairings;
        if (path === "/sensors") return data.sensors;
        if (path === "/valves") return data.valves;
        if (path === "/groups") return data.groups;
        if (path === "/calibrations") return data.calibrations;
        throw new Error(`Unexpected GET ${path}`);
      },
      async post(path, body) {
        calls.push(["POST", path, body]);
        return { ok: true, path, body };
      },
      async put(path, body) {
        calls.push(["PUT", path, body]);
        return { ok: true, path, body };
      },
      async delete(path) {
        calls.push(["DELETE", path]);
        return { ok: true, path };
      },
    },
  };
}

test("stripTrailingSlash removes only trailing slashes", () => {
  assert.equal(stripTrailingSlash("https://example.test///"), "https://example.test");
});

test("poll retry backoff is bounded", () => {
  assert.equal(retryDelayMs(1, 5000, 60_000), 5000);
  assert.equal(retryDelayMs(2, 5000, 60_000), 10_000);
  assert.equal(retryDelayMs(20, 5000, 60_000), 60_000);
});

test("live startup requires state-sync identity and credentials", () => {
  const baseEnv = {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_ANON_KEY: "anon-key",
    EXACTH2O_DEVICE_TOKEN: "device-token",
  };
  const dryRunConfig = getConfig(baseEnv);
  assert.equal(dryRunConfig.dryRun, true);
  assert.equal(dryRunConfig.manualWaterEnabled, false);
  assert.equal(dryRunConfig.pollRetryMaxMs, 60_000);
  assert.equal(getConfig({ ...baseEnv, EXACTH2O_MANUAL_WATER_ENABLED: "flase" }).manualWaterEnabled, false);
  assert.equal(getConfig({ ...baseEnv, EXACTH2O_MANUAL_WATER_ENABLED: "off" }).manualWaterEnabled, false);
  assert.equal(getConfig({ ...baseEnv, EXACTH2O_MANUAL_WATER_ENABLED: "1" }).manualWaterEnabled, true);
  assert.doesNotThrow(() => assertRuntimeConfig(dryRunConfig));

  const liveConfig = getConfig({ ...baseEnv, EXACTH2O_CONTROL_EXECUTOR_DRY_RUN: "0" });
  assert.throws(
    () => assertRuntimeConfig(liveConfig),
    /EXACTH2O_PROJECT_ID, EXACTH2O_DEVICE_ID, EXACTH2O_CONTROLLER_COMMAND_SECRET, SYNC_OWNER_HEALTH_SECRET/,
  );
  assert.doesNotThrow(() => assertRuntimeConfig(getConfig({
    ...baseEnv,
    EXACTH2O_CONTROL_EXECUTOR_DRY_RUN: "0",
    EXACTH2O_PROJECT_ID: "project-id",
    EXACTH2O_DEVICE_ID: "device-id",
    EXACTH2O_CONTROLLER_COMMAND_SECRET: "controller-secret",
    SYNC_OWNER_HEALTH_SECRET: "sync-secret",
  })));
});

test("readiness heartbeat reports local controller reachability without mutating it", async () => {
  const fixture = apiFixture({ state: "RUNNING" });
  const statuses = [];
  const result = await reportControllerReadiness({
    api: fixture.api,
    rpc: {
      async reportStatus(status) {
        statuses.push(status);
      },
    },
  });

  assert.deepEqual(result, {
    localApiReachable: true,
    controllerState: "RUNNING",
    lastError: null,
  });
  assert.deepEqual(statuses, [result]);
  assert.deepEqual(fixture.calls, [["GET", "/system"]]);
});

test("readiness heartbeat reports an unreachable local controller", async () => {
  const statuses = [];
  const result = await reportControllerReadiness({
    api: {
      async get() {
        throw new Error("connection refused");
      },
    },
    rpc: {
      async reportStatus(status) {
        statuses.push(status);
      },
    },
  });

  assert.equal(result.localApiReachable, false);
  assert.equal(result.controllerState, null);
  assert.match(result.lastError, /connection refused/);
  assert.deepEqual(statuses, [result]);
});

test("update_pairing maps portal payload to local controller fields", async () => {
  const fixture = apiFixture();
  const result = await executeCommand(
    {
      command_type: "update_pairing",
      payload: {
        pairing_name: "Pot 41",
        target_vwc: 35,
        open_time_seconds: 12,
        measurement_interval_seconds: 300,
      },
    },
    { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
  );

  assert.deepEqual(result.body, {
    WTCPercentLimit: 35,
    ValveOpenTime: 12000,
    MeasurementInterval: 300000,
  });
  assert.deepEqual(fixture.calls.at(-1), [
    "PUT",
    "/pairings/41/141",
    { WTCPercentLimit: 35, ValveOpenTime: 12000, MeasurementInterval: 300000 },
  ]);
});

test("update_pairing can rename and move a pairing using current inventory", async () => {
  const fixture = apiFixture();
  const result = await executeCommand(
    {
      command_type: "update_pairing",
      payload: {
        pairing_name: "Pot 41",
        new_name: "Zone1-Pot41",
        group_name: "Bench",
      },
    },
    { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
  );

  assert.deepEqual(result.body, {
    name: "Zone1-Pot41",
    groupId: 1,
  });
  assert.deepEqual(fixture.calls.at(-1), [
    "PUT",
    "/pairings/41/141",
    { name: "Zone1-Pot41", groupId: 1 },
  ]);
});

test("delete_pairing deletes the resolved pair only while stopped", async () => {
  const fixture = apiFixture();
  await executeCommand(
    { command_type: "delete_pairing", payload: { pairing_name: "Pot 41" } },
    { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
  );
  assert.deepEqual(fixture.calls.at(-1), ["DELETE", "/pairings/41/141"]);

  const runningFixture = apiFixture({ state: "RUNNING" });
  await assert.rejects(
    () => executeCommand(
      { command_type: "delete_pairing", payload: { pairing_name: "Pot 41" } },
      { api: runningFixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
    ),
    /requires controller state STOPPED/,
  );
});

test("pairing mutations fail closed when a name is ambiguous", async () => {
  const fixture = apiFixture({
    data: {
      pairings: [
        { name: "Pot 41", sensorId: 41, valveId: 141 },
        { name: "Pot 41", sensorId: 42, valveId: 142 },
      ],
    },
  });
  await assert.rejects(
    () => executeCommand(
      { command_type: "delete_pairing", payload: { pairing_name: "Pot 41" } },
      { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
    ),
    /Pairing name is ambiguous/,
  );
});

test("update_pairing refuses to edit while controller is running", async () => {
  const fixture = apiFixture({ state: "RUNNING" });
  await assert.rejects(
    () =>
      executeCommand(
        { command_type: "update_pairing", payload: { pairing_name: "Pot 41", target_vwc: 30 } },
        { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
      ),
    /requires controller state STOPPED/,
  );
});

test("manual_water uses a controller-owned timed pulse by default", async () => {
  const fixture = apiFixture();
  const result = await executeCommand(
    { id: commandId, command_type: "manual_water", payload: { valve_keys: ["valve 41"], duration_seconds: 0.001 } },
    { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60, manualWaterEnabled: true },
  );

  assert.equal(result.valveCount, 1);
  assert.equal(result.failSafe, "controller_timed_pulse");
  assert.deepEqual(fixture.calls.at(-1), [
    "POST",
    "/valves/pulse",
    {
      address: 7,
      relayAddress: 3,
      durationMilliseconds: 1,
      commandId,
      pulseId: `${commandId}:3:7`,
    },
  ]);
  assert.equal(fixture.calls.some((call) => call[1] === "/valves/operate"), false);
});

test("manual_water accepts portal pairing_names and resolves their valves", async () => {
  const fixture = apiFixture();
  const result = await executeCommand(
    { id: commandId, command_type: "manual_water", payload: { pairing_names: ["Pot 41"], duration_seconds: 0.001 } },
    { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60, manualWaterEnabled: true },
  );

  assert.equal(result.valveCount, 1);
  assert.deepEqual(fixture.calls.at(-1), [
    "POST",
    "/valves/pulse",
    {
      address: 7,
      relayAddress: 3,
      durationMilliseconds: 1,
      commandId,
      pulseId: `${commandId}:3:7`,
    },
  ]);
});

test("manual_water rejects excessive duration", async () => {
  const fixture = apiFixture();
  await assert.rejects(
    () =>
      executeCommand(
        { command_type: "manual_water", payload: { valve_keys: ["valve 41"], duration_seconds: 61 } },
        { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
      ),
    /exceeds max/,
  );
});

test("manual_water stays disabled independently of the global dry-run switch", async () => {
  const fixture = apiFixture();
  await assert.rejects(
    () => executeCommand(
      { id: commandId, command_type: "manual_water", payload: { pairing_names: ["Pot 41"], duration_seconds: 1 } },
      { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60, manualWaterEnabled: false },
    ),
    /disabled until the controller timed-pulse bench protocol is approved/,
  );
  assert.equal(fixture.calls.length, 0);
});

test("manual_water rejects an excessive aggregate valve-seconds budget", async () => {
  const fixture = apiFixture({
    data: {
      pairings: [
        { name: "Pot 41", sensorId: 41, valveId: 141 },
        { name: "Pot 42", sensorId: 42, valveId: 142 },
      ],
      valves: [
        { id: 141, name: "Valve 41", relayAddress: 3, address: 7 },
        { id: 142, name: "Valve 42", relayAddress: 3, address: 8 },
      ],
    },
  });

  await assert.rejects(
    () => executeCommand(
      {
        id: commandId,
        command_type: "manual_water",
        payload: { pairing_names: ["Pot 41", "Pot 42"], duration_seconds: 60 },
      },
      {
        api: fixture.api,
        dryRun: false,
        manualWaterMaxSeconds: 60,
        manualWaterMaxValveSeconds: 100,
        manualWaterEnabled: true,
      },
    ),
    /valve-seconds exceeds max/,
  );
});

test("create_group refuses to edit config while controller is running", async () => {
  const fixture = apiFixture({ state: "RUNNING" });
  await assert.rejects(
    () =>
      executeCommand(
        { command_type: "create_group", payload: { group_name: "New group" } },
        { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
      ),
    /requires controller state STOPPED/,
  );
});

test("create_calibration refuses to edit config while controller is running", async () => {
  const fixture = apiFixture({ state: "RUNNING" });
  await assert.rejects(
    () =>
      executeCommand(
        { command_type: "create_calibration", payload: { name: "New calibration", points: [] } },
        { api: fixture.api, dryRun: true, manualWaterMaxSeconds: 60 },
      ),
    /requires controller state STOPPED/,
  );
});

test("update_board_config uses the controller API payload shape", async () => {
  const fixture = apiFixture();
  const result = await executeCommand(
    { command_type: "update_board_config", payload: { boards: [{ address: "0x20", reset_pin: 17 }] } },
    { api: fixture.api, dryRun: false, manualWaterMaxSeconds: 60 },
  );

  assert.deepEqual(result.body, {
    boardConfigs: [{ address: 32, resetPin: 17 }],
    updateHardwareService: true,
  });
  assert.deepEqual(fixture.calls.at(-1), [
    "POST",
    "/system/board-configs",
    { boardConfigs: [{ address: 32, resetPin: 17 }], updateHardwareService: true },
  ]);
});

test("initialize_sensors is hard-blocked in the production executor", async () => {
  const fixture = apiFixture();
  await assert.rejects(
    () =>
      executeCommand(
        { command_type: "initialize_sensors", payload: {} },
        { api: fixture.api, dryRun: true, manualWaterMaxSeconds: 60 },
      ),
    /disabled in the production executor/,
  );
});

test("local controller requests abort instead of hanging indefinitely", async () => {
  const fetchImpl = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  const api = createApiClient("http://controller.test/v1", fetchImpl, 5);

  await assert.rejects(() => api.get("/system"), /GET \/system timed out after 5ms/);
});

test("local controller requests carry the dedicated controller command secret", async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const api = createApiClient("http://controller.test/v1", fetchImpl, 1000, "controller-secret");
  await api.post("/valves/pulse", { pulseId: "pulse-1" });
  assert.equal(requests[0].options.headers["x-exacth2o-controller-secret"], "controller-secret");
});

test("the timeout remains active while a response body is being read", async () => {
  const fetchImpl = async (_url, options) => ({
    ok: true,
    async text() {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(new Error("body aborted")), { once: true });
      });
    },
  });

  await assert.rejects(
    () => fetchJsonWithTimeout(fetchImpl, "https://controller.test", {}, 5, "body read"),
    /body read timed out after 5ms/,
  );
});

test("a timed-out controller mutation is classified as an unknown outcome", async () => {
  const fetchImpl = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  const api = createApiClient("http://controller.test/v1", fetchImpl, 5);

  await assert.rejects(
    () => api.post("/system/state", { state: "STOPPED" }),
    (error) => error instanceof IndeterminateMutationError && /outcome is unknown/.test(error.message),
  );
});

test("server and transport errors after a mutation are quarantined but definite 4xx rejections are not", async () => {
  const serverErrorApi = createApiClient(
    "http://controller.test/v1",
    async () => new Response(JSON.stringify({ error: "internal" }), { status: 500 }),
    1000,
  );
  await assert.rejects(
    () => serverErrorApi.post("/system/state", { state: "STOPPED" }),
    IndeterminateMutationError,
  );

  const transportErrorApi = createApiClient(
    "http://controller.test/v1",
    async () => { throw new TypeError("connection reset"); },
    1000,
  );
  await assert.rejects(
    () => transportErrorApi.put("/pairings/1/2", {}),
    IndeterminateMutationError,
  );

  const rejectedApi = createApiClient(
    "http://controller.test/v1",
    async () => new Response(JSON.stringify({ error: "invalid state" }), { status: 400 }),
    1000,
  );
  await assert.rejects(
    () => rejectedApi.post("/system/state", { state: "INVALID" }),
    (error) => !(error instanceof IndeterminateMutationError) && /400 invalid state/.test(error.message),
  );
});

test("tick quarantines an indeterminate mutation without recording a normal failure", async () => {
  const calls = [];
  const rpc = {
    async claim() {
      return { id: commandId, command_type: "update_system_state", payload: { state: "stopped" } };
    },
    async renew() { return true; },
    async complete(...args) { calls.push(["complete", ...args]); },
    async quarantine(...args) { calls.push(["quarantine", ...args]); },
  };
  const api = {
    async post() { throw new IndeterminateMutationError("mutation timed out; outcome is unknown"); },
  };

  await tick({
    rpc,
    api,
    config: {
      dryRun: false,
      commandLeaseRenewMs: 60_000,
      manualWaterMaxSeconds: 60,
      manualWaterMaxValveSeconds: 120,
      manualWaterPulsePath: "/valves/pulse",
    },
  });

  assert.deepEqual(calls, [["quarantine", commandId, "mutation timed out; outcome is unknown"]]);
});

test("tick quarantines a multi-step command after any earlier mutation succeeds", async () => {
  const fixture = apiFixture({
    data: {
      pairings: [
        { name: "Pot 41", sensorId: 41, valveId: 141 },
        { name: "Pot 42", sensorId: 42, valveId: 142 },
      ],
    },
  });
  let putCount = 0;
  fixture.api.put = async (path, body) => {
    fixture.calls.push(["PUT", path, body]);
    putCount += 1;
    if (putCount === 2) throw new Error("second pairing was rejected");
    return { ok: true, path, body };
  };

  const calls = [];
  const rpc = {
    async claim() {
      return {
        id: commandId,
        command_type: "bulk_update_pairings",
        payload: { pairing_names: ["Pot 41", "Pot 42"], target_vwc: 25 },
      };
    },
    async renew() { return true; },
    async complete(...args) { calls.push(["complete", ...args]); },
    async quarantine(...args) { calls.push(["quarantine", ...args]); },
  };

  await tick({
    rpc,
    api: fixture.api,
    config: {
      dryRun: false,
      commandLeaseRenewMs: 60_000,
      manualWaterMaxSeconds: 60,
      manualWaterMaxValveSeconds: 120,
      manualWaterPulsePath: "/valves/pulse",
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "quarantine");
  assert.match(calls[0][2], /1 earlier controller mutation/);
});

test("a final-status RPC error is not converted into a contradictory failed completion", async () => {
  const completions = [];
  const rpc = {
    async claim() { return { id: commandId, command_type: "export_data", payload: {} }; },
    async renew() { return true; },
    async quarantine() { throw new Error("unexpected quarantine"); },
    async complete(...args) {
      completions.push(args);
      throw new Error("status response timed out");
    },
  };

  await tick({
    rpc,
    api: {},
    config: {
      dryRun: true,
      commandLeaseRenewMs: 60_000,
      manualWaterMaxSeconds: 60,
      manualWaterMaxValveSeconds: 120,
      manualWaterPulsePath: "/valves/pulse",
    },
  });

  assert.equal(completions.length, 1);
  assert.equal(completions[0][1], "succeeded");
});

test("dry-run controller mutations fail instead of reporting false activation success", async () => {
  const fixture = apiFixture();
  const completions = [];
  const rpc = {
    async claim() {
      return {
        id: commandId,
        command_type: "update_pairing",
        payload: {
          pairing_name: "Pot 41",
          target_vwc: 40,
          open_time_seconds: 2,
          measurement_interval_seconds: 600,
        },
      };
    },
    async renew() { return true; },
    async quarantine() { throw new Error("unexpected quarantine"); },
    async complete(...args) { completions.push(args); },
  };

  await tick({
    rpc,
    api: fixture.api,
    config: {
      dryRun: true,
      commandLeaseRenewMs: 60_000,
      manualWaterMaxSeconds: 60,
      manualWaterMaxValveSeconds: 120,
      manualWaterPulsePath: "/valves/pulse",
    },
  });

  assert.equal(completions.length, 1);
  assert.equal(completions[0][1], "failed");
  assert.equal(completions[0][2].dryRun, true);
  assert.match(completions[0][3], /no controller mutation was applied/);
  assert.equal(fixture.calls.some(([method]) => method === "PUT"), false);
});

test("command lease renewal is authenticated with the device token", async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    return new Response("true", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const rpc = createSupabaseRpcClient({
    supabaseUrl: "https://example.supabase.co",
    supabaseAnonKey: "anon-key",
    deviceToken: "device-token",
    supabaseRpcTimeoutMs: 1000,
  }, fetchImpl);

  assert.equal(await rpc.renew("11111111-1111-4111-8111-111111111111"), true);
  assert.equal(requests[0].url.endsWith("/rpc/device_renew_control_command_lease"), true);
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    device_token: "device-token",
    command_id: "11111111-1111-4111-8111-111111111111",
  });
});

test("readiness reports executor mode and required live configuration", async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    return new Response("null", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const rpc = createSupabaseRpcClient({
    supabaseUrl: "https://example.supabase.co",
    supabaseAnonKey: "anon-key",
    deviceToken: "device-token",
    projectId: "project-id",
    deviceId: "device-id",
    controllerCommandSecret: "controller-secret",
    syncOwnerHealthUrl: "https://example.supabase.co/functions/v1/sync-owner-health",
    syncOwnerHealthSecret: "sync-secret",
    dryRun: false,
    manualWaterEnabled: false,
    supabaseRpcTimeoutMs: 1000,
  }, fetchImpl);

  await rpc.reportStatus({
    localApiReachable: true,
    controllerState: "RUNNING",
    lastError: null,
  });

  assert.equal(
    requests[0].url.endsWith("/rpc/device_report_control_executor_status"),
    true,
  );
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    device_token: "device-token",
    executor_version: "exacth2o-control-executor/0.7.0",
    executor_dry_run: false,
    executor_manual_water_enabled: false,
    executor_sync_ready: true,
    executor_local_api_reachable: true,
    executor_controller_state: "RUNNING",
    executor_last_error: null,
  });
});

// ---------------------------------------------------------------- atomic topology commands

function topologyFixture({ count = 100, failRemap = null } = {}) {
  const calls = [];
  const sensors = Array.from({ length: count }, (_, index) => ({ id: index + 1, boardSerialId: index < 50 ? "D30GQN2D" : "D30GQN2E", address: String.fromCharCode(48 + (index % 50)) }));
  const valves = Array.from({ length: count }, (_, index) => ({ id: 1001 + index, relayAddress: ["0x24", "0x20", "0x26"][Math.floor(index / 48)], address: String((index % 48) + 1) }));
  let pairings = Array.from({ length: count }, (_, index) => ({
    name: `Zone${Math.floor(index / 25) + 1}-Pot${index + 1}`, sensorId: index + 1, valveId: 1001 + index, groupId: 1 + (index % 2),
    WTCPercentLimit: -999999, ValveOpenTime: 2000 + index, MeasurementInterval: 60000, calibrationId: index % 3 ? 4 : null,
  }));
  const sensorKey = (sensor) => `${sensor.boardSerialId}:${sensor.address}`;
  const valveKey = (valve) => `${valve.relayAddress}:${valve.address}`;
  return {
    calls,
    sensorKey: (id) => sensorKey(sensors[id - 1]),
    valveKey: (id) => valveKey(valves[id - 1001]),
    pairings: () => pairings,
    api: {
      async get(path) {
        calls.push(["GET", path]);
        if (path === "/system") return { state: "STOPPED" };
        if (path === "/pairings") return pairings.map((row) => ({ ...row }));
        if (path === "/sensors") return sensors;
        if (path === "/valves") return valves;
        if (path === "/groups") return [{ id: 1, name: "A" }, { id: 2, name: "B" }];
        if (path === "/calibrations") return [{ id: 4, name: "Cal" }];
        throw new Error(`Unexpected GET ${path}`);
      },
      async post(path, body) {
        calls.push(["POST", path, body]);
        if (path === "/pairings/remap") {
          const apply = () => {
            for (const change of body.changes) {
              const row = pairings.find((item) => item.sensorId === change.sensorId && item.valveId === change.fromValveId);
              pairings = pairings.filter((item) => item !== row).concat({ ...row, valveId: change.toValveId, _moved: true });
            }
            pairings = pairings.map(({ _moved, ...row }) => row);
          };
          if (failRemap === "lost_reply_after_commit") { apply(); throw new IndeterminateMutationError("POST /pairings/remap timed out"); }
          if (failRemap === "lost_reply_before_commit") throw new IndeterminateMutationError("POST /pairings/remap timed out");
          apply();
          return { ok: true, applied: body.changes.length };
        }
        if (path === "/pairings/settings") {
          for (const entry of body.pairings) {
            pairings = pairings.map((row) => (row.sensorId === entry.sensorId && row.valveId === entry.valveId
              ? { ...row, WTCPercentLimit: entry.WTCPercentLimit, ValveOpenTime: entry.ValveOpenTime, MeasurementInterval: entry.MeasurementInterval } : row));
          }
          return { ok: true, applied: body.pairings.length };
        }
        throw new Error(`Unexpected POST ${path}`);
      },
    },
  };
}

function cycleChanges(fixture) {
  return fixture.pairings().map((row, index, all) => ({
    pairing_name: row.name,
    sensor_key: fixture.sensorKey(row.sensorId),
    from_valve_key: fixture.valveKey(row.valveId),
    to_valve_key: fixture.valveKey(all[(index + 1) % all.length].valveId),
  }));
}

test("remap_pairing_valves applies a 100-pot cycle through one atomic controller call and verifies readback", async () => {
  const fixture = topologyFixture();
  const result = await executeCommand({ id: commandId, command_type: "remap_pairing_valves", payload: { remap_id: "run-1", changes: cycleChanges(fixture) } }, { api: fixture.api, dryRun: false });
  assert.equal(result.applied, 100);
  assert.equal(fixture.calls.filter(([method, path]) => method === "POST" && path === "/pairings/remap").length, 1);
  const moved = fixture.pairings().find((row) => row.sensorId === 100);
  assert.equal(moved.valveId, 1001);
  assert.equal(moved.ValveOpenTime, 2099);
  assert.equal(moved.calibrationId, null);
  const calibrated = fixture.pairings().find((row) => row.sensorId === 99);
  assert.equal(calibrated.valveId, 1100);
  assert.equal(calibrated.calibrationId, 4);
});

test("remap_pairing_valves refuses a stale plan before touching the controller", async () => {
  const fixture = topologyFixture();
  const changes = cycleChanges(fixture);
  changes[3] = { ...changes[3], from_valve_key: fixture.valveKey(1050) };
  await assert.rejects(
    executeCommand({ id: commandId, command_type: "remap_pairing_valves", payload: { changes } }, { api: fixture.api, dryRun: false }),
    /Configuration changed: Zone1-Pot4 is no longer on valve/,
  );
  assert.equal(fixture.calls.some(([method]) => method === "POST"), false);
});

test("a lost remap reply is resolved by readback instead of quarantining blindly", async () => {
  const committed = topologyFixture({ failRemap: "lost_reply_after_commit" });
  const result = await executeCommand({ id: commandId, command_type: "remap_pairing_valves", payload: { changes: cycleChanges(committed) } }, { api: committed.api, dryRun: false });
  assert.equal(result.controller.recoveredByReadback, true);

  const notCommitted = topologyFixture({ failRemap: "lost_reply_before_commit" });
  await assert.rejects(
    executeCommand({ id: commandId, command_type: "remap_pairing_valves", payload: { changes: cycleChanges(notCommitted) } }, { api: notCommitted.api, dryRun: false }),
    (error) => !(error instanceof IndeterminateMutationError) && /did not apply/.test(error.message),
  );
});

test("restore_pairing_settings restores 100 distinct recorded settings exactly", async () => {
  const fixture = topologyFixture();
  const pairings = fixture.pairings().map((row, index) => ({
    pairing_name: row.name, sensor_key: fixture.sensorKey(row.sensorId), valve_key: fixture.valveKey(row.valveId),
    target_vwc: index % 5 === 0 ? null : 12 + index % 40, valve_open_time_ms: index % 7 === 0 ? 0 : 1500 + index * 13, measurement_interval_ms: 30000 + index * 6000,
  }));
  const result = await executeCommand({ id: commandId, command_type: "restore_pairing_settings", payload: { pairings } }, { api: fixture.api, dryRun: false });
  assert.equal(result.applied, 100);
  for (const [index, row] of fixture.pairings().entries()) {
    assert.equal(row.WTCPercentLimit, index % 5 === 0 ? -999999 : 12 + index % 40);
    assert.equal(row.ValveOpenTime, index % 7 === 0 ? 0 : 1500 + index * 13);
    assert.equal(row.MeasurementInterval, 30000 + index * 6000);
  }
});

test("manual_water reports a pulse that manual troubleshooting interrupted early", async () => {
  const calls = [];
  const api = {
    async get(path) {
      calls.push(["GET", path]);
      if (path === "/pairings") return [{ name: "Zone1-Pot1", sensorId: 1, valveId: 1001, Valve: { relayAddress: "0x24", address: "1" } }];
      if (path === "/sensors" || path === "/groups" || path === "/calibrations") return [];
      if (path === "/valves") return [{ id: 1001, relayAddress: "0x24", address: "1" }];
      if (path.startsWith("/valves/pulse/")) return { status: "closed", interruptedBy: "preempted_by_manual_hold" };
      throw new Error(`Unexpected GET ${path}`);
    },
    async post(path, body) { calls.push(["POST", path, body]); return { ok: true, pulseId: body.pulseId, status: "open" }; },
  };
  const result = await executeCommand(
    { id: commandId, command_type: "manual_water", payload: { pairing_names: ["Zone1-Pot1"], duration_seconds: 0.01 } },
    { api, dryRun: false, manualWaterEnabled: true, manualWaterMaxSeconds: 60, manualWaterMaxValveSeconds: 120 },
  );
  assert.equal(result.interrupted, "preempted_by_manual_hold");
  assert.ok(calls.some(([method, path]) => method === "GET" && path.startsWith("/valves/pulse/")));
});

test("manual_water reports a valve the controller never confirmed closed", async () => {
  const calls = [];
  const api = {
    async get(path) {
      calls.push(["GET", path]);
      if (path === "/pairings") return [{ name: "Zone1-Pot1", sensorId: 1, valveId: 1001, Valve: { relayAddress: "0x24", address: "1" } }];
      if (path === "/sensors" || path === "/groups" || path === "/calibrations") return [];
      if (path === "/valves") return [{ id: 1001, relayAddress: "0x24", address: "1" }];
      if (path.startsWith("/valves/pulse/")) return { status: "close_failed" };
      throw new Error(`Unexpected GET ${path}`);
    },
    async post(path, body) { calls.push(["POST", path, body]); return { ok: true, pulseId: body.pulseId, status: "open" }; },
  };
  const result = await executeCommand(
    { id: commandId, command_type: "manual_water", payload: { pairing_names: ["Zone1-Pot1"], duration_seconds: 0.01 } },
    { api, dryRun: false, manualWaterEnabled: true, manualWaterMaxSeconds: 60, manualWaterMaxValveSeconds: 120 },
  );
  assert.equal(result.interrupted, "close_not_confirmed");
  assert.ok(calls.some(([method, path]) => method === "GET" && path.startsWith("/valves/pulse/")));
});

test("manual_water waits for a normal close before reporting a clean pulse", async () => {
  const calls = [];
  const startedAt = new Date().toISOString();
  const outputTiming = { onAt: startedAt, durationMs: 10, openMs: 0, offRequestedMs: 10, offConfirmedMs: 11 };
  const api = {
    async get(path) {
      calls.push(["GET", path]);
      if (path === "/pairings") return [{ name: "Zone1-Pot1", sensorId: 1, valveId: 1001, Valve: { relayAddress: "0x24", address: "1" } }];
      if (path === "/sensors" || path === "/groups" || path === "/calibrations") return [];
      if (path === "/valves") return [{ id: 1001, relayAddress: "0x24", address: "1" }];
      if (path.startsWith("/valves/pulse/") && calls.filter(([, p]) => p.startsWith("/valves/pulse/")).length === 1) throw Error("temporary status outage");
      if (path.startsWith("/valves/pulse/")) return calls.filter(([, p]) => p.startsWith("/valves/pulse/")).length < 3 ? { status: "closing" } : {
        status: "closed", closedAt: new Date().toISOString(), outputTiming, commandId, startedAt,
        pulseId: decodeURIComponent(path.split("/").at(-1)),
      };
      throw new Error(`Unexpected GET ${path}`);
    },
    async post(path, body) { calls.push(["POST", path, body]); return { ok: true, pulseId: body.pulseId, commandId, startedAt, status: "open" }; },
  };
  const result = await executeCommand(
    { id: commandId, command_type: "manual_water", payload: { pairing_names: ["Zone1-Pot1"], duration_seconds: 0.01 } },
    { api, dryRun: false, manualWaterEnabled: true, manualWaterMaxSeconds: 60, manualWaterMaxValveSeconds: 120 },
  );
  assert.equal(result.interrupted, undefined);
  assert.deepEqual(result.pulses[0].outputTiming, outputTiming);
  assert.equal(calls.filter(([method]) => method === "POST").length, 1);
  assert.ok(Number.isFinite(Date.parse(result.pulses[0].closedAt)));
  assert.ok(calls.some(([method, path]) => method === "GET" && path.startsWith("/valves/pulse/")));
});

test("sensor keys that differ only by SDI-12 address case resolve to different probes", async () => {
  const fixture = topologyFixture();
  const upper = fixture.sensorKey(18); // D30GQN2D:A
  const lower = fixture.sensorKey(50); // D30GQN2D:a
  assert.notEqual(upper, lower);
  assert.equal(upper.toLowerCase(), lower.toLowerCase());
  const result = await executeCommand({ id: commandId, command_type: "restore_pairing_settings", payload: { pairings: [
    { pairing_name: "Zone2-Pot50", sensor_key: lower, valve_key: fixture.valveKey(1050), target_vwc: 30, valve_open_time_ms: 3000, measurement_interval_ms: 600000 },
  ] } }, { api: fixture.api, dryRun: false });
  assert.equal(result.applied, 1);
  assert.equal(fixture.pairings().find((row) => row.sensorId === 50).WTCPercentLimit, 30);
  assert.equal(fixture.pairings().find((row) => row.sensorId === 18).WTCPercentLimit, -999999);
});

test("only an exact pre-open refusal reaches AutoPair, and the executor never repeats the POST", async () => {
  const expected = {
    code: "automatic_busy_before_open", commandId, pulseId: commandId + ":3:7",
    relayAddress: 3, address: 7, durationMilliseconds: 7000,
  };
  for (const change of [{}, { commandId: "other" }, { pulseId: "other" }, { relayAddress: 32 },
    { address: 8 }, { durationMilliseconds: 2 }, { code: "busy" }, null]) {
    let posts = 0;
    const api = apiFixture().api;
    const client = createApiClient("http://local.test", async () => {
      posts++;
      return Response.json({ message: "another valve is already open",
        admission: change ? { ...expected, ...change } : undefined }, { status: 409 });
    });
    api.post = client.post;
    const completions = [];
    await tick({
      api, config: { dryRun: false, manualWaterEnabled: true, commandLeaseRenewMs: 5000 },
      rpc: {
        claim: async () => ({ id: commandId, command_type: "manual_water", payload: { valve_keys:["valve 41"], duration_seconds:7 } }),
        complete: async (...args) => { completions.push(args); },
        quarantine: async () => { throw Error("unexpected quarantine"); },
      },
    });
    assert.equal(posts, 1);
    assert.equal(completions.length, 1);
    assert.equal(completions[0][1], "failed");
    assert.deepEqual(completions[0][2].admission, change && !Object.keys(change).length ? expected : undefined);
  }
});

test("Rhee 31–34 install disabled, then apply 5 percent live without touching existing targets", async () => {
  const existing = {name:"Existing", sensorId:1,valveId:1,WTCPercentLimit:30,ValveOpenTime:4000};
  const pairings = [{...existing}];
  const pots = [31,32,33,34];
  const bindings = pots.map(n=>({name:"Zone2-Pot"+n, sensor_key:"D30GQN2E:"+n, valve_key:"0x24:"+n, calibration_name:"Cal A"}));
  const {api}=apiFixture({state:"RUNNING", data:{pairings,
    sensors:pots.map(id=>({id,boardSerialId:"D30GQN2E",address:String(id)})),
    valves:pots.map(id=>({id,address:String(id),relayAddress:"0x24"}))}});
  let posts=0;
  api.post=async(path,body)=>{
    assert.equal(path,"/study-pairings");
    posts++;
    for(const {pairingName:name,...row} of body.pairings){
      if(body.mode==="install"){
        assert.equal(row.WTCPercentLimit,-999999);
        pairings.push({...row,name,calibrationId:body.calibrationId,Calibration:{name:"Cal A"}});
      } else Object.assign(pairings.find(p=>p.name===name),row);
    }
    return {ok:true,applied:body.pairings.length};
  };
  const command=(command_type,payload)=>executeCommand({id:commandId,command_type,payload:{live_study:true,...payload}},{api,dryRun:false});
  const install={disable_watering:true,open_time_seconds:1,measurement_interval_seconds:30};
  for(const b of bindings) await command("create_pairing",{...install,...b});
  await assert.rejects(command("create_pairing",{...install,...bindings[0]}),/free and disabled/);
  const settings={pairing_names:bindings.map(b=>b.name),study_bindings:bindings,target_vwc:5,open_time_seconds:1,measurement_interval_seconds:600};
  await command("bulk_update_pairings",settings);
  assert.deepEqual(pairings[0],existing);
  assert.equal(pairings.length,5);
  assert.ok(pairings.slice(1).every(p=>p.WTCPercentLimit===5 && p.MeasurementInterval===600000 && p.ValveOpenTime===1000 && p.calibrationId===9));
  pairings[3].valveId=120;
  await assert.rejects(command("bulk_update_pairings",settings),/changed/);
  assert.equal(posts,5);
});
