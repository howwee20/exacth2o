// deno-lint-ignore-file no-explicit-any
import assert from "node:assert/strict";
for (
  const [k, v] of Object.entries({
    SUPABASE_URL: "http://db.test",
    SUPABASE_ANON_KEY: "local",
    SUPABASE_SERVICE_ROLE_KEY: "local-service",
  })
) Deno.env.set(k, v);
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (fn: any) => {
  handler = fn;
  return {};
};
const id = () => crypto.randomUUID(), project = id(), device = "dummy", user = id();
let recorded = new Map<string, string>(), recordedActions: string[] = [], issued: string[] = [];
let mode = "", queue: any[] = [], ops: string[] = [];
const machine = {
  project_id: project,
  device_id: device,
  label: "Dry bench",
  calibration_enabled: true,
  pulse_seconds: 7,
  single_pulse_seconds: 7,
  protected_pots: [],
  reader_base_url: "https://reader.test",
  reader_secret: "DUMMY",
  single_probe_pattern: null,
};
const config = {
  project_id: project,
  device_id: device,
  config_hash: "dryhash",
  updated_at: new Date().toISOString(),
  pairings: [{
    name: "Zone1-Pot15",
    groupId: 4,
    Sensor: { boardSerialId: "sensor-board", address: "A" },
    Valve: { relayAddress: "0x20", address: "2" },
    Calibration: { name: "Field calibration" },
    WTCPercentLimit: 30,
    ValveOpenTime: 5000,
    MeasurementInterval: 600000,
  }],
  groups: [{ id: 4, name: "Control" }],
};
const draft = {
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
};
// Three independently bound settings changes exercise dependency recovery.
for (const [index,address] of ["B","C"].entries()) {
  const name = "Zone1-Pot" + (16 + index);
  config.pairings.push({...config.pairings[0], name, Sensor:{boardSerialId:"sensor-board",address},
    Valve:{relayAddress:"0x20",address:String(3 + index)}});
  draft.assignments.push({...draft.assignments[0],pairing_name:name,target_vwc_percent:36 + index});
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const req = new Request(input, init), url = new URL(req.url);
  assert.equal(url.hostname, "db.test");
  const table = url.pathname.split("/").at(-1)!;
  ops.push(table);
  if (table === "user") return Response.json({ id: user });
  if (table === "project_control_commands") {
    if (mode==="unverified-settings") {
      return Response.json({ error: "Simulated lookup error" }, { status: 400 });
    }
    const request = url.searchParams.get("client_request_id")?.slice(3) ?? "";
    const found = recorded.get(request);
    const rows = found ? [{ id: found }] : [];
    return Response.json(req.headers.get("accept")?.includes("vnd.pgrst.object") ? (rows[0] ?? null) : rows);
  }
  if (table === "create-control-command") {
    const b = await req.json();
    const action = b.payload.state ?? b.command_type;
    queue.push(b);
    issued.push(b.client_request_id);
    if (mode === "lost-final-retry" && queue.length === 3) throw new TypeError("Lost final change before commit");
    if (mode === "lost-first-retry" && queue.length === 1) throw new TypeError("Lost before commit");
    if (mode === "lost-change-and-retry" && queue.length === 2) {
      throw new TypeError("Lost change before commit");
    }
    if (mode === "reject-change" && queue.length === 2) {
      return Response.json({ error: "Injected rejection" }, { status: 409 });
    }
    if (!recorded.has(b.client_request_id)) {
      recorded.set(b.client_request_id, id());
      recordedActions.push(action);
    }
    if (
      (mode === "lost-and-found" && queue.length === 2) ||
      (mode === "lost-first-retry" && queue.length === 2) ||
      (mode === "lost-change-and-retry" && queue.length === 3) ||
      (mode === "unverified-settings" && action === "bulk_update_pairings") ||
      (mode === "lost-final-retry" && queue.length === 4 && b.batch_id)
    ) throw new TypeError("Lost reply after commit");
    if (mode === "bad-id" && queue.length === 1) return Response.json({ command: { id: "partial" } });
    if (mode === "truncated-first" && queue.length === 1) return new Response("{", { status: 200 });
    if (mode === "truncated-change" && queue.length === 2) return new Response("{", { status: 200 });
    return Response.json({ command: { id: recorded.get(b.client_request_id) } });
  }
  if (url.pathname.includes("/rpc/")) {
    if (table === "publish_sensing_experiment") {
      return Response.json([{ experiment_id: id(), experiment_slug: "trial" }]);
    }
    if (table === "attach_experiment_control_plan") return Response.json([{ plan_id: id(), batch_id: id() }]);
    return Response.json(true);
  }
  const rows: Record<string, any[]> = {
    portal_access: [{ role: "admin" }],
    device_config_state: [config],
    machine_installations: [machine],
    manual_valve_routes: [0,1,2].map(index=>({
      ...machine,
      relay_address: 32,
      channel: 2 + index,
      status: "confirmed",
      pot_number: 15 + index,
      requires_binding: mode === "bad-binding",
    })),
    device_control_tokens: [{ enabled: true, revoked_at: null }],
    device_control_quarantines: [],
    hardware_bindings: [],
    device_runtime_state: [],
    device_control_executor_status: [{
      controller_state: "running",
      dry_run: false,
      local_api_reachable: true,
      sync_ready: true,
      executor_version: mode==="old-controller" ? "exacth2o-control-executor/0.6.0" : "exacth2o-control-executor/0.7.0",
      observed_at: new Date().toISOString(),
    }],
    portal_experiment_catalog: [],
    platform_operations: [{ id: id(), approval_state: "approved", project_id: project, requested_by: user }],
  };
  if (!rows[table]) return Response.json({ error: "unknown table " + table }, { status: 400 });
  return Response.json(
    req.headers.get("accept")?.includes("vnd.pgrst.object") ? (rows[table][0] ?? null) : rows[table],
  );
}) as typeof fetch;
await import("./index.ts");
async function launch(fault: string) {
  mode = fault;
  queue = [];
  ops = [];
  recorded = new Map();
  recordedActions = [];
  issued = [];
  const response = await handler(
    new Request("http://local/experiment-builder", {
      method: "POST",
      headers: { authorization: "Bearer dry-user", "content-type": "application/json" },
      body: JSON.stringify({
        action: "launch",
        project_id: project,
        draft,
        confirm: true,
        reviewed_config_hash: "dryhash",
      }),
    }),
  );
  return { status: response.status, body: await response.json() };
}

for (
  const fault of [
    "lost-and-found",
    "truncated-first",
    "truncated-change",
    "bad-id",
    "lost-first-retry",
    "lost-change-and-retry",
    "lost-final-retry",
  ]
) {
  Deno.test("reconcile " + fault + " without duplicating a launch step", async () => {
    const { status, body } = await launch(fault);
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(recordedActions, Array(3).fill("bulk_update_pairings"));
    assert.equal(new Set(issued).size, 3);
    assert.ok(queue.every(b=>b.payload.live_study && b.payload.study_bindings.length===1));
    assert.equal(
      ops.filter((table) => table === "project_control_commands").length,
      fault.endsWith("retry") ? 2 : 1,
    );
    const steps = [...new Map(queue.map((b) => [b.client_request_id, b])).values()];
    for (let n = 1; n < 3; n++) {
      assert.equal(steps[n].depends_on_command_id, recorded.get(steps[n - 1].client_request_id));
    }
  });
}

Deno.test("a rejected study setting leaves other studies running", async () => {
  const { status, body } = await launch("reject-change");
  assert.equal(status, 409);
  assert.equal(body.controller_restart, "not_needed");
  assert.deepEqual(recordedActions, ["bulk_update_pairings"]);
  assert.equal(queue.length, 2);
});
Deno.test("launch on legacy software is refused before changing anything", async () => {
  const {status} = await launch("old-controller");
  assert.equal(status, 409);
  assert.equal(queue.length, 0);
  assert.ok(!ops.includes("attach_experiment_control_plan"));
});
Deno.test("uncertain settings never cause a standalone restart", async () => {
  const {status, body} = await launch("unverified-settings");
  assert.equal(status, 409);
  assert.equal(body.controller_restart, "not_needed");
  assert.deepEqual(recordedActions, ["bulk_update_pairings"]);
  assert.ok(queue.every(b=>b.command_type === "bulk_update_pairings"));
});
