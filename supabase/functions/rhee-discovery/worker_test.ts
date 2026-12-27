// Drives the real worker against an in-memory database and probe reader.
// Run: deno test --allow-env --allow-net supabase/functions/rhee-discovery/worker_test.ts
// deno-lint-ignore-file no-explicit-any
import { RHEE_ROUTES } from "../_shared/fixtures/rhee-routes.mjs";
const RealDate = Date;
let skew = 0;
class Clock extends RealDate {
  constructor(...a: any[]) {
    if (a.length) super(...(a as [any]));
    else super(RealDate.now() + skew);
  }
  static override now() {
    return RealDate.now() + skew;
  }
}
globalThis.Date = Clock as DateConstructor;
for (
  const [k, v] of Object.entries({
    SUPABASE_URL: "http://db.test",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    // Rhee's own reader credentials, named by its machine record like every machine's.
    OWNER_HEALTH_USER: "u",
    OWNER_HEALTH_PASSWORD: "p",
    RHEE_DISCOVERY_PULSES_ENABLED: "1",
    CONTROL_COMMAND_INTAKE_ENABLED: "1",
    RHEE_WATCH_YIELD_MS: "0",
    // A second machine's own reader credentials. Rhee's must never be sent to it.
    TESTBED_OWNER_HEALTH_USER: "bench",
    TESTBED_OWNER_HEALTH_PASSWORD: "bench-pass",
  })
) Deno.env.set(k, v);

const RUN = "11111111-1111-4111-8111-111111111111";
const curve = [100.68, -.1289, .00004];
const keys = ["B1:A", "B1:B", "B1:C", "B1:D", "B1:E", "B1:F"];
let inventoryKeys = keys;
let graphHistoryKeys:string[] = [];
let holdRows:any[] = [], valveRows:any[] = [];
let pairingRows: any[] = [], scheduledRows: any[] = [], experimentRows: any[] = [], assignmentRows: any[] = [];
let traceRows: any[] = [];
// A second, separate machine: its own project, controller, sensors, routes and reader.
const RHEE = { project_id: "22222222-2222-4222-8222-222222222222", device_id: "3100e37ee3205651fe3dd86dafd4dc0c" };
const BENCH = { project_id: "ef09cfa5-2efe-49bb-b628-3272300092f7", device_id: "a3aff410ae08406cbf6a3545df4c7472" };
const benchFour = ["Q1:1", "Q1:2", "Q1:3", "Q1:4"];
let benchKeys = benchFour, benchOutlets = 4, benchPairings: any[] = [];
let online = () => true;
// What the Pi reports about its valve lock and boards (raw_status); a healthy machine by default.
let executorVersion = "exacth2o-control-executor/0.7.0+test";
const healthyStatus = () => ({ valve_lock: { pulse_timing: 1, checked: true, locked: false, reason: null }, relay_boards_missing: [], sensor_boards_dark: [] });
let piStatus: Record<string, unknown> = healthyStatus();
let launch: ((b: any) => void) | null = null;
let install: ((b: any) => void) | null = null;
let others: any[] = [], machineRows: any[] = [], accessRows: any[] | null = null, second = false;
const piCalls: { host: string; auth: string; key: string }[] = [], rpcBodies: any[] = [];
const json = (data: unknown, status = 200) => Response.json(data, { status });
type Cmd = Record<string, any>;
let run: Record<string, any>, commands: Cmd[], rpcCalls: number;
let sweepMock:((body:any)=>Response)|undefined;
let reader: (key: string, n: number) => Response | Promise<Response>;
let rpcMode: "ok" | "committed-then-502" | "lost" | "cooling";
let level: Record<string, number>;
const asked: Record<string, number> = {};
const normal = (key: string) => json({ sensorKey: key, rawValue: level[key], capturedAt:new Date().toISOString() });

function reset(pots: number[], probes = keys) {
  sweepMock=undefined;
  others = [];
  // Rhee is an ordinary machine record; there is no copy of it in code.
  machineRows = [{ ...rheeRecord, pulse_seconds: 10, single_pulse_seconds:10 }]; // previously started fixtures
  accessRows = null;
  second = false;
  piCalls.length = 0;
  rpcBodies.length = 0;
  benchKeys = benchFour;
  benchOutlets = 4;
  benchPairings = [];
  online = () => true;
  piStatus = healthyStatus();
  for (const k of benchKeys) asked[k] = 0;
  inventoryKeys = probes;
  graphHistoryKeys=[];
  holdRows=[];
  valveRows=[];
  pairingRows = [];
  traceRows = [];
  scheduledRows = [];
  experimentRows = [];
  assignmentRows = [];
  skew = 0;
  commands = [];
  rpcCalls = 0;
  rpcMode = "ok";
  reader = normal;
  level = Object.fromEntries([...probes, ...benchKeys].map((k, i) => [k, 1810 + 4 * i]));
  for (const k of probes) asked[k] = 0;
  run = {
    id: RUN,
    project_id: "22222222-2222-4222-8222-222222222222",
    device_id: "3100e37ee3205651fe3dd86dafd4dc0c",
    owner_id: "owner",
    status: "running",
    worker_version: 2,
    revision: 0,
    dispatch_token: null,
    lease_until: null,
    updated_at: new Date().toISOString(),
    setup: {
      name: "t",
      mode: "calibration",
      curve: "curve",
      pots: pots.map((pot) => ({ pot, group: "g", target: null })),
    },
    progress: {
      evidence: {},
      phase: "baseline",
      potIndex: 0,
      pass: 0,
      cursor: 0,
      probes: probes.map((key, i) => ({ id: i + 1, key })),
      candidates: [],
      baseline: {},
      after: {},
      matches: [],
      missing: [],
      coefficients: curve,
      message: "",
      command: "",
      pulseAt: 0,
    },
  };
}
// With a second machine present every row carries its machine, so a query that forgot to name
// one would see both and fail.
const scoped = (rhee: any, bench: any) =>
  second ? [{ ...RHEE, ...rhee }, { ...BENCH, ...bench }] : [rhee];
const tables: Record<string, () => unknown[]> = {
  rhee_discovery_runs: () => [run, ...others],
  rhee_discovery_traces: () => traceRows,
  machine_installations: () => machineRows,
  project_control_commands: () => commands,
  sensor_readings: () => scheduledRows,
  manual_hold_sessions: () => holdRows,
  valve_events: () => valveRows,
  experiments: () => experimentRows,
  experiment_assignments: () => assignmentRows,
  device_config_state: () => {
    const config = (list: string[], relay: string, outlets: number) => ({
      pairings: relay === "0x24" ? pairingRows : benchPairings,
      sensors: list.map((k, i) => ({
        id: i + 1,
        boardSerialId: k.split(":")[0],
        address: k.split(":")[1],
      })),
      valves: Array.from({ length: outlets }, (_, n) => n + 1).map((n) => ({
        relayAddress: relay,
        address: String(n),
      })),
      calibrations: [{
        name: "curve",
        polynomialCoefficientsCommaDelimited: curve.join(","),
      }],
      config_hash: "h",
    });
    return scoped(config(inventoryKeys, "0x24", 12), config(benchKeys, "0x20", benchOutlets));
  },
  device_runtime_state: () => {
    const state = {
      controller_state: "running",
      state_fresh_until: new Date(Date.now() + (online() ? 60000 : -1000)).toISOString(),
      raw_status: piStatus,
    };
    return scoped(state, state);
  },
  device_control_executor_status: () => {
    const status = {
      executor_version: executorVersion, sync_ready: true,
      manual_water_enabled: true,
      dry_run: false,
      local_api_reachable: true,
      observed_at: new Date().toISOString(),
    };
    return scoped(status, status);
  },
  // Rhee's stored routes as production holds them, the second machine four of its own.
  manual_valve_routes: () => {
    const rhee = RHEE_ROUTES.map((route) => ({ ...route }));
    if (!second) return rhee;
    const bench = Array.from({ length: benchOutlets }, (_, n) => ({ ...BENCH, pot_number: n + 1, status: "confirmed", relay_address: 32, channel: n + 1 }));
    return [...rhee.map((route) => ({ ...RHEE, ...route })), ...bench];
  },
  portal_access: () => accessRows ?? [{ role: "researcher" }],
};
const anyRun = (id: string) => [run, ...others].find((x) => x.id === id) ?? run;
const cell = (row: any, col: string) =>
  col.includes("->>")
    ? row[col.split("->>")[0]]?.[col.split("->>")[1]]
    : row[col];
function matches(row: any, q: URLSearchParams) {
  for (const [col, cond] of q) {
    if (["select", "limit", "order"].includes(col)) continue;
    if (!(col in row) && !col.includes("->>")) continue; // fixture rows omit scope columns
    const [op, ...rest] = cond.split("."), value = rest.join(".");
    if (op === "eq" && String(cell(row, col)) !== value) return false;
    if (op === "gte" && col === "requested_at" && !(Date.parse(cell(row, col)) >= Date.parse(value))) return false;
    if (op === "gt" && !(col === "id" ? String(row.id) > value : Date.parse(cell(row, col)) > Date.parse(value))) return false;
    if (
      op === "in" &&
      !value.slice(1, -1).split(",").includes(String(cell(row, col)))
    ) return false;
  }
  return true;
}
globalThis.fetch = (async (input: any, init: any = {}) => {
  const req = input instanceof Request ? input : new Request(input, init);
  const url = new URL(req.url);
  if (url.host === "pi.test" || url.host === "pi2.test") {
    if(url.pathname.endsWith("/api/probe-sweep"))return sweepMock?.(await req.json())??json({},404);
    const key = url.searchParams.get("key")!;
    piCalls.push({ host: url.host, auth: req.headers.get("Authorization") ?? "", key });
    return reader(key, ++asked[key]);
  }
  if (url.pathname === "/rest/v1/rpc/autopair_recording_holds") return json([]);
  if (url.pathname === "/auth/v1/user") return json({ id: "owner" });
  if (url.pathname === "/rest/v1/rpc/rhee_watch_scheduled") {
    const b=await req.json();
    const target = anyRun(b.rid);
    return json(scheduledRows.filter(row => target.progress.watch?.scheduled.includes(row.sensor_key) && Date.parse(row.device_recorded_at)>Date.parse(b.since_time)));
  }
  if (url.pathname === "/rest/v1/rpc/rhee_calibration_history") {
    graphHistoryKeys=(await req.json()).eligible;
    return json(Object.fromEntries(graphHistoryKeys.map(k=>[k, [[Date.now(),1850,1]]])));
  }
  if (url.pathname === "/rest/v1/rpc/pulse_rhee_discovery") {
    rpcCalls++;
    const b = await req.json();
    rpcBodies.push(b);
    const run = anyRun(b.run_id);
    if (rpcMode === "lost") throw new TypeError("connection reset");
    if (rpcMode === "cooling") {
      return json({ code: "P0001", message: "Manual watering is already active or cooling down for this device" }, 400);
    }
    if (
      run.status !== "running" || run.revision !== b.expected_revision ||
      run.progress.phase !== "pulse" || run.progress.command !== b.cmd
    ) {
      return json(
        { code: "P0001", message: "This pulse is no longer due" },
        400,
      );
    }
    commands.push({
      id:crypto.randomUUID(),route:b.expected_valve,
      client_request_id: b.cmd,
      command_type: "manual_water",
      requested_at: new Date().toISOString(),
      pot: b.pot,
      status: "queued",
      started_at: null,
      completed_at: null,
      expires_at: new Date(Date.now() + 45000).toISOString(),
      result: null,
      error: null,
    });
    run.progress = { ...run.progress, phase: "receipt", pulseAt: Date.now() };
    return rpcMode === "committed-then-502"
      ? new Response("<html>502 Bad Gateway</html>", { status: 502 })
      : new Response(null, { status: 204 });
  }
  if (launch && url.pathname === "/rest/v1/rpc/finish_autopair_experiment") {
    launch(await req.json());
    return new Response(null, { status: 204 });
  }
  if (install && ["/rest/v1/rpc/apply_rhee_discovery_batch","/rest/v1/rpc/install_autopair_batch"].includes(url.pathname)) {
    install(await req.json());
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/rest/v1/rpc/stop_rhee_discovery") {
    const b = await req.json();
    const run = anyRun(b.run_id);
    if (b.keep_setup && run.status !== "running") {
      return json({ code: "P0001", message: "Only a running Autopair can be stopped" }, 400);
    }
    run.status = b.keep_setup ? "review" : "closed";
    run.revision++;
    run.lease_until = null;
    if (b.keep_setup) Object.assign(run.progress, { phase: "review", message: "Autopair stopped. Any pulse already in progress closes on its timer. Your setup is saved." });
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/rest/v1/rpc/start_rhee_single_pot") {
    // Mirrors the SQL: only a reviewed run restarts, fenced to the chosen pot.
    const b = await req.json();
    rpcBodies.push(b);
    const run = anyRun(b.run_id);
    if (run.status !== "review" || run.revision !== b.expected_revision) {
      return json({ code: "P0001", message: "Refresh this setup before starting" }, 400);
    }
    const pos = run.setup.pots.findIndex((p: any) => p.pot === b.target_pot);
    const { openedAt: _o, acknowledgedAt: _a, archive: _r, fill: _f, ...kept } = run.progress;
    run.status = "running";
    run.revision++;
    run.updated_at = new Date().toISOString();
    run.progress = { ...kept, singlePot: b.target_pot, potIndex: pos, phase: "baseline", queue: [], command: "", pulseAt: 0, probes: b.eligible_probes, candidates: [], baseline: {}, after: {}, cursor: 0, pass: 0, tries: 0, streak: 0, holds: 0, holdUntil: 0, unsure: [], baselineRetries: 0, issues: [], repulse: [] };
    return json(true);
  }
  const name = url.pathname.split("/").pop()!;
  if (req.method === "POST" && name === "rhee_discovery_runs") {
    // A new run. The real table allows one open run per machine.
    const row = { revision: 0, dispatch_token: null, lease_until: null, updated_at: new Date().toISOString(), ...(await req.json()) };
    if ([run, ...others].some((x) => x.project_id === row.project_id && x.device_id === row.device_id && ["running", "review", "applying", "ready"].includes(x.status))) {
      return json({ code: "23505", message: "duplicate key value violates unique constraint \"rhee_one_discovery\"" }, 409);
    }
    others.push(row);
    return json(structuredClone(row), 201);
  }
  const rows = (tables[name]?.() ?? []).filter((row) =>
    matches(row, url.searchParams)
  ) as any[];
  if (name === "rhee_discovery_runs" && url.searchParams.get("select")?.includes("valveChecks:progress->")) {
    rows.sort((a, b) => a.id.localeCompare(b.id));
    return json(rows.slice(0, Number(url.searchParams.get("limit"))).map(({id, updated_at, progress}) => ({
      id, updated_at, valveChecks:progress.valveChecks, unconfirmed:progress.unconfirmed,
      flagged:progress.flagged, selectedValves:progress.selectedValves,
    })));
  }
  if (req.method === "PATCH") {
    const patch = await req.json();
    // Mirror the archive trigger. Keep the last trace on the test run as well
    // so existing assertions can inspect the exact data sent to persistence.
    for (const row of rows) {
      Object.assign(row, structuredClone(patch));
      const trace = patch.progress?.archive;
      if (name === "rhee_discovery_runs" && trace?.command &&
          !traceRows.some(t => t.run_id === row.id && t.command_id === trace.command)) {
        traceRows.unshift({run_id:row.id, pot:trace.pot, command_id:trace.command, trace:structuredClone(trace)});
      }
    }
    if (!(req.headers.get("Prefer") ?? "").includes("return=representation")) {
      return new Response(null, { status: 204 });
    }
  }
  if ((req.headers.get("Accept") ?? "").includes("vnd.pgrst.object")) {
    return rows.length === 1
      ? json(structuredClone(rows[0]))
      : json({ code: "PGRST116", message: "no single row" }, 406);
  }
  return json(structuredClone(rows));
}) as typeof fetch;

let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => {
  handler = h;
  return {};
};
await import("./index.ts");

async function tick(target: Record<string, any> = run) {
  target.dispatch_token = crypto.randomUUID();
  const resp = await handler(
    new Request("http://fn/rhee-discovery", {
      method: "POST",
      headers: { "x-rhee-ticket": target.dispatch_token },
      body: JSON.stringify({ action: "dispatch", id: target.id }),
    }),
  );
  await resp.body?.cancel();
}
async function until(done: () => boolean, limit = 40, target: Record<string, any> = run) {
  for (let n = 0; n < limit && !done(); n++) { if(target.progress.timing) skew+=5000; await tick(target); }
  if (!done()) throw Error("stuck: " + JSON.stringify(target.progress.message));
}
const check = (ok: unknown, why: string) => {
  if (!ok) throw Error(why + " · " + run.status + " · " + run.progress.message);
};
const confirm = (extra: Cmd = {}) =>
  Object.assign(commands.at(-1)!, {
    status: "succeeded",
    started_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    result: { dryRun: false, pulses: [{}] },
    ...extra,
  });
function confirmTimed(seconds:number) {
  const cmd=commands.at(-1)!, startedAt=new Date().toISOString();
  skew +=seconds*1000;
  const closedAt=new Date().toISOString();
  confirm({started_at:startedAt,completed_at:closedAt,result:{dryRun:false,failSafe:"controller_timed_pulse",durationSeconds:seconds,
    pulses:[{ok:true,commandId:cmd.id,pulseId:cmd.id+":"+cmd.route,startedAt,closedAt,status:"closed",
      outputTiming:{onAt:startedAt,durationMs:seconds*1000,openMs:2,offRequestedMs:seconds*1000,offConfirmedMs:seconds*1000}}]}});
}
const options = { sanitizeOps: false, sanitizeResources: false };

Deno.test(
  "one failed probe read is retried, re-read and reported; the pot still matches",
  options,
  async () => {
    reset([1, 2]);
    reader = (key, n) =>
      key === "B1:C" && n === 1
        ? new Response("<html>502 Bad Gateway</html>", { status: 502 }) // retried at once
        : key === "B1:D" && (n === 2 || n === 3)
        ? json(
          { error: "Another probe is being read. Try again in a moment." },
          409,
        )
        : key === "B1:F"
        ? json({ error: "The probe returned no valid reading." }, 503) // unplugged
        : normal(key);
    await until(() => run.progress.phase === "pulse");
    const g = run.progress;
    check(run.status === "running", "run must survive failed reads");
    check(g.candidates.length === 5, "silent probe is not a candidate");
    check(
      g.candidates.every((k: string) => g.baseline[k].length === 3),
      "every candidate has three baseline readings",
    );
    check(
      g.issues.length === 1 && g.issues[0].probe === "B1:D" &&
        /HTTP 409 · Another probe is being read/.test(g.issues[0].reason),
      "the skipped read names the probe and the reader's own words",
    );
    await tick();
    check(
      g !== run.progress && run.progress.phase === "receipt",
      "pulse queued",
    );
    confirm();
    await tick();
    check(run.progress.phase === "observe", "clean receipt starts the watch");
    level["B1:B"] += 13; // the true probe for pot 1
    skew += 61000;
    await until(() => run.progress.potIndex === 1);
    check(
      run.progress.matches[0]?.pot === 1 &&
        run.progress.matches[0].sensorKey === "B1:B",
      "pot 1 matches the probe that rose",
    );
    check(rpcCalls === 1, "one pulse for one pot");
  },
);

Deno.test(
  "a reader outage pauses the run and names the cause; it resumes without a pulse",
  options,
  async () => {
    reset([1]);
    let down = true;
    reader = (key) =>
      down ? new Response("tunnel closed", { status: 504 }) : normal(key);
    await until(() => run.progress.holdUntil > Date.now(), 5);
    check(run.status === "running", "an outage must not end the run");
    check(
      /not answering \(probe B1:[AB] · HTTP 504 · tunnel closed\)\. Retry 1\/5/
        .test(run.progress.message),
      "the phone sees which probe, which error and when the retry is",
    );
    down = false;
    skew += 16000;
    await until(() => run.progress.phase === "pulse");
    const g = run.progress;
    check(rpcCalls === 0, "no pulse while the reader was down");
    check(
      g.candidates.length === 6 &&
        g.candidates.every((k: string) => g.baseline[k].length === 3),
      "the probe skipped before the outage was recognised is read again in full",
    );
  },
);

Deno.test(
  "an unconfirmed receipt is never pulsed again without the operator choosing that pot",
  options,
  async () => {
    reset([1, 2]);
    await until(() => run.progress.phase === "receipt");
    Object.assign(commands[0], {
      status: "running",
      started_at: new Date().toISOString(),
    });
    skew += 181000;
    run.updated_at = new Date().toISOString(); // the cron heartbeat kept ticking
    await tick();
    check(run.status === "review", "stops for review");
    check(run.progress.unconfirmed[0].pot === 1, "pot 1 is held");
    check(
      /may have opened.*will not pulse this outlet again/.test(
        run.progress.message,
      ),
      "the operator is told the valve may have opened",
    );
    const act = async (body: Record<string, unknown>) =>
      await (await handler(
        new Request("http://fn/rhee-discovery", {
          method: "POST",
          headers: { Authorization: "Bearer user" },
          body: JSON.stringify({ id: RUN, projectId: RHEE.project_id, ...body }),
        }),
      )).json();
    // While that close is in doubt, no other valve is asked to open either.
    const plain = await act({ action: "retry" });
    check(plain.error === "Test pot 1 again first." && run.status === "review" && commands.length === 1,
      "a blanket retry pulses nothing while pot 1 is in doubt: " + plain.error);
    await act({ action: "retry", repulse: [1] });
    check(run.status === "running" && run.setup.pots[run.progress.potIndex].pot === 1 &&
      run.progress.queue.join() === "1", "the named pot is retested first, then the rest");
    check(
      run.progress.repulse.includes(1),
      "the choice is recorded for the guard",
    );
  },
);

Deno.test(
  "a lost reply to the pulse request cannot become a second pulse",
  options,
  async () => {
    reset([1]);
    rpcMode = "committed-then-502";
    await until(() => run.progress.phase === "pulse");
    await tick();
    check(
      run.status === "running" && run.progress.phase === "receipt" &&
        run.lease_until === null,
      "a queued pulse keeps its receipt phase",
    );
    check(rpcCalls === 1 && commands.length === 1, "queued exactly once");

    reset([1]);
    rpcMode = "lost";
    await until(() => run.progress.phase === "pulse");
    const before = run.revision;
    await tick();
    check(run.status === "review" && !commands.length, "withdrawn, not queued");
    check(run.revision > before + 1, "the fence moved the revision first");
    check(
      /did not reach the database.*The valve did not open/.test(
        run.progress.message,
      ),
      "the operator is told no water moved",
    );
  },
);

Deno.test(
  "a pulse the controller never claimed is reported as not opened",
  options,
  async () => {
    reset([1]);
    await until(() => run.progress.phase === "receipt");
    skew += 46000;
    await tick();
    check(run.status === "review", "stops for review");
    check(
      !run.progress.unconfirmed?.length,
      "nothing is held: it can be retried",
    );
    check(
      /never picked up the pulse.*The valve did not open/.test(
        run.progress.message,
      ),
      "exact reason",
    );
  },
);

Deno.test("single-pot trial records the early watch and finishes without advancing to another valve", options, async () => {
  reset([1, 2, 3]);
  Object.assign(run.progress, {singlePot: 2, potIndex: 1, queue: []});
  await until(() => run.progress.phase === "receipt");
  confirm();
  await tick();
  await tick();
  check(run.progress.after["B1:B"]?.length === 1, "early observations start immediately after receipt");
  level["B1:B"] += 13;
  await until(() => run.status === "review");
  check(run.progress.archive?.after["B1:B"].length === 4, "all four observed points are saved");
  check(run.progress.matches[0]?.pot === 2 && run.progress.matches[0].sensorKey === "B1:B", "three later readings confirm the rise");
  check(rpcCalls === 1 && commands[0].pot === 2, "only the chosen valve was pulsed");
});

// ---- Coverage: a match needs the whole eligible inventory accounted for ----
const silent = () => json({ error: "The probe returned no valid reading." }, 503);
const twoBoards = [...keys, "B2:A", "B2:B", "B2:C", "B2:D"];
const act = async (body: Record<string, unknown>) =>
  await (await handler(
    new Request("http://fn/rhee-discovery", {
      method: "POST",
      headers: { Authorization: "Bearer user" },
      body: JSON.stringify({ id: RUN, projectId: RHEE.project_id, ...body }),
    }),
  )).json();

Deno.test("a board with no answering probe holds discovery before any pulse", options, async () => {
  reset([1, 2], twoBoards);
  reader = (key) => key.startsWith("B2:") ? silent() : normal(key);
  await until(() => run.status === "review", 12);
  check(rpcCalls === 0 && !commands.length, "no valve command while a board is invisible");
  check(/B2/.test(run.progress.message) && /0 of 4/.test(run.progress.message), "the silent board and its count are named");
  check(/did not open the valve for pot 1/.test(run.progress.message), "the operator is told no water moved");
  const seen = (await act({ action: "status", detail: true })).run;
  check(seen.coverage?.summary === "6 of 10 responded · B2 0/4", "the phone gets the coverage line: " + seen.coverage?.summary);
  const b2 = seen.coverage.boards.find((b: any) => b.board === "B2");
  check(b2.eligible === 4 && b2.attempted === 4 && b2.responding === 0 && b2.reasons.silent === 4, "per-board counts keep the reason for each missing probe");
  // A retry without a decision stops at the same place.
  await act({ action: "retry" });
  await until(() => run.status === "review", 12);
  check(rpcCalls === 0, "retrying does not get past a silent board");
  // The operator records that the board is unused; the decision is kept with the run.
  const decided = await act({ action: "coverage", board: "B2" });
  check(!decided.error, "decision accepted: " + decided.error);
  check(run.progress.decisions?.[0]?.board === "B2" && run.progress.decisions[0].by === "owner" && run.progress.decisions[0].silent === 4, "who decided, when, and how many probes it covers");
  await act({ action: "retry" });
  await until(() => run.progress.phase === "receipt");
  check(rpcCalls === 1 && commands[0].pot === 1, "with the board accounted for, pot 1 is pulsed once");
  confirm();
  await tick();
  level["B1:B"] += 13;
  skew += 61000;
  await until(() => run.progress.potIndex === 1 || run.status === "review");
  check(run.progress.matches[0]?.sensorKey === "B1:B", "the documented decision lets a clear response match");
  check(/B2 0\/4 \(confirmed unused\)/.test(run.progress.evidence[1].coverage.summary), "the evidence carries the decision");
});

Deno.test("a strong survivor is not endorsed while a board was never read", options, async () => {
  // A run already past its baseline when coverage accounting arrived: B2 never answered.
  reset([1], twoBoards);
  const before = Object.fromEntries(keys.map((k) => [k, [0, 1, 2].map((n) => {
    const raw = level[k] + n * .1;
    return { raw, v: curve[0] + curve[1] * raw + curve[2] * raw * raw, t: Date.now() - 60000 + n };
  })]));
  Object.assign(run.progress, { phase: "observe", candidates: [...keys], baseline: before, command: crypto.randomUUID(), pulseAt: Date.now() - 70000, acknowledgedAt: Date.now() - 65000 });
  reader = (key) => key.startsWith("B2:") ? silent() : normal(key);
  level["B1:B"] += 40;
  await until(() => run.status === "review");
  check(!run.progress.matches.length && run.progress.missing.includes(1), "the survivor must not become a pairing");
  const e = run.progress.evidence[1];
  check(e.rises[0]?.key === "B1:B" && e.rises[0].strong, "the rise itself stays visible as a candidate");
  check(e.complete === false && /Coverage gap · B2 0\/4/.test(e.reason), "the reason names the unread board: " + e.reason);
});

Deno.test("a probe that exists but lost its baseline keeps the pot unresolved", options, async () => {
  reset([1]);
  // B1:E answers once, so it exists, then returns nothing valid for the rest of the baseline.
  reader = (key, n) => key === "B1:E" && n > 1 ? silent() : normal(key);
  await until(() => run.progress.phase === "receipt");
  confirm();
  await tick();
  level["B1:B"] += 13;
  skew += 61000;
  await until(() => run.status === "review");
  const e = run.progress.evidence[1];
  check(!run.progress.matches.length, "no pairing while a known probe was left out");
  check(e.complete === false && /Incomplete readings · B1:E/.test(e.reason), "the reason names the probe: " + e.reason);
});

Deno.test("capture time and worker receipt time are kept separately", options, async () => {
  reset([1]);
  const captured = new Date(Date.now() - 4000).toISOString();
  reader = (key) => json({ sensorKey: key, rawValue: level[key], capturedAt: captured });
  await until(() => run.progress.phase === "pulse");
  const s = run.progress.baseline["B1:A"][0];
  check(s.c === Date.parse(captured) && s.t > s.c, "c is the controller capture time, t the worker receipt");
});

// ---- The saved pot 4 run, replayed from the attached ten-second readings ----
const fixture = Deno.readTextFileSync(new URL("./fixtures/pot4-ten-second-readings.csv", import.meta.url)).trim().split(/\r?\n/).slice(1).map((line) => line.split(","));
const pot4Keys = [...new Set(fixture.map((row) => row[0]))];
const pot4 = (stage: string) => {
  const out: Record<string, number[]> = {};
  for (const row of fixture) if (row[1] === stage) (out[row[0]] ??= []).push(Number(row[5]));
  return out;
};

Deno.test("pot 4 replay: the silent board stops the trial before the valve and is shown", options, async () => {
  check(pot4Keys.length === 34, "all 34 checked addresses are in the fixture");
  reset([1, 2, 3, 4], pot4Keys);
  Object.assign(run.progress, { singlePot: 4, potIndex: 3, queue: [] });
  const pre = pot4("baseline"), post = pot4("after pulse");
  let watering = false;
  const taken: Record<string, number> = {};
  reader = (key) => {
    const series = (watering ? post : pre)[key];
    if (!series) return silent(); // every D30GQN2D address
    const n = taken[key + watering] = (taken[key + watering] ?? 0) + 1;
    return json({ sensorKey: key, rawValue: series[Math.min(n, series.length) - 1] });
  };
  await until(() => run.status === "review", 60);
  check(rpcCalls === 0, "the 10-second pulse is not sent while D30GQN2D is invisible");
  const seen = (await act({ action: "status", detail: true })).run;
  check(seen.coverage.summary === "14 of 34 responded · D30GQN2D 0/20", "phone line: " + seen.coverage.summary);
  check(/D30GQN2D/.test(seen.message) && /0 of 20/.test(seen.message), "the message names the board: " + seen.message);
  // With the board explicitly accepted as unused the same readings still leave pot 4 unresolved.
  await act({ action: "coverage", board: "D30GQN2D" });
  await act({ action: "single", pot: 4 });
  for (const k of Object.keys(taken)) delete taken[k];
  await until(() => run.progress.phase === "receipt", 60);
  confirm({ result: { dryRun: false, pulses: [{ startedAt: new Date().toISOString() }] } });
  watering = true;
  await until(() => run.status === "review", 60);
  check(rpcCalls === 1 && commands[0].pot === 4, "one pulse, on pot 4 only");
  check(!run.progress.matches.length && run.progress.missing.includes(4), "the real pot 4 trace stays unresolved");
  check(run.progress.evidence[4].reason === "No distinct, sustained rise", "matcher verdict unchanged: " + run.progress.evidence[4].reason);
});

Deno.test("pot 4 replay: the saved run reports its coverage without a new reading", options, async () => {
  // The run exactly as it was saved on November 25: no per-probe outcomes, 14 series, 34 eligible.
  reset([1, 2, 3, 4], pot4Keys);
  const t0 = Date.parse("2026-11-26T00:36:57Z");
  const series = (stage: string) => Object.fromEntries(Object.entries(pot4(stage)).map(([k, raws]) => [k, raws.map((raw, n) => ({ raw, v: curve[0] + curve[1] * raw + curve[2] * raw * raw, t: t0 + n * 80000 }))]));
  const before = series("baseline"), after = series("after pulse");
  Object.assign(run, { status: "review" });
  Object.assign(run.progress, { singlePot: 4, lastPot: 4, potIndex: 3, phase: "review", candidates: Object.keys(before), baseline: before, after, missing: [1, 2, 3, 4], command: "4a6fffa5-8f39-4625-bbf0-a6b6c5db261a", evidence: { 4: { rises: [], complete: true, reason: "No distinct, sustained rise" } } });
  const seen = (await act({ action: "status", detail: true })).run;
  check(seen.coverage.summary === "14 of 34 responded · D30GQN2D 0/20", "phone line: " + seen.coverage?.summary);
  check(seen.coverage.recorded === false, "historic runs say their per-probe reasons were not recorded");
  check(seen.trace.eligible.length === 34, "the graph gets every eligible identity, silent ones included");
  check(asked["D30GQN2E:A"] === 0, "reporting coverage reads nothing");
});

// ---- Live sensor readings: every sensor outside an experiment, and no way to a valve ----
Deno.test("calibration graph scopes historical samples to current inventory and watering to confirmed routes", options, async () => {
  reset([4],twoBoards);
  experimentRows=[{id:"experiment", current_revision_id:"active"}];
  assignmentRows=[{experiment_id:"experiment",revision_id:"active",sensor_key_snapshot:"B1:A",valve_key_snapshot:"0x20:20",pot_number:70}];
  const at=new Date().toISOString();
  holdRows=["released","stopped_before_start","start_failed"].map((end_reason,i)=>({
    id:"h"+i, status:"closed", relay_address:36, channel:4, started_at:at,ended_at:at,end_reason
  }));
  holdRows.push({...holdRows[0],id:"different-valve",channel:5});
  commands=[{id:"cmd", status:"succeeded",result:{dryRun:false,pulses:[{ok:true,pulseId:"cmd:0x24:4",startedAt:at}]}},
    {id:"dry",status:"succeeded",result:{dryRun:true,pulses:[{ok:true,pulseId:"dry:0x24:4",startedAt:at}]}}];
  const graph=await act({action:"graph"});
  check(!graph.error && graph.keys.length===twoBoards.length && graphHistoryKeys.includes("B1:A"),"the chart includes stored measurements for study-held sensors");
  check(graph.events.map((e:any)=>e.id).sort().join() === "cmd:0x24:4,h0","only confirmed watering in this setup");
  check(rpcCalls===0 && commands.length===2,"reading the graph sent no valve commands");
});

Deno.test("live readings follow every sensor outside an experiment and never send a valve command", options, async () => {
  reset([1, 2], twoBoards);
  // The state the operator starts from: a reviewed run that keeps an earlier trial's readings.
  const earlier = { "B1:A": [{ raw: 1810, v: -1.5, t: 1 }] };
  Object.assign(run, { status: "review" });
  Object.assign(run.progress, { phase: "review", missing: [1, 2], baseline: structuredClone(earlier), evidence: { 1: { rises: [], complete: true, reason: "No rise recorded" } } });
  // B1:F belongs to another researcher's active experiment. B2:D has a pairing but no experiment.
  experimentRows = [{ id: "e1", current_revision_id: "r1" }];
  assignmentRows = [{ experiment_id: "e1", revision_id: "r1", pairing_name: "Other-Pot65", sensor_key_snapshot: "B1:F", valve_key_snapshot: "0x20:17", pot_number: 65 }];
  pairingRows = [
    { name: "Other-Pot65", Sensor: { boardSerialId: "B1", address: "F" }, Valve: { relayAddress: "0x20", address: "17" } },
    { name: "Zone1-Pot30", Sensor: { boardSerialId: "B2", address: "D" }, Valve: { relayAddress: "0x24", address: "30" } },
  ];
  const recorded = new Date(Date.now() - 120000).toISOString();
  scheduledRows = [
    { sensor_key: "B2:D", raw_value: 1850.5, device_recorded_at: recorded, server_received_at: new Date().toISOString() },
    { sensor_key: "B2:D", raw_value: 0, device_recorded_at: new Date(Date.now() - 60000).toISOString(), server_received_at: new Date().toISOString() },
  ];
  reader = (key) => key === "B2:A" ? silent() : normal(key);
  const started = await act({ action: "monitor" });
  check(!started.error && run.status === "running" && run.progress.phase === "monitor", "live readings start from review: " + started.error);
  const w = () => run.progress.watch;
  check(w().probes.map((p: any) => p.key).join() === "B1:A,B1:B,B1:C,B1:D,B1:E,B2:A,B2:B,B2:C" && w().scheduled.join() === "B2:D", "unpaired sensors are probed, the idle paired one is followed, the experiment's sensor is left alone");
  await until(() => w().sweeps >= 2, 20);
  check(asked["B1:F"] === 0, "a sensor in an active experiment is never read");
  check(["B1:A", "B1:E", "B2:B", "B2:C"].every((k) => w().samples[k]?.length >= 2), "each free probe gets a reading per pass");
  check(w().samples["B2:D"]?.length === 1 && w().samples["B2:D"][0].raw === 1850.5 && w().samples["B2:D"][0].c === Date.parse(recorded), "scheduled readings are copied once with their capture time; a zero frame is not moisture");
  check(!w().samples["B2:A"] && w().reads["B2:A"].state === "silent", "a silent address is kept as silent, never as zero");
  // The operator timestamps what they did. A reading in flight cannot lose it.
  const noted = await act({ action: "mark", text: "Poured 200 mL on pot 1" });
  check(!noted.error, "note saved: " + noted.error);
  level["B1:B"] += 150;
  await until(() => w().sweeps >= 4, 20);
  check(run.setup.observations?.[0]?.text === "Poured 200 mL on pot 1" && run.setup.observations[0].by === "owner", "the observation survives later passes");
  const seen = (await act({ action: "status", detail: true })).run;
  check(seen.phase === "monitor" && seen.watch.live && seen.watch.reporting === 8 && seen.watch.quiet["B2:A"] === "silent", "the phone sees what is reporting and what is quiet");
  const trace = seen.watch.samples["B1:B"];
  check(trace.at(-1)[1] - trace[0][1] === 150, "the rise is in the trace");
  check(rpcCalls === 0 && !commands.length, "no valve command at any point");
  // Stop returns to the same reviewed setup with the earlier trial untouched.
  await act({ action: "stop" });
  check(run.status === "review" && /Live readings stopped\. No valve was opened/.test(run.progress.message), "stop says no valve opened: " + run.progress.message);
  check(JSON.stringify(run.progress.baseline) === JSON.stringify(earlier) && run.progress.evidence[1].reason === "No rise recorded" && run.progress.missing.join() === "1,2", "the stopped setup is preserved");
  check(run.progress.watch.samples["B1:B"].length >= 4, "the readings stay with the run after stopping");
  check(rpcCalls === 0 && !commands.length, "still no valve command");
});

Deno.test("live readings stop themselves and survive a reader outage without touching a valve", options, async () => {
  reset([1]);
  Object.assign(run, { status: "review" });
  Object.assign(run.progress, { phase: "review", missing: [1] });
  await act({ action: "monitor", minutes: 10 });
  let down = true;
  reader = (key) => down ? new Response("tunnel closed", { status: 504 }) : normal(key);
  await until(() => run.progress.holdUntil > Date.now(), 5);
  check(run.status === "running" && /not answering.*Retry 1\/5/.test(run.progress.message), "an outage pauses and says so");
  down = false;
  skew += 16000;
  run.updated_at = new Date().toISOString();
  await until(() => run.progress.watch.sweeps >= 1, 10);
  check(run.status === "running", "readings resume after the outage");
  skew += 11 * 60000;
  run.updated_at = new Date().toISOString();
  await tick();
  check(run.status === "review" && /ended after 10 minutes\. No valve was opened/.test(run.progress.message), "it stops itself: " + run.progress.message);
  check(rpcCalls === 0 && !commands.length, "no valve command");
});

function setupSeries() {
  const pots = Array.from({length:12}, (_, n) => n + 1);
  const probes = pots.map((_, n) => (n % 2 ? "B2:" : "B1:") + String.fromCharCode(65+n));
  reset(pots, probes);
  run.status = "review";
  run.progress.phase = "review";
  run.field_continuation = { pots: pots.slice(3), field: probes.slice(0,3).map((key,n) => ({pot:n+1,key,before:1800,after:1850})) };
  reader = key => {
    skew += 300;
    return json({sensorKey:key, rawValue:level[key], capturedAt:new Date().toISOString()});
  };
  return probes;
}
function confirmSeries() {
  const cmd=commands.at(-1)!;
  const startedAt=new Date().toISOString();
  skew+=10001;
  cmd.id=crypto.randomUUID();
  confirm({result:{dryRun:false,failSafe:"controller_timed_pulse",durationSeconds:10,pulses:[{commandId:cmd.id,
    pulseId:cmd.id+":0x24:"+cmd.pot,startedAt}]}});
}
Deno.test("nine fenced field trials progress on a measured match, survive status reloads and stop after pot 12", options, async () => {
  const probes=setupSeries();
  const started = await act({action:"series"});
  check(started.run?.pot === 4 && run.progress.matches.length === 3, "seeds the measured field results");
  const actual = probes.slice(3).reverse();
  for (let pot=4;pot<=12;pot++) {
    await until(()=>run.status==="review" || run.progress.phase==="receipt");
    check(commands.length===pot-3 && commands.at(-1)?.pot===pot && run.progress.singlePot===pot && !run.progress.queue.length,"one scoped pulse per pot");
    confirmSeries();
    level[actual[pot-4]]+=50;
    await tick();
    await tick();
    const live=(await act({action:"status",detail:true})).run;
    check(live.phase==="observe" && live.preview[0]?.key===actual[pot-4] && live.trace.after[actual[pot-4]].length===1,"the leading VWC response is visible before confirmation");
    check(commands.length===pot-3 && !run.progress.matches.some((m:any)=>m.pot===pot),"one reading cannot advance the valve");
    await until(()=>run.status==="review" || run.progress.phase==="baseline");
    check(run.progress.matches.find((m:any)=>m.pot===pot)?.sensorKey===actual[pot-4],"blind match for pot "+pot);
    check(run.progress.archive.after[actual[pot-4]].length===3,"three fresh winner measurements");
  }
  check(run.status==="review" && run.progress.matches.length===12 && rpcCalls===9,"all results stop for review");
  check((await act({action:"series"})).error && (await act({action:"retry"})).error && rpcCalls===9,"refresh and duplicate start cannot rewater");
});
Deno.test("a tied or previously matched response holds the next outlet and preserves the field controls", options, async () => {
  for (const tied of [false,true]) {
    const probes=setupSeries();
    await act({action:"series"});
    await until(()=>run.progress.phase==="receipt");
    confirmSeries();
    if (tied) { level[probes[3]]+=60; level[probes[4]]+=60; }
    else level[probes[0]]+=60;
    if (!tied) {
      await tick();
      await tick();
      const live = (await act({action:"status",detail:true})).run;
      check(live.trace.after[probes[0]]?.length && !live.preview.some((row:any) => row.key === probes[0]), "reserved probe is observed for conflicts but cannot be suggested");
    }
    await until(()=>run.status==="review");
    check(run.progress.matches.length===3 && commands.length===1 && run.progress.missing[0]===4,"stop on disputed pot");
    check((await act({action:"series"})).error && (await act({action:"single",pot:5})).error,"a new action cannot silently advance or repeat the pulse");
  }
});
Deno.test("a missing field probe, stale capture, or wrong outlet receipt stops the sequence", options, async () => {
  for (const fault of ["silent","stale","receipt"]) {
    const probes=setupSeries();
    if (fault==="silent") reader=k=>k===probes[0]?silent():json({sensorKey:k,rawValue:level[k],capturedAt:new Date().toISOString()});
    await act({action:"series"});
    if (fault!=="silent") {
      await until(()=>run.progress.phase==="receipt");
      confirmSeries();
      if (fault==="receipt") commands[0].result.pulses[0].pulseId=commands[0].id+":0x24:5";
      else reader=k=>json({sensorKey:k,rawValue:level[k]+80,capturedAt:new Date(Date.now()-70000).toISOString()});
    }
    await until(()=>run.status==="review");
    check(run.progress.matches.length===3 && commands.length===(fault==="silent"?0:1),"held on "+fault);
  }
});
// ---------------------------------------------------------------- more than one machine
const rheeRecord = { ...RHEE, label: "Rhee", calibration_enabled: true, single_probe_pattern: null, pulse_seconds: 7, single_pulse_seconds: 7, protected_pots: Array.from({ length: 12 }, (_, i) => i + 65), reader_base_url: "https://pi.test/owner-health", reader_secret: "OWNER_HEALTH", hold_secret: "EXACTH2O_MANUAL_HOLD_SECRET", default_curve: "matts greenhouse pots" };
const benchRecord = () => ({ ...BENCH, label: "4 Pot Testbed", calibration_enabled: true, disabled_reason: null, single_probe_pattern: null, pulse_seconds: 7, single_pulse_seconds: 7, protected_pots: [], reader_base_url: "https://pi2.test/owner-health", reader_secret: "TESTBED_OWNER_HEALTH", hold_secret: null, default_curve: null });
const benchSetup = (pots: number[]) => ({ name: "bench", mode: "calibration", curve: "curve", pots: pots.map((pot) => ({ pot, group: "g", target: null })) });
const basic = (user: string, pass: string) => "Basic " + btoa(user + ":" + pass);
function twoMachines() {
  reset([1]);
  second = true;
  machineRows = [rheeRecord, benchRecord()];
}

Deno.test("a second machine runs its own Autopair: own reader, own valve map, own run; Rhee is untouched", options, async () => {
  twoMachines();
  await tick(); // Rhee reads its own probes through its own reader
  check(piCalls.length > 0 && piCalls.every((c) => c.host === "pi.test" && c.auth === basic("u", "p") && keys.includes(c.key)), "Rhee is read through Rhee's reader with Rhee's credentials");
  const rheeBefore = JSON.stringify(run), rheeAsked = JSON.stringify(keys.map((k) => asked[k]));
  piCalls.length = 0;

  const started = await act({ action: "start", version: 2, projectId: BENCH.project_id, setup: benchSetup([1]) });
  const bench = others[0];
  check(!started.error && bench, "the second machine starts while Rhee has a run open: " + started.error);
  check(bench.project_id === BENCH.project_id && bench.device_id === BENCH.device_id, "the run belongs to the machine that was named");
  check(bench.progress.probes.map((p: any) => p.key).join() === benchKeys.join(), "its probes are its own controller's sensors, none of Rhee's");
  check(started.run.system === "4 Pot Testbed" && started.run.pulse.single === 7 && bench.progress.rule===2 && bench.progress.readerProtocol===1, "the phone is told which system and its pulse lengths");

  await until(() => bench.progress.phase === "pulse", 40, bench);
  check(piCalls.length === 8 && piCalls.every((c) => c.host === "pi2.test" && c.auth === basic("bench", "bench-pass") && benchKeys.includes(c.key)), "every read went to the second machine's reader with its own credentials");
  await tick(bench);
  check(bench.progress.phase === "receipt" && rpcBodies.length === 1 && rpcBodies[0].run_id === bench.id && rpcBodies[0].expected_valve === "0x20:1", "the pulse is asked for this machine's own valve route: " + JSON.stringify(rpcBodies));
  confirmTimed(7);
  await tick(bench);
  level["Q1:2"] += 40;
  skew += 61000;
  await until(() => bench.status === "review", 40, bench);
  const m = bench.progress.matches[0];
  check(m?.pot === 1 && m.sensorKey === "Q1:2" && m.valveKey === "0x20:1", "the match pairs this machine's probe with this machine's valve: " + JSON.stringify(bench.progress.matches));

  check(JSON.stringify(run) === rheeBefore && JSON.stringify(keys.map((k) => asked[k])) === rheeAsked, "Rhee's run and probes were not touched");
  const benchSeen = await act({ action: "status", projectId: BENCH.project_id }), rheeSeen = await act({ action: "status" });
  check(benchSeen.run?.id === bench.id && rheeSeen.run?.id === RUN && rheeSeen.run.system === "Rhee", "each system reports only its own run; a portal that names no system still means Rhee");
  // A run id from one machine cannot be driven through another machine's door.
  const crossed = await act({ action: "stop", id: RUN, projectId: BENCH.project_id });
  check(crossed.error === "This run has ended." && run.status === "running" && JSON.stringify(run) === rheeBefore, "Rhee's run cannot be stopped as if it were the testbed's");
});

Deno.test("a single-pot test accepts lower and uppercase addresses and uses seven seconds on both machines", options, async () => {
  twoMachines();
  others = [{ id: "33333333-3333-4333-8333-333333333333", ...BENCH, owner_id: "owner", status: "review", worker_version: 2, revision: 0, dispatch_token: null, lease_until: null, updated_at: new Date().toISOString(), setup: benchSetup([1]),
    progress: { evidence: {}, phase: "review", potIndex: 0, pass: 0, cursor: 0, probes: [], candidates: [], baseline: {}, after: {}, matches: [], missing: [1], coefficients: curve, message: "", command: "", pulseAt: 0 } }];
  const bench = others[0];
  const started = await act({ action: "single", id: bench.id, projectId: BENCH.project_id, pot: 1 });
  check(!started.error && bench.status === "running", "single-pot test starts: " + started.error);
  check(rpcBodies.at(-1).eligible_probes.map((p: any) => p.key).join() === benchKeys.join(), "a machine without the uppercase rule follows its own numbered addresses");
  const seen = (await act({ action: "status", id: bench.id, projectId: BENCH.project_id, detail: true })).run;
  check(seen.trace.single === true && seen.trace.seconds === 7, "the trace records the shared seven-second test");
  // Lowercase probes are eligible on either machine.
  Object.assign(run, { status: "review" });
  Object.assign(run.progress, { phase: "review", missing: [1] });
  inventoryKeys = [...keys, "B1:a", "B1:b"];
  await act({ action: "single", pot: 1 });
  check(rpcBodies.at(-1).run_id === RUN && rpcBodies.at(-1).eligible_probes.map((p: any) => p.key).join() === inventoryKeys.join(), "lowercase and uppercase probes are eligible: " + JSON.stringify(rpcBodies.at(-1)));
});

Deno.test("a machine with calibration off says why and cannot start, read a probe or pulse", options, async () => {
  twoMachines();
  const walker = { project_id: "33333333-3333-4333-8333-333333333331", device_id: "balena:a1c4ace2b367fbee8521f1aff6a6329b" };
  machineRows.push({ ...walker, label: "Walker Pi", calibration_enabled: false, disabled_reason: "Walker Pi records sensors only.", pulse_seconds: 3, single_pulse_seconds: 10, protected_pots: [] });
  const info = await act({ action: "machine", projectId: walker.project_id });
  check(info.machine?.label === "Walker Pi" && info.machine.calibration === false && info.machine.reason === "Walker Pi records sensors only." && info.machine.singleProbe === false, "the portal is told calibration is off and why: " + JSON.stringify(info));
  check(!("reader" in info.machine) && !JSON.stringify(info).includes("bench-pass"), "no credential leaves the worker");
  const status = await act({ action: "status", projectId: walker.project_id });
  check(status.run === null && !status.error, "status is simply empty");
  const started = await act({ action: "start", version: 2, projectId: walker.project_id, setup: benchSetup([1]) });
  check(started.error === "Walker Pi records sensors only." && others.length === 0, "start is refused with the reason: " + JSON.stringify(started));
  check(piCalls.length === 0 && rpcBodies.length === 0 && !commands.length, "nothing was read and nothing was queued");
  // A project nobody registered has no calibration and no errors on its home tile.
  const stranger = "55555555-5555-4555-8555-555555555555";
  check((await act({ action: "machine", projectId: stranger })).machine === null && (await act({ action: "status", projectId: stranger })).run === null, "an unregistered system shows nothing");
  check((await act({ action: "start", version: 2, projectId: stranger, setup: benchSetup([1]) })).error === "Calibration is not set up on this system yet.", "and cannot start");
  check((await act({ action: "status", projectId: "not-a-project" })).error === "Choose a system.", "a malformed system id is refused");
});

Deno.test("a paired idle sensor stays on the graph and is excluded from single-pot matching", options, async () => {
  reset([1]);
  run.status = "review";
  pairingRows = [{ name: "Zone1-Pot30", Sensor: { boardSerialId: "B1", address: "A" }, Valve: { relayAddress: "0x24", address: "30" } }];
  const graph = await act({ action: "graph" });
  check(graph.keys.includes("B1:A"), "idle pairing is visible in Traces");
  const result = await act({ action: "single", pot: 1 });
  check(!result.error, "single-pot trial started: " + result.error);
  const selected = rpcBodies.at(-1).eligible_probes;
  check(selected.length > 0 && !selected.some((probe: {key:string}) => probe.key === "B1:A"), "existing pairings stay out of matching");
});

Deno.test("a registered machine without its own reader refuses AutoPair before saving a run", options, async () => {
  twoMachines();
  Object.assign(machineRows[1], { reader_secret: null });
  const result = await act({ action: "start", version: 2, projectId: BENCH.project_id, setup: benchSetup([1]) });
  check(result.error?.includes("needs a probe reader"), "explain the missing reader");
  const shown = (await act({ action:"readiness", projectId:BENCH.project_id })).readiness;
  check(!shown.ready && shown.reasons.includes(result.error), "the button explains the same hold as Start");
  check(others.length === 0 && commands.length === 0 && piCalls.length === 0, "no run or hardware action");
});

Deno.test("AutoPair start is refused for a pot a running study holds, and the refusal names that study", options, async () => {
  twoMachines();
  // On the testbed, pot 1 belongs to a running study. Rhee's studies are not the testbed's.
  experimentRows = [
    { ...BENCH, id: "bench-study", name: "Four-Pot Testbed", status: "active", current_revision_id: "b1" },
    { ...RHEE, id: "rhee-study", name: "Calibration Test", status: "published_sensing", current_revision_id: "r1" },
  ];
  assignmentRows = [
    { ...BENCH, experiment_id: "bench-study", revision_id: "b1", pairing_name: "Sensor One", sensor_key_snapshot: "Q1:1", valve_key_snapshot: "0x20:1", pot_number: 1 },
    { ...RHEE, experiment_id: "rhee-study", revision_id: "r1", pairing_name: "Zone1-Pot02", sensor_key_snapshot: "B1:B", valve_key_snapshot: "0x24:2", pot_number: 2 },
  ];
  const held = await act({ action: "start", version: 2, projectId: BENCH.project_id, setup: benchSetup([1]) });
  check(held.error === "Pot 1 is in use by Four-Pot Testbed.", "the lock names the local study: " + JSON.stringify(held));
  check(others.length === 0 && commands.length === 0 && piCalls.length === 0 && rpcBodies.length === 0, "no run was saved, nothing was read and no valve was asked for");
  // Pot 2 is held on Rhee only. The testbed's own pot 2 is free.
  const free = await act({ action: "start", version: 2, projectId: BENCH.project_id, setup: benchSetup([2]) });
  check(!free.error && others.length === 1, "another machine's study does not lock this machine's pot: " + free.error);
});

Deno.test("access is checked against the system that was named", options, async () => {
  twoMachines();
  accessRows = [{ project_id: RHEE.project_id, role: "researcher" }];
  const denied = await act({ action: "status", projectId: BENCH.project_id });
  check(denied.error === "Access to this system is required.", "a Rhee member is not a testbed member: " + JSON.stringify(denied));
  check((await act({ action: "machine", projectId: BENCH.project_id })).error === "Access to this system is required.", "nor may they read its map");
  check((await act({ action: "status" })).run?.id === RUN, "their own system still answers");
});

Deno.test("switching calibration off flags that machine's pots before the valve; the other machine keeps going", options, async () => {
  twoMachines();
  await act({ action: "start", version: 2, projectId: BENCH.project_id, setup: benchSetup([1]) });
  const bench = others[0];
  await until(() => bench.progress.phase === "pulse", 40, bench);
  Object.assign(machineRows[1], { calibration_enabled: false, disabled_reason: "Testbed is being rewired." });
  await tick(bench);
  check(bench.status === "review" && bench.progress.missing.join() === "1" && bench.progress.evidence[1].reason === "Testbed is being rewired" &&
    rpcBodies.length === 0 && !commands.length, "the pot is flagged with the reason and no pulse: " + bench.progress.message);
  await until(() => run.progress.phase === "pulse");
  check(run.status === "running", "Rhee carried on to its own baseline");
});

Deno.test("AutoPair is ready only when the machine is unlocked and every relay board answers, on any machine", options, async () => {
  twoMachines();
  const ready = (await act({ action: "readiness", projectId: BENCH.project_id })).readiness;
  check(ready.ready && ready.reasons.length === 0, "a healthy testbed is ready: " + JSON.stringify(ready));
  piStatus = { ...healthyStatus(), valve_lock: { checked: true, locked: true, reason: "valve watchdog: lease overrun" } };
  const locked = (await act({ action: "readiness", projectId: BENCH.project_id })).readiness;
  check(!locked.ready && /Valves closing on 4 Pot Testbed: valve watchdog: lease overrun/.test(locked.reasons[0]), "the lock and its reason are shown: " + JSON.stringify(locked));
  const refused = await act({ action: "start", version: 2, projectId: BENCH.project_id, setup: benchSetup([1]) });
  check(refused.error && /Valves closing/.test(refused.error) && !others.length && rpcBodies.length === 0, "and starting is refused before any pulse: " + JSON.stringify(refused));
  piStatus = { ...healthyStatus(), sensor_boards_dark: ["D30GQN2Q"] };
  // A sensor adapter that is not answering stops its own pots, never the machine.
  const dark = (await act({ action: "readiness", projectId: BENCH.project_id })).readiness;
  check(dark.ready && dark.reasons.length === 0 && dark.darkAdapters.join() === "D30GQN2Q", "a dark sensor adapter is named and the machine stays ready: " + JSON.stringify(dark));
  piStatus = { valve_lock: undefined } as Record<string, unknown>;
  const unknown = (await act({ action: "readiness" })).readiness;
  check(!unknown.ready && /needs the current controller release/.test(unknown.reasons[0]), "a controller that cannot say is never called ready");
});

Deno.test("on the GPIO-relay testbed a tripped or unread relay lock refuses Start even with the watchdog clear", options, async () => {
  twoMachines();
  const start = () => act({ action: "start", version: 2, projectId: BENCH.project_id, setup: benchSetup([1]) });
  // Health's report when the relay agent has locked itself but the main watchdog has not tripped.
  piStatus = { ...healthyStatus(), valve_lock: { checked: true, locked: true, reason: "GPIO relay lock: tripped" } };
  const tripped = await start();
  check(/Valves closing on 4 Pot Testbed: GPIO relay lock: tripped/.test(tripped.error ?? "") && !others.length && rpcBodies.length === 0, "a tripped relay refuses before any pulse: " + JSON.stringify(tripped));
  piStatus = { ...healthyStatus(), valve_lock: { checked: false, locked: false, reason: "the GPIO relay agent did not answer" } };
  const unread = await start();
  check(/could not check its valves: the GPIO relay agent did not answer/.test(unread.error ?? "") && !others.length && rpcBodies.length === 0, "an unread relay refuses too: " + JSON.stringify(unread));
  piStatus = { ...healthyStatus(), valve_lock: { pulse_timing: 1, checked: true, locked: false, reason: null } };
  const clear = await start();
  check(!clear.error && others.length === 1 && others[0].project_id === BENCH.project_id, "a relay checked clear may start: " + clear.error);
});

Deno.test("Rhee's saved record reproduces its map and protections", options, async () => {
  twoMachines();
  const shown = (await act({ action: "machine" })).machine;
  check(shown.label === "Rhee" && shown.calibration && shown.map.length === 100, "Rhee is the default system with its 100-pot map");
  check(shown.map[64].status === "protected" && shown.map[62].status === "unresolved" && shown.map[0].relayAddress === 36 && shown.map[0].channel === 1, "Pan's pots stay protected and pot 63 unresolved");
  check(shown.pulseSeconds === 7 && shown.singlePulseSeconds === 7 && shown.defaultCurve === "matts greenhouse pots", "Rhee's pulse lengths and curve are unchanged");
});

// ---- Saved Autopair runs: a finished run reopens as a record and nothing can change it ----
const sevenProbes = ["D30GQN2D:A", "D30GQN2D:B", "D30GQN2D:C", "D30GQN2D:D", "D30GQN2D:E", "D30GQN2D:F", "D30GQN2D:G"];
// Rhee's December 1 run as it was left: closed, pots 1–7 matched to D30GQN2D:A–G.
function closedSevenMatches() {
  reset([1, 2, 3, 4, 5, 6, 7], sevenProbes);
  Object.assign(run, { status: "closed", updated_at: "2026-12-02T03:41:00.000Z" });
  Object.assign(run.progress, {
    phase: "review",
    lastPot: 7,
    message: "Seven pots matched.",
    matches: sevenProbes.map((sensorKey, n) => ({ pot: n + 1, name: "Calibration-Pot" + (n + 1), sensorKey, valveKey: "0x24:" + (n + 1), delta: n === 5 ? 9.09 : 4 + n })),
    evidence: Object.fromEntries(sevenProbes.map((key, n) => [n + 1, { rises: [{ key, delta: 4 + n, rawDelta: 30 }], reason: "Clear rise" }])),
  });
  traceRows = [1, 6].map((pot) => ({ run_id: RUN, pot, saved_at: "2026-12-02T03:00:0" + pot + "Z", trace: { pot, seconds: 10, single: true, command: "c" + pot, before: {}, after: {}, queuedAt: 1 } }));
}

Deno.test("a closed run reopens as a read-only record with its seven matches and saved traces", options, async () => {
  closedSevenMatches();
  check((await act({ action: "status", detail: true })).run === null, "a closed run is still not the open run");
  const record = (await act({ action: "record" })).run;
  check(record?.id === RUN && record.status === "closed" && record.readOnly === true, "the record opens: " + JSON.stringify(record)?.slice(0, 200));
  check(record.matches.length === 7 && record.matches[5].pot === 6 && record.matches[5].sensorKey === "D30GQN2D:F" && record.matches[5].delta === 9.09, "all seven saved matches, pot 6 with its rise");
  check(record.owner === false && record.canClose === false && record.trace === undefined && record.scan === undefined, "no control is offered, even to the operator who ran it");
  check(record.closedAt === "2026-12-02T03:41:00.000Z" && JSON.stringify(record.tracedPots) === "[1,6]", "when it closed and which pots have saved traces");
  check(record.projectId === RHEE.project_id && record.deviceId === RHEE.device_id, "the record names its own system");
  const saved = await act({ action: "trace", pot: 6 });
  check(saved.trace?.pot === 6 && saved.trace.command === "c6", "a saved trace reads back: " + JSON.stringify(saved));
  check((await act({ action: "trace", pot: 9 })).error === "This pot is unavailable in the current setup.", "a pot outside the run has no trace");
  check(piCalls.length === 0 && commands.length === 0 && rpcCalls === 0, "reading a record touches no probe and no valve");
});

Deno.test("a closed run cannot be started, pulsed, stopped or changed", options, async () => {
  closedSevenMatches();
  const before = JSON.stringify(run);
  for (const action of ["stop", "close", "series", "retry", "single", "monitor", "mark", "coverage", "apply"]) {
    const result = await act({ action, pot: 1, board: "D30GQN2D", text: "note" });
    check(result.error === "This run has ended." && !result.run, action + " is refused: " + JSON.stringify(result));
  }
  check((await act({ action: "tick" })).run === null, "a tick finds no open run");
  check((await act({ action: "graph" })).error === "Calibration setup unavailable.", "the live graph stays with open runs");
  run.dispatch_token = crypto.randomUUID();
  const worker = await handler(new Request("http://fn/rhee-discovery", { method: "POST", headers: { "x-rhee-ticket": run.dispatch_token }, body: JSON.stringify({ action: "dispatch", id: RUN }) }));
  check(worker.status === 401, "the worker cannot pick a closed run up");
  await worker.body?.cancel();
  run.dispatch_token = null;
  check(JSON.stringify(run) === before, "the saved run is byte for byte what it was");
  check(piCalls.length === 0 && commands.length === 0 && rpcCalls === 0 && rpcBodies.length === 0, "no probe read, no command, no pulse");
});

Deno.test("a saved record is read with the same access as an open run, on its own system only", options, async () => {
  twoMachines();
  Object.assign(run, { status: "closed" });
  traceRows = [{ run_id: RUN, pot: 1, saved_at: "2026-12-02T03:00:00Z", trace: { pot: 1, command: "c1", before: {}, after: {}, queuedAt: 1 } }];
  accessRows = [{ project_id: BENCH.project_id, role: "researcher" }];
  check((await act({ action: "record" })).error === "Access to this system is required.", "no Rhee access, no Rhee record");
  const elsewhere = await act({ action: "record", projectId: BENCH.project_id });
  check(elsewhere.run === null && !elsewhere.error, "Rhee's run is not found under the testbed: " + JSON.stringify(elsewhere));
  check((await act({ action: "trace", pot: 1, projectId: BENCH.project_id })).error === "This pot is unavailable in the current setup.", "nor are its traces");
  accessRows = [{ project_id: RHEE.project_id, role: "viewer" }];
  const viewer = (await act({ action: "record" })).run;
  check(viewer?.id === RUN && viewer.readOnly === true, "a viewer reads the record, as a viewer reads an open run's status");
  check((await act({ action: "record", id: "not-a-run" })).run === null, "a malformed id finds nothing");
  check((await act({ action: "record", id: crypto.randomUUID() })).run === null, "an unknown id finds nothing");
});

Deno.test("record on an open run answers as status does and leaves it running", options, async () => {
  reset([1]);
  const open = (await act({ action: "record" })).run;
  check(open?.id === RUN && open.status === "running" && open.readOnly === undefined && open.owner === true, "the open run is not turned into a record");
});

const operate = async (body: Record<string, unknown>) =>
  await (await handler(new Request("http://fn/rhee-discovery", {
    method: "POST", headers: { Authorization: "Bearer user" }, body: JSON.stringify({ id: RUN, projectId: RHEE.project_id, ...body }),
  }))).json();
const pair = (name: string, key: string, channel: number) => ({
  name, Sensor: { boardSerialId: key.split(":")[0], address: key.split(":")[1] }, Valve: { relayAddress: "0x24", address: String(channel) },
});
// One pot: baseline, one pulse, then `rise` happens and the verdict is read.
async function trial(pot: number, rise: string | null) {
  // Fast machines can otherwise stamp two independent mock reads in
  // the same millisecond. Leave scripted stale-read fixtures untouched.
  if (reader === normal) reader = key => { skew++; return normal(key); };
  await until(() => run.progress.phase === "receipt");
  check(commands.at(-1)!.pot === pot, "the pulse went to pot " + pot);
  confirm();
  await tick();
  if (rise) level[rise] += 40;
  skew += 61000;
  const before = commands.length;
  await until(() => run.status !== "running" || !!run.progress.evidence[pot] && run.progress.lastPot === pot);
  check(commands.length === before, "no second pulse while pot " + pot + " was being judged");
}

Deno.test("a sequence opens the next valve only after a match, and a pause keeps the rest unwatered", options, async () => {
  reset([1, 2, 3]);
  run.progress.sequence = true;
  await trial(1, "B1:A");
  check(run.status === "running" && run.progress.matches.length === 1, "a match moves on");
  await trial(2, null);
  check(run.status === "review" && /Paused at pot 2/.test(run.progress.message), "no response pauses at that pot");
  check(commands.length === 2, "pot 3 was not watered");
  check(run.progress.missing.join() === "2,3", "pot 2 and the pots not reached stay on the list");
  await operate({ action: "retry", skip: [2] });
  check(run.status === "running" && run.setup.pots[run.progress.potIndex].pot === 3, "skip continues with pot 3");
  await trial(3, "B1:C");
  check(run.status === "review" && run.progress.missing.join() === "2", "pot 2 is still unresolved, never matched by elimination");
  check(commands.length === 3, "one pulse per tested pot");
});

Deno.test("a second rise on a reserved probe keeps its first match and pauses the new pot", options, async () => {
  reset([1, 2, 3]);
  run.progress.sequence = true;
  await trial(1, "B1:A");
  const saved = JSON.stringify(run.progress.matches[0]);
  const evidence = JSON.stringify(run.progress.evidence[1]);
  await trial(2, "B1:A");
  check(run.progress.matches.length === 1 && JSON.stringify(run.progress.matches[0]) === saved, "pot 1 keeps its original match");
  check(JSON.stringify(run.progress.evidence[1]) === evidence, "the earlier trial record is unchanged");
  check(run.status === "review" && run.progress.missing.join() === "2,3", "hold the new pot for review");
  check(run.progress.evidence[2].reason.includes("pot 1") && run.progress.evidence[2].rises[0].key === "B1:A", "record which reserved probe responded");
  await tick();
  check(commands.length === 2, "no automatic retry or third pulse after a conflict");
});

Deno.test("the rest time between waterings is waited out with a fresh baseline", options, async () => {
  reset([1, 2]);
  run.progress.sequence = true;
  rpcMode = "cooling";
  await until(() => rpcCalls > 0);
  check(run.status === "running" && run.progress.phase === "baseline", "it waits and does not pause");
  check(Object.keys(run.progress.baseline).length === 0, "the old baseline is dropped");
  check(commands.length === 0, "no water");
  rpcMode = "ok";
  await trial(1, "B1:A");
  check(run.progress.matches.length === 1, "it carries on and matches");
});

Deno.test("two sensors rising together pause the sequence", options, async () => {
  reset([1, 2]);
  run.progress.sequence = true;
  await until(() => run.progress.phase === "receipt");
  confirm();
  await tick();
  level["B1:A"] += 13;
  level["B1:B"] += 12;
  skew += 61000;
  await until(() => run.status !== "running");
  check(!run.progress.matches.length && commands.length === 1, "no match and no second valve");
});

Deno.test("other watering during a trial pauses the sequence", options, async () => {
  for (const kind of ["hold", "automatic", "pulse"]) {
    reset([1, 2]);
    run.progress.sequence = true;
    await until(() => run.progress.phase === "receipt");
    confirm();
    await tick();
    if (kind === "hold") holdRows = [{ id: "h" }];
    if (kind === "automatic") valveRows = [{ event_id: "v", valve_key: "0x24:9" }];
    if (kind === "pulse") commands.push({ client_request_id: "someone-else", pot: 9, command_type: "manual_water", requested_at: new Date(Date.now() + 1000).toISOString(), status: "succeeded" });
    level["B1:A"] += 13;
    skew += 61000;
    await until(() => run.status !== "running");
    check(/Other watering overlapped/.test(run.progress.message) && !run.progress.matches.length, kind + " holds the verdict");
  }
});

Deno.test("a retest confirms saved pairings, finds the missing one, and flags a wrong one", options, async () => {
  reset([1, 2, 3]);
  run.progress.sequence = true;
  run.setup.retest = true;
  // Pot 1 is paired. Pot 2 is unpaired, but its usual name is already on pot 4's outlet (the pot 96 case).
  // Pot 3 is paired to the wrong sensor.
  pairingRows = [pair("Zone1-Pot01", "B1:A", 1), pair("Zone1-Pot02", "B1:D", 4), pair("Zone1-Pot03", "B1:E", 3)];
  await trial(1, "B1:A");
  check(run.progress.matches[0].installed === true && run.progress.matches[0].name === "Zone1-Pot01", "saved pairing confirmed");
  await trial(2, "B1:B");
  check(run.progress.matches[1].sensorKey === "B1:B" && !run.progress.matches[1].installed, "the unpaired pot is found despite the old name");
  await trial(3, "B1:C");
  check(run.status === "review" && run.progress.evidence[3].reason === "Saved sensor is B1:E but B1:C responded", "disagreement is held, not changed");
  run.progress.missing = [];
  run.setup.pots.pop();
  await operate({ action: "apply" });
  check(/Zone1-Pot02 is already used for another outlet/.test(run.progress.message) && commands.length === 3, "installing never overwrites the other outlet's name");
});

Deno.test("a retest never matches a sensor that belongs to another pot", options, async () => {
  reset([1]);
  run.progress.sequence = true;
  run.setup.retest = true;
  pairingRows = [pair("Zone1-Pot04", "B1:D", 4)];
  await trial(1, "B1:D");
  check(run.status === "review" && !run.progress.matches.length && /already has a controller route/.test(run.progress.evidence[1].reason), "held for review");
});

Deno.test("a fully confirmed retest is ready with no controller change", options, async () => {
  reset([1]);
  run.progress.sequence = true;
  run.setup.retest = true;
  pairingRows = [pair("Zone1-Pot01", "B1:A", 1)];
  await trial(1, "B1:A");
  await until(() => run.status === "review");
  await operate({ action: "apply" });
  check(run.status === "ready" && commands.length === 1, "nothing to install");
});

Deno.test("a paired pot still needs the retest choice before it can be watered", options, async () => {
  reset([1]);machineRows=[rheeRecord];
  run.status = "closed";
  pairingRows = [pair("Zone1-Pot01", "B1:A", 1)];
  const setup = { name: "x", mode: "calibration", curve: "curve", pots: [{ pot: 1, group: "g", target: null }] };
  const refused = await operate({ action: "start", version: 2, setup });
  check(/already has a controller pairing/.test(refused.error), "refused without it");
  const started = await operate({ action: "start", version: 2, setup: { ...setup, retest: true } });
  check(started.run?.status === "running", "accepted with it");
});

// ---------------------------------------------------------------- any number of pots
// A whole run at the pace measured on Rhee on December 1: 4.9 s a read, about 7 minutes a pass over 85 sensors.
type Plant = {
  handsOff?: boolean;
  pots: number; sensors: number; pulseSeconds?:number; readMs?: number; tauMs?: number; rise?: number;
  wrong?: Record<number, string | null>; bad?: (key: string, n: number, at: number) => boolean;
  offline?: (at: number) => boolean; gap?: (pot: number) => number; maxTicks?: number;
};
async function wholeRun(p: Plant) {
  twoMachines();
  const list = Array.from({ length: p.sensors }, (_, n) => "Q" + (1 + Math.floor(n / 60)) + ":" + n);
  benchKeys = list;
  benchOutlets = p.pots;
  for (const k of list) asked[k] = 0;
  machineRows = [rheeRecord, { ...benchRecord(), pulse_seconds: p.pulseSeconds??7, single_pulse_seconds:p.pulseSeconds??7 }];
  const wet: Record<string, number> = {}; // when water reached each sensor
  const begun = Date.now();
  online = () => !p.offline?.(Date.now() - begun);
  // Pot n's true sensor is deliberately not in pot order.
  const truth = (pot: number) => list[(pot * 37 + 5) % p.sensors];
  reader = (key, n) => {
    skew += p.readMs ?? 4900;
    if (p.bad?.(key, n, Date.now() - begun)) return json({ error: "The probe returned no valid reading." }, 503);
    const i = list.indexOf(key), since = wet[key] ? Date.now() - wet[key] : -1;
    const up = since < 0 ? 0 : (p.rise ?? 130) * (1 - Math.exp(-since / (p.tauMs ?? 300000)));
    return json({ sensorKey: key, rawValue: 1800 + i + up + Math.sin(n * 2.3 + i), capturedAt: new Date().toISOString() });
  };
  const call = async (body: Record<string, unknown>) => await (await handler(new Request("http://fn/rhee-discovery", {
    method: "POST", headers: { Authorization: "Bearer user" },
    body: JSON.stringify({ projectId: BENCH.project_id, deviceId: BENCH.device_id, ...body }),
  }))).json();
  const setup = benchSetup(Array.from({ length: p.pots }, (_, n) => n + 1));
  const started = await call({action:"start", version:2, setup, ...(p.handsOff ? {
    handsOff:true, intent:{draft:{name:setup.name, mode:setup.mode, assignments:[], questions:[]}}
  } : {})});
  if (!started.run) throw Error("did not start: " + started.error);
  const target = others.at(-1)!;
  if(p.pulseSeconds)target.progress.timing=1;
  let ticks = 0, largest = 0;
  const drive = async () => {
    for (; target.status === "running" && ticks < (p.maxTicks ?? 60000); ticks++) {
      skew += 5000; // the scheduler looks every 5 seconds
      const pot = commands.at(-1)?.pot;
      if (target.progress.phase === "receipt" && commands.at(-1)!.status === "queued") {
        const reached = p.wrong && pot in p.wrong ? p.wrong[pot] : truth(pot);
        if (reached) wet[reached] = Date.now();
        confirmTimed(p.pulseSeconds??7);
        Object.assign(commands.at(-1)!, { completed_at: new Date().toISOString() });
        skew += p.gap?.(pot) ?? 0;
      }
      await tick(target);
      largest = Math.max(largest, JSON.stringify(target.progress).length);
    }
    return { ticks, right: target.progress.matches.filter((m: any) => m.sensorKey === truth(m.pot)).length,
      wrongMatches: target.progress.matches.filter((m: any) => m.sensorKey !== truth(m.pot)).length,
      pulses: commands.length, minutes: Math.round((Date.now() - begun) / 60000), kb: Math.round(largest / 1024), status: target.status, message: target.progress.message };
  };
  return { target, drive, call, truth, list };
}

Deno.test("every run size matches each pot to its own sensor with one seven-second pulse per pot", options, async () => {
  for (const plant of [{ pots: 1, sensors: 1 }, { pots: 4, sensors: 12 }, { pots: 10, sensors: 85 }, { pots: 24, sensors: 120 }]) {
    const w = await wholeRun(plant), out = await w.drive();
    check(out.status === "review" && out.right === plant.pots && !out.wrongMatches && out.pulses === plant.pots, plant.pots + " pots: " + JSON.stringify(out));
  }
});
Deno.test("the same run gives the same matches every time", options, async () => {
  const seen = new Set<string>();
  for (let n = 0; n < 3; n++) {
    const w = await wholeRun({ pots: 6, sensors: 40 });
    await w.drive();
    seen.add(w.target.progress.matches.map((m: any) => m.pot + m.sensorKey).join());
  }
  check(seen.size === 1 && [...seen][0].split(",").length === 6, "identical results");
});
Deno.test("slow soil, short outages and a sensor that misses a reading all finish with every pot matched", options, async () => {
  for (const extra of [
    { tauMs: 900000 },
    { bad: (_: string, n: number) => n > 1 && n % 13 === 0 },
    { offline: (t: number) => t > 40 * 60000 && t < 45 * 60000 },
    { gap: (pot: number) => pot === 3 ? 240000 : 0 },
  ] as Partial<Plant>[]) {
    const w = await wholeRun({ pots: 6, sensors: 85, ...extra }), out = await w.drive();
    check(out.status === "review" && out.right === 6 && out.pulses === 6 && !out.wrongMatches, JSON.stringify(out));
  }
});
Deno.test("a long controller outage ends the run with the remaining pots flagged and no other valve opened", options, async () => {
  const w = await wholeRun({ pots: 4, sensors: 40, offline: (t) => t > 12 * 60000 }), out = await w.drive();
  const pulses = out.pulses;
  const g = w.target.progress, left = g.missing as number[];
  check(out.status === "review" && pulses <= 2 && !out.wrongMatches && g.matches.length + left.length === 4 &&
    left.length >= 2 && /has not reported recently/.test(g.evidence[left.at(-1)!].reason), JSON.stringify(out) + JSON.stringify(g.evidence));
});
Deno.test("a miss holds unsettled observations but independent repeat winners are reviewable", options, async () => {
  const none = await wholeRun({ pots: 4, sensors: 40, wrong: { 2: null } }), a = await none.drive();
  const held = (trial: typeof none) => [3,4].every(p =>
    trial.target.progress.pending[p].match.sensorKey === trial.truth(p) &&
    trial.target.progress.pending[p].sources.join() === "2");
  check(a.status === "review" && a.pulses === 4 && a.right === 1 && !a.wrongMatches &&
    none.target.progress.missing.join() === "2,3,4" && held(none), "no response: " + JSON.stringify(a));
  const w = await wholeRun({ pots: 4, sensors: 40, tauMs: 60000 });
  const shared = await wholeRun({ pots: 4, sensors: 40, tauMs: 60000, wrong: { 2: w.truth(1) } }), b = await shared.drive();
  check(b.status === "review" && b.pulses === 4 && b.right === 3 && !b.wrongMatches &&
    shared.target.progress.missing.join() === "2" &&
    [3,4].every(p => shared.target.progress.evidence[p].isolated && shared.target.progress.evidence[p].adaptive.review), "another pot's sensor: " + JSON.stringify(b));
});
Deno.test("a sensor that drops out is left out before water and the run finishes without it", options, async () => {
  const w = await wholeRun({ pots: 4, sensors: 40, bad: (k, n) => k === "Q1:3" && n > 1 }), out = await w.drive();
  check(out.status === "review" && out.right === 4 && out.pulses === 4 && !out.wrongMatches, JSON.stringify(out));
  const status = await w.call({ action: "status" });
  check(status.run.leftOut.join() === "Q1:3", "the screen is told which sensor was left out");
});
Deno.test("unrelated experiment watering is isolated, overlapping water leaves the source unresolved", options, async () => {
  for (const own of [true, false]) {
    const w = await wholeRun({ pots: 3, sensors: 24 });
    benchOutlets = 12;
    experimentRows = [{ id: "e", name: "Study", status: "active", current_revision_id: "r", project_id: BENCH.project_id }];
    assignmentRows = [{ experiment_id: "e", revision_id: "r", pairing_name: "Study pot", sensor_key_snapshot: "ZZ:1", valve_key_snapshot: "0x20:9", pot_number: 9, project_id: BENCH.project_id }];
    let added = false;
    const inner = reader;
    reader = (key, n) => {
      if (!added && w.target.progress.phase === "observe") {
        added = true;
        commands.unshift({ client_request_id: "other", pot: 9, command_type: "manual_water", status: "succeeded", requested_at: new Date().toISOString(), payload: { valve_keys: [own ? "0x20:9" : "0x20:8"] } });
      }
      return inner(key, n);
    };
    const out = await w.drive();
    const g = w.target.progress;
    check(added && out.status === "review" && !out.wrongMatches && (own ? out.right === 3 :
      out.right === 0 && g.missing.join() === "1,2,3" &&
      // The still-soaking first probe also rises by 0.106 points during pot 2.
      // Neither response may be installed, even if pot 1 is later identified.
      g.evidence[2].reason === "Multiple probes rose" && !g.pending[2] &&
      g.pending[3].match.sensorKey === w.truth(3) && g.pending[3].sources.join() === "1,2" &&
      g.evidence[1].reason === "Other watering overlapped this trial"), own + JSON.stringify(out));
  }
});
Deno.test("more than 19 matches install in batches from one approval", options, async () => {
  const w = await wholeRun({ pots: 24, sensors: 30 });
  await w.drive();
  const batches: any[] = [];
  install = (b) => {
    batches.push(b);
    check(b.commands.length > 0 && b.commands.every((c: any) =>
      c.command_type === "create_pairing" && c.payload.live_study === true &&
      c.payload.disable_watering === true && c.payload.calibration_name === "curve"),
      "no controller stop or study target change during installation");
    check(w.target.status === "review" && w.target.revision === b.expected_revision && Date.parse(w.target.lease_until) > Date.now(), "the database's own rules for a batch hold");
    const made = b.commands.filter((c: any) => c.command_type === "create_pairing").map((c: any) => c.payload);
    benchPairings.push(...made.map((c: any) => ({ name: c.name, Sensor: { boardSerialId: c.sensor_key.split(":")[0], address: c.sensor_key.split(":")[1] }, Valve: { relayAddress: c.valve_key.split(":")[0], address: c.valve_key.split(":")[1] }, Calibration: { name: "curve" } })));
    commands.push({ batch_id: b.batch_id, status: "succeeded", completed_at: new Date().toISOString() });
    Object.assign(w.target, { status: "applying", revision: w.target.revision + 1, lease_until: null });
    w.target.progress.batch = b.batch_id;
  };
  try {
    const asked = await w.call({ action: "apply", id: w.target.id });
    check(!asked.error, "install starts: " + asked.error + " revision " + w.target.revision + " lease " + w.target.lease_until);
    for (let n = 0; n < 6 && w.target.status !== "ready"; n++) await tick(w.target);
  } finally { install = null; }
  check(w.target.status === "ready" && batches.length === 2 && benchPairings.length === 24, batches.length + " batches, " + benchPairings.length + " pairings " + w.target.progress.message);
});

Deno.test("a pot whose name is on another pot's valve is never reported as saved", options, async () => {
  const w = await wholeRun({ pots: 2, sensors: 6 });
  const result = await w.drive();
  check(result.right === 2 && !result.wrongMatches, JSON.stringify(result));
  const [first, second] = w.target.progress.matches;
  // Pot 2's valve carries pot 1's name, as Zone4-Pot96 does on pot 97's valve.
  second.name = first.name;
  second.installed = true;
  benchPairings.push({ name: second.name, Sensor: { boardSerialId: second.sensorKey.split(":")[0], address: second.sensorKey.split(":")[1] }, Valve: { relayAddress: second.valveKey.split(":")[0], address: second.valveKey.split(":")[1] }, Calibration: { name: "curve" } });
  let installs = 0;
  install = () => { installs++; };
  let asked: any;
  try { asked = await w.call({ action: "apply", id: w.target.id }); } finally { install = null; }
  const said = String(asked.error ?? "") + " " + w.target.progress.message;
  check(w.target.status !== "ready", "not ready: " + said);
  check(/already used for another outlet/.test(said), "it says why: " + said);
  check(installs === 0, "nothing was sent to the controller");
});

// Drive the portal worker itself with an in-memory timed controller and SDI reader.
// The optional input is read on disk, never sent to a controller or committed to source.
Deno.test("seven-second runs arm before opening, wait a minute after closure, and advance only after a fresh fleet recheck", options, async()=>{
  reset([1,2,3,4,5,6]); run.progress.sequence=true; run.progress.timing=1;
  machineRows[0].pulse_seconds=7;
  const file=Deno.env.get("AUTOPAIR_FIELD_TRIALS");
  const archive=file?JSON.parse(await Deno.readTextFile(file)):null;
  const delays:number[]=archive?.map((r:any)=>r.accepted_match.seconds_from_open*1000)??[22000,17000,20000,23000,18000,21000];
  const rises:number[]=archive?.map((r:any)=>r.accepted_match.delta_vwc_points)??[1,.8,.35,3,4,2];
  const physical=[keys[4],keys[1],keys[5],keys[2],keys[0],keys[3]];
  const levels=Object.fromEntries(keys.map(k=>[k,1800]));
  let wetAt=Infinity,wetKey="",delta=0;
  reader=k=>{
    skew+=10;
    const raw=levels[k]+(k===wetKey&&Date.now()>=wetAt?delta:0);
    return json({sensorKey:k,rawValue:raw,capturedAt:new Date().toISOString()});
  };
  for(let ix=0;ix<6;ix++) {
    await until(()=>run.progress.phase==="pulse",100);
    const oldReads=piCalls.length;
    await tick();
    check(commands.length===ix+1 && run.progress.openingWatch?.command===run.progress.command && piCalls.length>oldReads,"armed in the pulse dispatch");
    const command=commands.at(-1)!;
    confirmTimed(7);
    const pulse = command.result.pulses[0], open = Date.parse(pulse.outputTiming.onAt);
    wetAt=open+delays[ix];wetKey=physical[ix];
    const base=levels[wetKey],slope=2*.00004*base-.1289;
    delta=(-slope+Math.sqrt(slope*slope+4*.00004*rises[ix]))/(2*.00004);
    await tick();
    const due=run.progress.openingWatch.due;
    check(due-Date.parse(pulse.closedAt)===60000 && pulse.outputTiming.offConfirmedMs===7000 &&
      command.result.durationSeconds===7,"one minute after real closure");
    for(const elapsed of [12000,21000,27000,46000,55000,60000]) {
      skew+=Math.max(0,open+elapsed-Date.now()); await tick();
      check(run.progress.phase==="observe" && run.progress.matches.length===ix && commands.length===ix+1,"never advances before due");
    }
    const seen=await act({action:"status",detail:true});
    check(seen.run.trace.after[wetKey]?.length && seen.run.recheckAt===due,"early data is in the existing portal trace before recheck");
    await until(()=>run.progress.matches.length===ix+1 || run.status==="review",100);
    check(run.progress.matches[ix]?.sensorKey===wetKey && run.progress.evidence[ix+1].firstRiseMs>=delays[ix],"measured match and real observation latency");
    check(commands.length===ix+1,"one physical command in mock per outlet");
    levels[wetKey]+=delta; wetAt=Infinity;
  }
  check(run.status==="review"&&run.progress.matches.length===6&&commands.length===6,"all six unique measurements finish");
});

// Opt-in scale test. Mock database, local clock and synthetic SDI reader only.
Deno.test({name:"100-pot Walker timing model",ignore:!Deno.env.get("AUTOPAIR_SCALE_TEST"),...options,fn:async()=>{
  const w=await wholeRun({pots:100,sensors:100,pulseSeconds:7,readMs:14863,tauMs:20000});
  const out=await w.drive();console.log("Walker scale model",JSON.stringify(out));
  check(out.right===100 && !out.wrongMatches && out.pulses===100 && out.status==="review","Scale result "+JSON.stringify(out));
}});

Deno.test("local sweeps run the two-pass rule, remove the matched key and hold on incomplete or ambiguous evidence",options,async()=>{
 for(const fault of ["none","missing","ambiguous","baseline missing","unavailable"]){
  reset([1,2]);Object.assign(run.progress,{rule:2,timing:1,sequence:true});machineRows[0].pulse_seconds=machineRows[0].single_pulse_seconds=7;
  const passes:{keys:string[];at:number;phase:string}[]=[];
  const jobs=new Map();sweepMock=({id,keys:kk,existing,stop})=>{
    if(fault==="unavailable")return json({},404);
    if(existing)return json(jobs.get(id));
    const phase=run.progress.phase, start=Date.now();skew+=10;
    const post=phase==="observe",second=commands.length===2;
    const missing=(fault==="missing"&&post||fault==="baseline missing"&&!post)?kk.slice(-1):[];
    const rows=kk.filter((k:string)=>!missing.includes(k)).map((key:string)=>({key,began:start,c:Date.now(),raw:level[key]+(post&&(key===(second?keys[1]:keys[0])||fault==="ambiguous"&&key===keys[1])?80:0)}));
    if((phase==="baseline"||phase==="observe"&&Date.now()>=(run.progress.openingWatch?.due??Infinity))&&!stop)passes.push({keys:kk,at:start,phase});jobs.set(id,{id,keys:kk,start,end:Date.now(),rows,missing});
    return json({id,keys:kk,start,end:null,rows:[],missing:[]});
  };
  for(let t=0;t<110&&run.status==="running";t++){
    skew+=5000;
    if(run.progress.phase==="receipt"&&commands.at(-1)?.status==="queued")confirmTimed(7);
    await tick();
  }
  check(run.status==="review",fault+" finished");
  if(fault==="none"){check(run.progress.matches.map((x:any)=>x.sensorKey).join()===keys.slice(0,2).join(),"two unique matches");
    check(passes.length===6&&passes.slice(4).every(p=>!p.keys.includes(keys[0])),"two pre sweeps, four post sweeps, never read assigned probe again")}
  else check(commands.length===(fault==="unavailable"||fault==="baseline missing"?0:1)&&run.progress.matches.length===0,"hold without repulse: "+fault);
 }
});

Deno.test("both reader protocols score blinded addresses from two baselines and two confirmations identically",options,async()=>{
  const original=[...curve];
  const scenarios=["threshold","relative","below","double","different","missing","early","retest","wrong-pair","baseline-missing","second-baseline-missing"];
  const seed=crypto.getRandomValues(new Uint32Array(1))[0];
  console.log("Blinded fleet test seed",seed);
  try {
    curve.splice(0,curve.length,0,0.001);
    for(const [n,scenario] of scenarios.entries())for(const transport of [1,2]){
      twoMachines();run.status="closed";
      const pot=1+(seed+n)%4;
      benchKeys=["LAB:a","LAB:A","LAB:0","LAB:x"];
      const winner=benchKeys[(seed+n)%benchKeys.length],other=benchKeys[(benchKeys.indexOf(winner)+1)%4];
      const retest=scenario==="retest"||scenario==="wrong-pair";
      if(retest)benchPairings=[{name:"Bench pot "+pot,Sensor:{boardSerialId:"LAB",address:scenario==="retest"?winner.split(":")[1]:other.split(":")[1]},Valve:{relayAddress:"0x20",address:String(pot)}}];
      Object.assign(machineRows[1],{label:"Lab "+seed,autopair_reader_version:transport});
      const call=async(body:any)=>await act({...body,projectId:BENCH.project_id});
      const {autoPairPolicy:policy}=await call({action:"machine"});
      check(policy.pulseSeconds===7&&policy.waitAfterCloseMs===60000&&policy.minRiseVwcPoints===.30&&policy.baselineSweeps===2&&policy.confirmationSweeps===2,"public policy");
      const started=await call({action:"start",version:2,setup:{...benchSetup([pot]),retest}});
      const t=others[0];check(started.run?.id===t?.id&&t.progress.rule===2&&t.progress.readerProtocol===transport,"one matcher independent of label and protocol");
      const raw=(key:string)=>{
        const g=t.progress;
        if(g.phase==="baseline")return g.pass===0?19960:20040;
        if(g.phase==="observe" && Date.now()>=(g.openingWatch?.due??Infinity)){
          const up=scenario==="double"?(key===winner||key===other):scenario==="different"?key===(g.pass===0?winner:other):key===winner;
          return 20000+(up?(scenario==="below"?99:scenario==="relative"?299:300):0);
        }
        return 20000;
      };
      const bad=()=>t.progress.phase==="observe"&&Date.now()>=(t.progress.openingWatch?.due??Infinity);
      const missing=(k:string)=>k===other && ((scenario==="missing" && bad()) ||
        (t.progress.phase==="baseline" && (scenario==="baseline-missing" || (scenario==="second-baseline-missing" && t.progress.pass===1))));
      const at=()=>scenario==="early"&&bad()?t.progress.openingWatch.due-1:Date.now();
      reader=k=>{skew+=2;return missing(k)?json({error:"The probe returned no valid reading."},503):json({sensorKey:k,rawValue:raw(k),capturedAt:new Date(at()).toISOString()})};
      const jobs=new Map();
      sweepMock=({id,keys:ks,existing})=>{
        if(existing)return json(jobs.get(id));
        const start=Date.now();skew+=2;
        // Record the end only after capturing every sample, just like the local reader.
        const rows = ks.filter((k:string)=>!missing(k)).map((k:string)=>({key:k,began:start,c:at(),raw:raw(k)}));
        jobs.set(id,{id,keys:ks,start,end:Date.now(),missing:ks.filter(missing),rows});
        return json({id,keys:ks,start,end:null,missing:[],rows:[]});
      };
      // A sensor that misses its baseline is left out before any water and the pot is still tried.
      const silentBaseline=scenario.endsWith("baseline-missing");
      await until(()=>t.progress.phase==="receipt",200,t);check(commands.length===1,"one pulse requested");
      if(silentBaseline)check(t.progress.leftOut.map((p:any)=>p.key).join()===other&&t.progress.leftOut[0].by==="auto","only the sensor that missed its baseline is left out");
      confirmTimed(7);await tick(t);const due=t.progress.openingWatch.due;
      check(due-Date.parse(commands[0].result.pulses[0].closedAt)===60000,"wait from confirmed closure");
      await until(()=>t.status==="review",220,t);
      check((scenario==="threshold"||scenario==="relative"||scenario==="retest"||silentBaseline) ? t.progress.matches.length===1&&t.progress.matches[0].sensorKey===winner : t.progress.matches.length===0&&t.progress.missing.includes(pot),scenario+" protocol "+transport+" "+t.progress.message);
      if(scenario==="relative"){
        const status=(await call({action:"status",id:t.id})).run;
        check(status.reviewPots.join()===String(pot),"below the old cutoff requires explicit review");
        check((await call({action:"apply",id:t.id})).error?.includes("Review"),"no implicit install");
        check((await call({action:"apply",id:t.id,reviewRevision:t.revision-1})).error?.includes("Review"),"reject stale approval");
        check(t.status==="review" && commands.length===1,"review cannot write to the controller");
        const submitted:any[]=[];
        install=batch=>submitted.push(batch);
        try { await call({action:"apply",id:t.id,reviewRevision:status.retryRevision}); }
        finally { install=null; }
        check(submitted.length===1 && submitted[0].commands.length===1 &&
          submitted[0].commands[0].payload.sensor_key===winner && submitted[0].commands[0].payload.disable_watering,
          "explicit confirmation only submits the proposed, disabled pairing");
      }
      if(scenario==="missing"){
        check(t.progress.evidence[pot].reason==="Missing reading from "+other, "the flag names only the sensor that missed its confirmation: "+t.progress.evidence[pot].reason);
      }
      check(commands.length===1, "no re-pulse");
    }
  }finally{curve.splice(0,curve.length,...original);}
});

Deno.test("an experiment draft returns only to its operator, who can claim creation once", options, async () => {
  closedSevenMatches();
  run.status = "ready";
  const draft = {name:run.setup.name, mode:run.setup.mode, assignments:[], description:"private-draft"};
  run.progress.intent = {draft, phase:"pairing", alerts:{enabled:true, bounds:{min:"20",max:"40"}}};
  run.owner_id = "another";
  const observed = await act({action:"status",detail:true});
  check(observed.run?.id === RUN && !JSON.stringify(observed).includes("private-draft") && !observed.run.intent, "observer sees no draft");
  check((await act({action:"claim_creation"})).error?.includes("operator"),"observer cannot claim");
  run.owner_id = "owner";
  const resumed = await act({action:"status",detail:true});
  check(resumed.run?.intent?.draft.description === "private-draft" && resumed.run.intent.alerts.bounds.min === "20","operator can resume on another device");
  run.status = "review";
  check(Boolean((await act({action:"claim_creation"})).error),"review cannot launch");
  run.status = "ready";
  const claim = await act({action:"claim_creation"});
  check(claim.run?.intent?.phase === "creating","operator claims a complete run: " + JSON.stringify(claim.error));
  check(Boolean((await act({action:"claim_creation"})).error),"a second tab cannot launch again");
  run.status = "closed";
  check(!(await act({action:"record"})).run?.intent,"no draft in history");
  check(!commands.length && !piCalls.length,"no command or pulse");
});

Deno.test("a healthy heartbeat cannot overrule a missing reader address", options, async () => {
  twoMachines();
  Object.assign(machineRows[1], { reports_address:true, reader_base_url:null });
  const shown = (await act({ action:"readiness", projectId:BENCH.project_id })).readiness;
  const result = await act({ action:"start", version:2, projectId:BENCH.project_id, setup:benchSetup([1]) });
  check(!shown.ready && shown.reasons.includes(result.error) && result.error.includes("not reporting"), "same hold before and after Start");
  check(!commands.length && !piCalls.length && !others.length,"no new run, probe read or pulse");
});

// Both transports exercise the real dispatcher and persistence code. No live API or IO.
async function drySequence(protocol: number, count: number, fault = "", faultAt = 2, silent: (key: string) => boolean = () => false) {
  twoMachines();
  run.status = "closed";
  benchOutlets = count;
  benchKeys = Array.from({length: count}, (_, n) => "Q" + (1 + Math.floor(n / 50)) + ":" + (n % 50));
  for (const key of benchKeys) asked[key] = 0;
  Object.assign(machineRows[1], {autopair_reader_version: protocol});
  const call = (b: any) => act({...b, projectId: BENCH.project_id});
  const pots = Array.from({length: count}, (_, n) => n + 1);
  const truth = (pot: number) => benchKeys[(pot * 37 + 5) % count];
  const started = await call({action: "start", version: 2, setup: {...benchSetup(pots), mode: "controlled"}});
  const t = others[0];
  check(t?.progress.continueOnMiss && started.run?.id === t.id, "start " + started.error);
  const opened = new Map<number, number>();
  const raw = (key: string) => {
    if (fault === "transient-conflict" && [truth(1), truth(2)].includes(key)) {
      const age = Date.now() - (opened.get(1) ?? Infinity);
      return (age >= 100000 && age < 230000) || (age >= 530000 && key === truth(2)) ? 1880 : 1800;
    }
    if (fault === "spill" || fault === "transient-spill") {
      const own = pots.find(p => truth(p) === key)!, at = opened.get(own);
      if (fault === "transient-spill" && own === 2 && at !== undefined &&
        t.progress.phase === "observe" && !t.progress.settling && t.progress.pass === 0 &&
        Date.now() >= t.progress.openingWatch.due) return 1880;
      return at !== undefined && own !== 3 && Date.now() - at >= (own === 2 ? faultAt : 15) * 1000 ? 1880 : 1800;
    }
    if (fault === "late-rise") {
      // Each sensor answers by the clock from its own pot's water, whatever pot is under test: pot 1 after faultAt seconds, pot 2 never.
      const own = pots.find(p => truth(p) === key)!, at = opened.get(own);
      return at !== undefined && own !== 2 && Date.now() - at >= (own === 1 ? faultAt : 15) * 1000 ? 1880 : 1800;
    }
    const g = t.progress, pot = g.potIndex + 1;
    if (g.phase !== "observe" || Date.now() < (g.openingWatch?.due ?? Infinity)) return 1800;
    if (fault === "duplicate" && (pot === 2 || pot === 3)) {
      return (pot === 3 || g.settling) && key === truth(2) ? 1880 : 1800;
    }
    if (commands.length <= count && fault === "mix") {
      if ([2, 14, 72].includes(pot)) return 1800;
      if ([3, 8, 56, 79].includes(pot) && !g.settling) return 1800;
      if (pot === 38 && key === truth(39) && !g.settling) return 1880;
    }
    if (fault === "unstable" && pot === faultAt && g.pass === 0) return 1800;
    return key === truth(pot) ? 1880 : 1800;
  };
  reader = key => {
    if (silent(key)) return json({error:"no valid reading"}, 503);
    skew += 10;
    return json({sensorKey:key, rawValue:raw(key), capturedAt:new Date().toISOString()});
  };
  const jobs = new Map();
  sweepMock = ({id, keys: ks, existing}) => {
    if (existing) return json(jobs.get(id));
    const start = Date.now();
    skew += 10;
    const rows = ks.filter((key:string) => !silent(key)).map((key: string) => ({key, began:start, c:Date.now(), raw:raw(key)}));
    jobs.set(id, {id, keys:ks, start, end:Date.now(), rows, missing:ks.filter(silent)});
    return json({id, keys:ks, start, end:null, rows:[], missing:[]});
  };
  const repulsed = new Set<number>();
  const drive = async () => {
    for (let i=0; i<100*count && t.status === "running"; i++) {
      skew += 5000;
      const cmd = commands.at(-1);
      if (t.progress.phase === "receipt" && cmd?.status === "queued") {
        opened.set(cmd.pot, Date.now());
        confirmTimed(7);
        if (fault !== "late-rise" && commands.length === faultAt) {
          const p = cmd.result.pulses[0];
          if (fault === "late-report" || fault === "late-off" || fault === "slow-driver") {
            skew += 4000;
            cmd.completed_at = new Date().toISOString();
            if (fault !== "late-report") {
              p.closedAt = cmd.completed_at;
              p.outputTiming.offConfirmedMs = 11000;
              if (fault === "late-off") p.outputTiming.offRequestedMs = 11000;
            }
          }
          if (fault === "missing") delete p.closedAt;
          if (fault === "legacy") delete p.outputTiming;
          if (fault === "restart") p.status = "recovered_closed";
          if (fault === "wrong-channel") p.pulseId = cmd.id + ":0x20:1";
          if (fault === "clock-jump") p.outputTiming.offConfirmedMs = 11000;
          if (fault === "partial-write") cmd.result.interrupted = "close_failed";
        }
      }
      await tick(t);
      check(t.progress.matches.every((m: any) => m.sensorKey === truth(m.pot)), "incorrect assignment");
      // A valve whose close was not confirmed is never matched and never pulsed again on its own.
      for (const u of t.progress.unconfirmed ?? []) {
        check(!t.progress.matches.some((m: any) => m.pot === u.pot), "a doubted valve was matched");
        check(repulsed.has(u.pot) || commands.filter((c: any) => c.pot === u.pot).length === 1, "a doubted valve was pulsed again unasked");
      }
    }
    check(t.status === "review", "held or ready for review: " + t.progress.message);
  };
  await drive();
  return {t, call, drive, truth, repulsed};
}


for (const protocol of [1, 2]) {
  Deno.test("retry rechecks automatic omissions only, reader " + protocol, options, async () => {
    // With four outlets, the first pot's sensor is Q1:2.
    let connected = false;
    const { t, call, drive, truth } = await drySequence(protocol, 4, "", 2, k => k === "Q1:2" && !connected);
    const first = truth(1);
    check(first === "Q1:2" && t.progress.leftOut.some((p: any) => p.key === first && p.by === "auto"), "expected a baseline timeout");
    check(commands.length === 4 && t.progress.matches.length === 0, "never guess after an unanswered outlet");
    // Simulate resuming a saved pre-upgrade review without promoting its pending evidence.
    delete t.progress.adaptiveVersion;
    for(const row of Object.values(t.progress.evidence) as any[]) delete row.adaptive;
    t.progress.leftOut.push({key: "operator:excluded", by: "operator", at: Date.now()});
    const retry = async () => {
      const reply = await call({ action: "retry", id: t.id, retryRevision: t.revision });
      check(!reply.error, "retry refused");
      await drive();
      check(t.progress.leftOut.some((p: any) => p.by === "operator"), "operator exclusion was removed");
    };
    await retry();
    check(commands.length === 5 && t.progress.matches.length === 0, "still disconnected, no speculative matches");
    connected = true;
    await retry();
    check(commands.map(c => c.pot).join() === "1,2,3,4,1,1", "only the unanswered source should be retried");
    check(!t.progress.missing.length && t.progress.matches.length === 4, "reconnected source should release the other matches");
    const shown=(await call({action:"status",id:t.id})).run;
    check(t.progress.adaptiveVersion===1 && shown.reviewPots.sort().join()==="2,3,4",
      "an explicit retry upgrades scoring and requires review of legacy proposals");
  });
}
for (const protocol of [1,2]) {
  Deno.test("a second pot claims a delayed sensor, reader " + protocol, options, async () => {
    const {t}=await drySequence(protocol,4,"duplicate");
    check(t.progress.matches.length===2 && t.progress.missing.join()==="2,3" && commands.length===4,"both conflicting claims held");
    check([2,3].every(p=>t.progress.evidence[p].reason==="Sensor conflict"),"both reasons saved");
  });
  Deno.test("AutoPair faults and delayed reports, reader " + protocol, options, async () => {
    for (const fault of ["late-report","late-off","slow-driver","missing","legacy","restart","wrong-channel","clock-jump","partial-write","unstable"]) {
      const {t,call,drive,repulsed} = await drySequence(protocol,4,fault);
      if (fault === "late-report") {
        check(commands.length===4 && t.progress.matches.length===4,"late delivery alone must not flag");
        continue;
      }
      if (fault === "unstable") {
        check(commands.map(c=>c.pot).join()==="1,2,3,4" && t.progress.matches.map((m:any)=>m.pot).join()==="1" &&
          Object.keys(t.progress.pending ?? {}).join()==="3,4" && t.progress.missing.join()==="2,3,4" &&
          t.status==="review", fault+" "+t.progress.message);
        continue;
      }
      // A valve whose close is not confirmed ends the run: no other valve is asked to open.
      check(commands.map(c=>c.pot).join()==="1,2" && t.progress.matches.map((m:any)=>m.pot).join()==="1" &&
        t.progress.missing.join()==="2,3,4" && t.status==="review", fault+" "+t.progress.message+" "+JSON.stringify(t.progress.evidence?.[2]));
      check(t.progress.unconfirmed.length===1 && t.progress.unconfirmed[0].pot===2 &&
        t.progress.evidence[2].reason==="Valve close not confirmed" && !t.progress.evidence[3] && !t.progress.evidence[4],
        fault+" names the valve and leaves the rest untested: "+t.progress.evidence[2].reason);
      const before=rpcBodies.length;
      await call({action:"apply",id:t.id});
      check(t.status==="review" && commands.length===2 && rpcBodies.length===before, fault+": nothing is saved while a pot is unpaired "+t.status);
      if (fault === "late-off") {
        // Going on with the pot that matched: the others leave the run on the record.
        const saved:any[]=[];
        install=b=>{saved.push(b)};
        try { await call({action:"apply",id:t.id,matched:true}); } finally { install=null; }
        const made=saved[0]?.commands.filter((c:any)=>c.command_type==="create_pairing").map((c:any)=>c.payload.valve_key.split(":")[1]).join();
        check(t.setup.pots.map((p:any)=>p.pot).join()==="1" && !t.progress.missing.length && commands.length===2 &&
          JSON.stringify(t.progress.flagged)===JSON.stringify([{pot:2,reason:"Valve close not confirmed"},{pot:3,reason:"Not tested"},{pot:4,reason:"Not tested"}]) &&
          saved.length===1 && made==="1", "the matched pot goes on alone: "+made+" "+JSON.stringify(t.progress.flagged));
        continue;
      }
      // Nothing is pulsed until that valve is retested by name. It goes first, then the rest.
      const plain=await call({action:"retry",id:t.id,retryRevision:t.revision});
      check(plain.error==="Test pot 2 again first." && commands.length===2, fault+": a plain retry pulses nothing: "+plain.error);
      repulsed.add(2);
      check(!(await call({action:"retry",id:t.id,retryRevision:t.revision,repulse:[2]})).error, fault+": asked for by name");
      await drive();
      check(commands.map(c=>c.pot).join()==="1,2,2,3,4" && t.progress.matches.length===4 && !t.progress.missing.length &&
        !t.progress.unconfirmed.length, fault+" paired after the named retest: "+commands.map(c=>c.pot).join()+" "+t.progress.message);
    }
  });
  Deno.test("AutoPair rechecks late evidence and retries only the missed pot, reader " + protocol, options, async () => {
    const {t,call,drive} = await drySequence(protocol,4,"mix");
    check(commands.map(c=>c.pot).join()==="1,2,3,4" && t.progress.missing.join()==="2,3,4" &&
      t.progress.matches.length===1 && t.progress.pending[3].reason==="Delayed VWC rise" &&
      t.progress.pending[4].sources.join()==="2","a silent source holds later observations until confirmed");
    check((await call({action:"retry",id:t.id,retryRevision:t.revision-1})).error && commands.length===4,"stale retry refused");
    check(!(await call({action:"retry",id:t.id,retryRevision:t.revision})).error,"operator retry accepted");
    await drive();
    check(commands.map(c=>c.pot).join()==="1,2,3,4,2" && !t.progress.missing.length && t.progress.matches.length===4,"retry scope");
  });
}

Deno.test({name:"100-pot mixed AutoPair and valve fault near the end",ignore:!Deno.env.get("AUTOPAIR_SCALE_TEST"),...options,fn:async()=>{
  const {t,call,drive}=await drySequence(2,100,"mix");
  const g=t.progress;
  check(g.matches.length===1 && Object.keys(g.pending ?? {}).length===95 &&
    g.missing.filter((p:number)=>!g.pending[p]).join()==="2,14,38,72" && commands.length===100,
    "scattered flags: "+g.matches.length+" matched, "+Object.keys(g.pending ?? {}).length+" pending");
  const report = await call({action:"status",id:t.id});
  check(report.run?.pendingPots.length===95 && report.run.missing.filter((p:number)=>!report.run.pendingPots.includes(p)).join()==="2,14,38,72","UI retry count");
  check(t.progress.evidence[38].reason==="Multiple probes rose","transient conflict retained");
  check(!(await call({action:"retry",id:t.id,retryRevision:t.revision})).error,"explicit retry");
  await drive();
  check(commands.length===104 && commands.slice(100).map(c=>c.pot).join()==="2,14,38,72" &&
    t.progress.matches.length===100 && new Set(t.progress.matches.map((m:any)=>m.sensorKey)).size===100,"unique matches after retry");
  const late=await drySequence(2,100,"late-off",93);
  check(commands.length===93 && late.t.progress.matches.length===92 && late.t.progress.missing.length===8 && late.t.progress.unconfirmed[0].pot===93 && late.t.status==="review","a late OFF on pot 93 ends the run with no other valve opened");
}});

Deno.test("missing output timing or disabled intake refuses AutoPair before any read or command",options,async()=>{
  for(const old of [true,false]){
    twoMachines();
    if(old) piStatus={...healthyStatus(),valve_lock:{checked:true,locked:false}};
    else Deno.env.set("CONTROL_COMMAND_INTAKE_ENABLED","0");
    try {
      const info=await act({action:"readiness",projectId:BENCH.project_id});
      const started=await act({action:"start",projectId:BENCH.project_id,version:2,setup:benchSetup([1])});
      if(old)check(!info.readiness.ready && /verified valve timing/.test(started.error) &&
        !commands.length && !piCalls.length && !others.length, "missing timing accepted");
      else check(!info.readiness.ready && started.error && !commands.length && !piCalls.length && !others.length,"early refusal");
    } finally { Deno.env.set("CONTROL_COMMAND_INTAKE_ENABLED","1"); }
  }
});

Deno.test("a valve the controller reports faulted is not watered and does not refuse the run; a busy reader retries the read only",options,async()=>{
  twoMachines();
  const req={action:"start",projectId:BENCH.project_id,version:2,setup:benchSetup([1])};
  piStatus={...healthyStatus(),valve_lock:{...healthyStatus().valve_lock,outlets:[{relayAddress:32,address:1}]}};
  const faulted=await act(req);
  check(!faulted.error && others.length===1 && others[0].status==="review" && others[0].progress.missing.join()==="1" &&
    others[0].progress.evidence[1].reason==="Valve close not confirmed" && !commands.length, "the faulted pot starts flagged and nothing is pulsed: "+faulted.error);
  // The controller clears its own report. The next run waters the pot again.
  piStatus=healthyStatus();
  others.length=0;
  let busy=true;
  reader=k=>{
    if(busy){busy=false;return json({error:"already being read"},409)}
    skew+=10;
    return normal(k);
  };
  check(!(await act(req)).error && others.length===1,"faulted outlet still starts");
  const t=others[0];
  await until(()=>t.progress.phase==="receipt",80,t);
  check(!busy && commands.length===1 && t.progress.baseline[benchKeys[0]].length===2,"two valid samples after busy");
});

Deno.test("a finished run left open never refuses the next one; a run at work holds the machine",options,async()=>{
  twoMachines();
  const req={action:"start",projectId:BENCH.project_id,version:2,setup:benchSetup([1])};
  check(!(await act(req)).error && others.length===1,"first run starts");
  const first=others[0];
  check((await act(req)).error==="AutoPair in use on "+machineRows[1].label+"." && others.length===1,"a run at work is not replaced");
  // Finished by this person: the next Start closes it and begins.
  Object.assign(first,{status:"review"});first.progress.phase="review";
  const second=await act(req);
  check(!second.error && first.status==="closed" && others.length===2 && others[1].status==="running" && !commands.length,"own finished run gives way: "+second.error);
  // Finished by someone else a minute ago: left alone. Left for an hour: gives way.
  Object.assign(others[1],{status:"review",owner_id:"someone-else",updated_at:new Date().toISOString()});
  check((await act(req)).error && others.length===2,"another person's fresh result is kept");
  others[1].updated_at=new Date(Date.now()-3600_000).toISOString();
  check(!(await act(req)).error && others[1].status==="closed" && others.length===3,"an abandoned result gives way");
});

// Soil can answer minutes after the water. The sensor of the pot before must never be paired to the pot under test.
for (const protocol of [1,2]) for (const seconds of [120,180,300,600]) Deno.test("a rise "+seconds+" s late is never paired to the next pot, reader "+protocol,options,async()=>{
  const {t,drive,truth}=await drySequence(protocol,4,"late-rise",seconds);
  await drive();
  const g=t.progress;
  check(g.matches.every((m:any)=>m.sensorKey===truth(m.pot)),"a sensor was paired to the wrong pot: "+JSON.stringify(g.matches));
  check(!g.matches.some((m:any)=>m.pot===2) && g.missing.includes(2),"the dry pot is flagged, not paired");
  check(g.matches.length===1 && g.matches[0].pot===1 && [3,4].every(p=>g.pending[p].match.sensorKey===truth(p) &&
    g.pending[p].sources.join()==="2") && commands.length===4,"later pots measured but held for verification");
});

for (const protocol of [1,2]) Deno.test("a valve left in doubt is not watered by the next run, reader "+protocol,options,async()=>{
  const {t,call}=await drySequence(protocol,4,"late-off");
  check(t.progress.unconfirmed[0].pot===2 && commands.length===2,"the first run ended on pot 2");
  const pots=[1,2,3,4];
  const next=await call({action:"start",version:2,setup:{...benchSetup(pots),mode:"controlled"}});
  const g=others[1]?.progress;
  check(!next.error && t.status==="closed" && others[1].status==="running" && g.missing.join()==="2" &&
    g.unconfirmed.length===1 && g.unconfirmed[0].pot===2 && g.unconfirmed[0].carried===true &&
    g.evidence[2].reason==="Valve close not confirmed" && g.potIndex===0 && g.queue.join()==="2,3" && commands.length===2,
    "pot 2 starts flagged and is left out of the order: "+next.error+" "+JSON.stringify(g?.queue));
});

Deno.test("a valve map change after baseline sends no command and flags the pots",options,async()=>{
  twoMachines();
  await act({action:"start",projectId:BENCH.project_id,version:2,setup:benchSetup([1,2])});
  const t=others[0];
  await until(()=>t.progress.phase==="pulse",80,t);
  const original=tables.manual_valve_routes;
  try {
    tables.manual_valve_routes=()=>original().map((r:any)=>r.project_id===BENCH.project_id && r.channel<=2 ? {...r,channel:3-r.channel}:r);
    await until(()=>t.status==="review",20,t);
    check(!commands.length && t.progress.missing.join()==="1,2" && [1,2].every(p=>/map changed/.test(t.progress.evidence[p].reason)),t.progress.message);
  } finally { tables.manual_valve_routes=original; }
});

for (const protocol of [1, 2]) {
  Deno.test("discarding chart samples keeps transient conflicts, reader " + protocol, options, async () => {
    const {t} = await drySequence(protocol, 4, "transient-conflict");
    check(t.progress.evidence[1].reason === "Multiple probes rose" &&
      t.progress.missing.includes(1) && commands.length === 4, "middle rounds count at review");
  });

  Deno.test("a brief spike before a late response is still unresolved, reader " + protocol, options, async () => {
    const {t, truth} = await drySequence(protocol, 4, "transient-spill", 690);
    check(t.progress.evidence[2].reason === "Inconsistent rise" &&
      t.progress.pending?.[3]?.match.sensorKey === truth(2) && t.progress.matches.length === 1,
      "the initial spike cannot clear the ambiguity");
  });

  Deno.test("Continue cannot install a late response on the next pot, reader " + protocol, options, async () => {
    const {t, call, truth} = await drySequence(protocol, 4, "spill", 690);
    check(t.progress.pending?.[3]?.match.sensorKey === truth(2), "earlier response was actually observed on pot 3");
    check(t.progress.matches.length === 1 && t.progress.matches[0].pot === 1 && commands.length === 4,
      "the run continues but only the independently matched pot is eligible");
    const submitted: any[] = [];
    install = b => submitted.push(b);
    try { await call({action:"apply", id:t.id, matched:true}); } finally { install = null; }
    const installed = submitted[0]?.commands.filter((c:any) => c.command_type === "create_pairing");
    check(installed?.length === 1 && installed[0].payload.sensor_key === truth(1) &&
      installed[0].payload.valve_key === "0x20:1" && commands.length === 4, "Continue installed only pot 1");
  });
}

Deno.test("an outlet fault survives pagination, Continue and remapping to another pot", options, async () => {
  const {t, call} = await drySequence(2, 4, "late-off");
  install = () => {};
  try { await call({action:"apply", id:t.id, matched:true}); } finally { install = null; }
  check(t.progress.unconfirmed.length === 0 && t.progress.flagged[0].pot === 2, "continued with the good pot");
  t.status = "closed";
  t.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  for (let n = 0; n < 205; n++) {
    others.push({...t, id:crypto.randomUUID(), progress:{}, updated_at:new Date(Date.now()+n).toISOString()});
  }
  const original = tables.manual_valve_routes;
  try {
    tables.manual_valve_routes = () => original().map((r:any) => r.project_id === BENCH.project_id && r.channel <= 2
      ? {...r, channel:3-r.channel} : r);
    const start = await call({action:"start", version:2, setup:benchSetup([1,2])});
    const g = others.at(-1).progress;
    check(!start.error && g.unconfirmed.length === 1 && g.unconfirmed[0].pot === 1 &&
      g.potIndex === 1 && commands.length === 2, "the physical outlet, not the old pot label, remains held");
  } finally { tables.manual_valve_routes = original; }
});

Deno.test("only the verified named retest releases a historical outlet fault", options, async () => {
  const {t, call, drive, repulsed} = await drySequence(2, 4, "missing");
  repulsed.add(2);
  const retry = await call({action:"retry", id:t.id, retryRevision:t.revision, repulse:[2]});
  check(!retry.error, "authorized retest");
  await drive();
  const start = await call({action:"start", version:2, setup:benchSetup([2])});
  const next = others.at(-1);
  check(!start.error && next.status === "running" && !next.progress.unconfirmed.length &&
    commands.map(c=>c.pot).join() === "1,2,2,3,4", "successful test clears the hold");
});

for (const protocol of [1, 2]) {
  Deno.test("reject a legacy executor before starting or resuming, reader " + protocol, options, async () => {
    const { t, call } = await drySequence(protocol, 4, "mix");
    const count = commands.length;
    try {
      executorVersion = "exacth2o-control-executor/0.5.0+legacy";
      const refused = await call({action:"retry", id:t.id, retryRevision:t.revision});
      check(/verified valve timing/.test(refused.error) && commands.length===count, "retry accepted a downgraded executor");
      twoMachines();
      machineRows[1].autopair_reader_version = protocol;
      const info = await call({action:"readiness"});
      const start = await call({action:"start",version:2,setup:benchSetup([1])});
      check(!info.readiness.ready && /verified valve timing/.test(start.error) &&
        !commands.length && !piCalls.length && !others.length, "legacy executor reached the reader");
    } finally { executorVersion = "exacth2o-control-executor/0.7.0+test"; }
  });
}

function refusedByAutomatic(overrides: Record<string, unknown> = {}) {
  const c = commands.at(-1)!;
  const [relayAddress, address] = c.route.split(":").map(Number);
  confirm({status:"failed", error:"another valve is already open", result:{
    dryRun:false, executor_version:executorVersion,
    admission:{code:"automatic_busy_before_open", commandId:c.id, pulseId:c.id+":"+c.route,
      relayAddress,address,durationMilliseconds:7000,...overrides},
  }});
}
Deno.test("a verified automatic refusal waits, refreshes both samples and permits one real opening", options, async () => {
  const w = await wholeRun({pots:2,sensors:8});
  const t = w.target;
  await until(()=>t.progress.phase==="receipt",100,t);
  const first = commands[0].id;
  refusedByAutomatic();
  await tick(t);
  const g=t.progress;
  check(g.phase==="baseline" && g.automaticWaits?.[1]===first && !g.openingWatch && !Object.keys(g.baseline).length,"new baseline");
  const due = g.quietUntil;
  check(due>=Date.now()+59000,"rest before sensing");
  await tick(t);
  check(commands.length===1 && t.progress.phase==="baseline" && !Object.keys(t.progress.baseline).length,"no water while waiting");
  await until(()=>commands.length===2,130,t);
  check(commands[1].id!==first && commands[1].pot===1,"new authorization for the same pot");
  check(w.list.every(k=>t.progress.baseline[k]?.length===2 && t.progress.baseline[k][0].t>=due),"two fresh readings");
  const out=await w.drive();
  check(out.right===2 && out.status==="review" && commands.filter(c=>c.status==="succeeded").length===2,"one successful pulse per pot");
});
Deno.test("another automatic refusal ends in review without an unbounded wait", options, async () => {
  const w = await wholeRun({pots:2,sensors:8});
  for(let n=0;n<2;n++){
    await until(()=>w.target.progress.phase==="receipt",120,w.target);
    refusedByAutomatic();
    await tick(w.target);
  }
  check(commands.length===2 && commands.every(c=>c.status==="failed") && w.target.status==="review" &&
    !w.target.progress.unconfirmed?.length && !w.target.progress.matches.length, "no uncertainty and no third attempt");
});
Deno.test("a claimed pulse with a missing, conflicting or misrouted refusal never starts again", options, async () => {
  for(const edit of ["legacy","pulse","id","channel","board","time","interrupted","dry","wrongStatus"]){
    const w=await wholeRun({pots:2,sensors:8});
    await until(()=>w.target.progress.phase==="receipt",100,w.target);
    refusedByAutomatic();
    const c=commands[0], a=c.result.admission;
    if(edit==="legacy")delete c.result.admission;
    if(edit==="pulse")c.result.pulses=[{}];
    if(edit==="id")a.commandId="other";
    if(edit==="channel")a.address++;
    if(edit==="board")a.relayAddress++;
    if(edit==="time")a.durationMilliseconds++;
    if(edit==="interrupted")c.result.interrupted="close_failed";
    if(edit==="dry")c.result.dryRun=true;
    if(edit==="wrongStatus")c.status="succeeded";
    await tick(w.target);
    check(w.target.status==="review" && w.target.progress.unconfirmed?.[0]?.pot===1 && commands.length===1,"must hold "+edit);
  }
});

// Optional private replay. Only captured raw values enter the mock reader.
// No field names, order or labels are used by the production matcher.
const capturedFile = Deno.env.get("AUTOPAIR_RHEE_TRACES");
if (capturedFile) Deno.test("four recorded pulses through the dispatcher with rolling baselines", options, async () => {
  const trials = JSON.parse(await Deno.readTextFile(capturedFile)).map((row:any)=>row.trace)
    .filter((t:any)=>t.seconds===7 && t.recheckAt).sort((a:any,b:any)=>a.openedAt-b.openedAt);
  check(trials.length===4, "expected four recorded trials");
  for(const transport of [1,2]){
    twoMachines();
    run.status="closed";
    benchKeys=Object.keys(trials[0].before);
    benchOutlets=4;
    for (const k of benchKeys) asked[k]=0;
    machineRows[1]={...benchRecord(),autopair_reader_version:transport};
    const start=await act({projectId:BENCH.project_id,action:"start",version:2,setup:benchSetup([1,2,3,4])});
    const t=others[0];
    check(!!start.run,"start fresh replay: "+start.error);
    const baselineReads:number[]=[], confirmationReads:number[]=[];
    const value=(key:string)=>{
      const g=t.progress, trial=trials[g.potIndex], baseline=g.phase==="baseline";
      if(!baseline && (g.phase!=="observe" || Date.now()<g.openingWatch.due))
        return trial.before[key][1].raw;
      (baseline?baselineReads:confirmationReads).push(g.potIndex);
      const data=baseline?trial.before[key]:trial.after[key].filter((a:any)=>a.c>=trial.recheckAt);
      return data[g.pass].raw;
    };
    reader=key=>{skew+=5000;return json({sensorKey:key,rawValue:value(key),capturedAt:new Date().toISOString()})};
    const jobs=new Map();
    sweepMock=({id,keys,existing})=>{
      if(existing)return json(jobs.get(id));
      const start=Date.now();skew+=100;
      const rows=keys.map((key:string)=>({key,began:start,c:Date.now(),raw:value(key)}));
      jobs.set(id,{id,keys,start,end:Date.now(),rows,missing:[]});
      return json({id,keys,start,end:null,rows:[],missing:[]});
    };
    for(let n=0;n<400 && t.status==="running";n++){
      skew+=5000;
      if(t.progress.phase==="receipt" && commands.at(-1)?.status==="queued")confirmTimed(7);
      await tick(t);
    }
    const g=t.progress;
    // A separately computed reference ranks the smaller change in raw counts,
    // using each recorded baseline, independent of the worker's rolling baseline.
    const expected=trials.map((trial:any)=>benchKeys.map(key=>{
      const [b1,b2]=trial.before[key], post=trial.after[key].filter((s:any)=>s.c>=trial.recheckAt);
      return {key,rise:Math.min(post[0].raw,post[1].raw)-(b1.raw+b2.raw)/2};
    }).sort((a,b)=>b.rise-a.rise)[0].key);
    check(t.status==="review" && commands.length===4 && g.matches.map((m:any)=>m.sensorKey).join()===expected.join(),
      "replay candidates: "+JSON.stringify({matches:g.matches,missing:g.missing,reason:g.message,problems:Object.values(g.evidence).map((e:any)=>e.reason)}));
    check(baselineReads.length===80 && confirmationReads.length===308,"exactly two initial sweeps and two per outlet: "+baselineReads.length+" "+confirmationReads.length);
    check(g.matches.filter((m:any)=>g.evidence[m.pot].adaptive?.review).map((m:any)=>m.pot).join()==="1,2,3","new decisions are proposals");
  }
});

Deno.test("a competing pulse during the last confirmation read vetoes the winner", options, async () => {
  const w = await wholeRun({pots:1,sensors:4});
  const inner=reader;
  let added=false;
  reader=(key,n)=>{
    const g=w.target.progress;
    if(!added && g.phase==="observe" && g.pass===1 && g.cursor===3) {
      added=true;
      commands.unshift({client_request_id:"overlap",pot:8,command_type:"manual_water",status:"succeeded",
        requested_at:new Date().toISOString(),payload:{valve_keys:["0x20:8"]}});
    }
    return inner(key,n);
  };
  const out=await w.drive();
  check(added && out.status==="review" && w.target.progress.matches.length===0 &&
    w.target.progress.evidence[1].reason==="Other watering overlapped this trial","last-pass water cannot become a proposal");
});

Deno.test("AutoPair and create verifies a falling winner without another pulse or operator click", options, async () => {
  const original = [...curve];
  const scenarios = ["plateau", "moving", "weak", "stale", "missing", "identity", "legacy", "standalone",
    "below-floor", "dipped", "overlap", "stable", "stop"];
  try {
    curve.splice(0, curve.length, 0, .001);
    for (const transport of [1, 2]) for (const scenario of scenarios) {
      twoMachines();
      run.status = "closed";
      machineRows[1].autopair_reader_version = transport;
      const call = (body: Record<string, unknown>) => act({ projectId: BENCH.project_id, ...body });
      const setup = benchSetup([1]);
      const intent = { draft: { name: setup.name, mode: setup.mode, assignments: [] } };
      const start = await call({ action: "start", version: 2, setup, intent: scenario === "standalone" ? null : intent });
      const t = others[0], key = benchKeys[2];
      check(start.run?.id === t?.id, "start " + scenario);
      if (scenario === "legacy") delete t.progress.verifySettling;
      let checks = 0;
      const value = (k: string) => {
        const g = t.progress;
        if (k !== key || g.phase !== "observe" || Date.now() < g.openingWatch.due) return 20000;
        if (scenario === "weak") return g.pass === 0 ? 20400 : 20250;
        if (scenario === "below-floor") return [20500,20350,20280][g.pass];
        if (scenario === "stable") return 22408;
        return [22510, 22408, scenario === "moving" ? 22200 : scenario === "dipped" ? 20000 : 22401][g.pass];
      };
      reader = k => {
        skew += 2000;
        const extra = t.progress.phase === "observe" && t.progress.pass === 2;
        if (extra) {
          checks++;
          check(k === key, "only the winning probe is read");
          if (scenario === "missing") return json({ error: "offline" }, 503);
          if (scenario === "overlap") commands.unshift({client_request_id:"other", command_type:"manual_water",
            status:"succeeded", requested_at:new Date().toISOString(), payload:{valve_keys:["0x20:2"]}});
        }
        return json({sensorKey: extra && scenario === "identity" ? benchKeys[0] : k, rawValue:value(k),
          capturedAt:new Date(extra && scenario === "stale" ? t.progress.after[key][1].c : Date.now()).toISOString()});
      };
      const jobs = new Map();
      sweepMock = ({id, keys, existing}) => {
        if (existing) return json(jobs.get(id));
        const start = Date.now();
        skew += 2000;
        const rows = keys.map((k:string) => ({key:k, began:start, c:Date.now(), raw:value(k)}));
        jobs.set(id,{id,keys,start,end:Date.now(),rows,missing:[]});
        return json({id,keys,start,end:null,rows:[],missing:[]});
      };
      await until(() => t.progress.phase === "receipt", 100, t);
      confirmTimed(7);
      await tick(t);
      if (scenario === "stop") {
        await until(() => t.progress.phase === "observe" && t.progress.pass === 2, 100, t);
        await call({action:"stop", id:t.id});
        check(t.status === "review" && !t.progress.matches.length && !checks, "stop before recheck");
        continue;
      }
      await until(() => t.status === "review", 100, t);
      const status = (await call({action:"status", id:t.id})).run;
      const extra = !["weak", "standalone", "legacy", "stable"].includes(scenario);
      check(checks === Number(extra), scenario + " extra reads " + checks + " on " + transport);
      check(commands.filter(c => c.client_request_id !== "other").length === 1, "one pulse");
      if (scenario === "overlap") {
        check(!status.matches.length && status.missing.includes(1), "overlap vetoes even a plateau");
        continue;
      }
      const automatic = scenario === "plateau" || scenario === "stable";
      check(status.matches.length === 1 && status.matches[0].sensorKey === key, "unchanged winner " + scenario);
      check(status.reviewPots.join() === (automatic ? "" : "1"), "review policy " + scenario);
      if (scenario === "plateau") {
        check(status.evidence[1].adaptive.verification.key === key && status.evidence[1].adaptive.verification.raw === 22401,
          "separate corroborating measurement retained");
      }
      const submitted:any[] = [];
      install = batch => submitted.push(batch);
      try { await call({action:"apply", id:t.id}); } finally { install = null; }
      check(submitted.length === Number(automatic), scenario + " automatic apply");
      if (automatic) check(submitted[0].commands.length === 1 && submitted[0].commands[0].payload.disable_watering &&
        submitted[0].commands[0].payload.sensor_key === key, "only the matched route, initially off");
    }
  } finally {
    curve.splice(0, curve.length, ...original);
  }
});

for (const fleet of [false,true]) Deno.test("hands-off start survives a closed tab through two batches and one launch, fleet "+fleet, options, async () => {
  const batches: number[] = [], launched: any[] = [];
  const previous = curve[0];
  try {
    curve[0] = 110.68;
    const w = await wholeRun({pots:35, sensors:39, handsOff:true});
    const t = w.target;
    if (fleet) localFleet(t,w.truth);
    check(t.progress.handoffVersion === 1, "durable intent");
    // No user requests after start. Only one-use scheduler tickets can advance the worker.
    install = b => {
      check(t.status === "applying" && t.progress.handoffPhase === "install", "never depends on a browser");
      batches.push(b.commands.length);
      for (const {payload:c} of b.commands) {
        const [boardSerialId,address] = c.sensor_key.split(":");
        const [relayAddress,channel] = c.valve_key.split(":");
        benchPairings.push({name:c.name, Sensor:{boardSerialId,address}, Valve:{relayAddress,address:channel},
          Calibration:{name:"curve"}, WTCPercentLimit:-999999, MeasurementInterval:30000, ValveOpenTime:1000});
      }
      commands.push({batch_id:b.batch_id,status:"succeeded",completed_at:new Date().toISOString()});
      t.revision++;
      t.lease_until = null;
      t.progress.batch = b.batch_id;
    };
    launch = b => {
      launched.push(b);
      Object.assign(t, {status:"closed", revision:t.revision+1, lease_until:null});
      t.progress.experimentSlug = "bench";
    };
    const data = await w.drive();
    check(data.right === 35 && t.status === "applying", JSON.stringify(data) + " " + JSON.stringify(t.progress.evidence[1]?.postVwc));
    for (let n=0;n<9;n++) await tick(t);
    check(t.status === "closed" && batches.join() === "19,16" && launched.length === 1, batches+" "+t.progress.message);
    check(launched[0].reviewed_draft.assignments.length===35 && !launched[0].compiled_plan.commands.length,"sensing only");
    const result = await w.call({action:"status",followId:t.id});
    check(result.run?.completedSlug==="bench" && result.run.projectId === BENCH.project_id && result.run.deviceId === BENCH.device_id,"the watching owner gets the right experiment");
  } finally { curve[0] = previous; launch = install = null; }
});
Deno.test("hands-off rejects a strong rise with physically invalid absolute calibration", options, async () => {
  const w = await wholeRun({pots:2, sensors:6, handsOff:true, rise:65, tauMs:20000});
  await w.drive();
  check(w.target.status==="review" && w.target.progress.handoffError?.includes("soil curve"),
    w.target.progress.message + " " + JSON.stringify(w.target.progress.evidence[1]?.postVwc));
  const result = await w.call({action:"apply",id:w.target.id,reviewRevision:w.target.revision});
  check(result.error?.includes("soil curve"),"stale tab cannot approve invalid calibration");
});

Deno.test("quiet serial trials keep a full late scan, roll the baseline and never infer a pairing", options, async () => {
  const w = await wholeRun({pots:2,sensors:36,handsOff:true});
  const counts = [0,0], late = [new Set<string>(),new Set<string>()];
  let baselines = 0;
  reader = (key,n) => {
    const g = w.target.progress, index = g.potIndex;
    const now = Date.now();
    if (g.phase === "baseline") baselines++;
    if (g.phase === "observe" && now >= g.openingWatch.due) {
      counts[index]++;
      if (now >= g.openingWatch.closedAt + 600000) late[index].add(key);
    }
    skew += 5900;
    return json({sensorKey:key, rawValue:1830 + Math.sin(n)*0.54, capturedAt:new Date().toISOString()});
  };
  const data = await w.drive();
  const g = w.target.progress;
  check(data.status==="review" && !g.matches.length && g.missing.join()==="1,2" &&
    g.unanswered.join()==="1,2" && data.pulses===2, JSON.stringify(data));
  check(baselines===72 && counts.join()==="108,108", "redundant scans: "+[baselines,...counts]);
  check(late.every(keys=>keys.size===36) && g.evidence[1].flatCheck && g.evidence[2].flatCheck,
    "every probe must be read again after ten minutes");
  const trace = g.archive;
  for (const rows of Object.values(trace.after) as any[][]) {
    const timed = rows.filter(s=>s.c>=trace.recheckAt);
    check(timed.length===3 && timed.every((s,j)=>!j || timed[j-1].c<s.c), "three independent acquisitions saved once");
  }
});

for (const fault of ["late","weak","stale","spike","held"]) {
  Deno.test("quiet serial path preserves "+fault+" evidence and never shortcuts an ambiguous launch", options, async () => {
    const w = await wholeRun({pots:fault==="held"?2:1,sensors:36,handsOff:true});
    const key = w.list[6];
    const counts = [0,0];
    reader = k => {
      const g = w.target.progress, i = g.potIndex;
      const post = g.phase==="observe" && Date.now()>=(g.openingWatch?.due??Infinity);
      if (post) counts[i]++;
      const checkLate = post && g.settling?.checkFlat && k===key;
      let raw = 1830;
      if (k===key && post && ((fault==="late" && checkLate) || (fault==="held" && i===1))) raw += 75;
      if (checkLate && fault==="weak") raw += 4;
      if (fault==="spike" && post && !g.settling && g.pass===0 && k===key) raw += 75;
      skew += 5800;
      return json({sensorKey:k,rawValue:raw,capturedAt:new Date(Date.now()-(checkLate&&fault==="stale"?60000:0)).toISOString()});
    };
    const data = await w.drive(), g = w.target.progress;
    check(data.status==="review" && data.pulses===(fault==="held"?2:1), JSON.stringify(data));
    if (fault==="held") {
      check(g.evidence[1].flatCheck && g.matches.length===1 && g.matches[0].pot===2 &&
        g.matches[0].sensorKey===key && g.missing.join()==="1" && g.evidence[2].isolated &&
        g.evidence[2].adaptive.review && !g.handoffPhase && !g.intent.experimentId,
        "a quiet earlier valve cannot suppress an isolated, review-only match");
      const stale=await w.call({action:"apply", id:w.target.id, matched:true});
      check(stale.error?.includes("confirm") && w.target.status==="review" && commands.length===2,
        "a stale tab cannot install a response recovered after a miss");
    } else {
      check(!g.evidence[1].flatCheck, "changed data passed as quiet");
      if (fault==="late") check(counts[0]>=144 && g.matches[0]?.sensorKey===key, "delayed response needs a second late capture");
      else check(!g.matches.length && g.missing.includes(1),"unreliable data must stay unresolved");
    }
  });
}

for (const fault of ["claim","spike","disconnect","missing archive","failed claim","clean"]) {
  Deno.test("a recovered match stays under observation through the batch: "+fault,options,async()=>{
    const w=await wholeRun({pots:3,sensors:36,handsOff:true});
    const k=w.list[8], second=w.list[6];
    let seen=false;
    reader=key=>{
      const g=w.target.progress, pot=g.potIndex+1;
      const post=g.phase==="observe" && Date.now()>=g.openingWatch.due;
      if(pot===2 && fault==="missing archive")traceRows=[];
      if(pot===3 && key===k){
        seen=true;
        if(fault==="disconnect" && g.phase==="baseline")return json({error:"The probe returned no valid reading."},503);
      }
      if(pot===3 && post && fault==="failed claim" && g.pass===1 && key===second)return json({error:"unavailable"},500);
      const newClaim=pot===3 && key===k && (fault==="claim" || fault==="failed claim" || (fault==="spike" && !g.settling && g.pass===0));
      const wet=post && ((pot===2 && key===k) || newClaim || (pot===3 && key===second && fault==="clean"));
      skew+=5800;
      return json({sensorKey:key,rawValue:wet?1890:1830,capturedAt:new Date().toISOString()});
    };
    const data=await w.drive(),g=w.target.progress,status=(await w.call({action:"status"})).run;
    check(seen && data.pulses===3 && data.status==="review" && !g.intent.experimentId && !g.handoffPhase,
      "no second pulse or unreviewed launch: "+JSON.stringify(data));
    if(fault==="clean"){
      check(status.reviewPots.join()==="2,3" && g.missing.join()==="1" &&
        g.matches[0].sensorKey===k && g.matches[1].sensorKey===second && !status.pendingPots.length,
        "multiple independent responses should survive a dry pot");
      check((await w.call({action:"apply",id:w.target.id,matched:true,reviewRevision:w.target.revision-1})).error,
        "a stale confirmation cannot save either proposal");
    }else if(fault==="missing archive"){
      check(g.pending[2]?.match.sensorKey===k && !g.matches.length,"missing history must preserve the hold");
    }else{
      check(!g.matches.length && g.missing.includes(2) &&
        g.evidence[2].reason===(fault==="disconnect"?"Probe stopped responding":"Sensor conflict"),
        "second claim or dropout must withdraw the proposal: "+JSON.stringify(data));
    }
  });
}

for (const fault of ["unrelated", "same probe", "earlier rise", "early gap", "two gaps"]) {
  Deno.test("a late read failure only clears independently measured sensors: "+fault, options, async()=>{
    const w=await wholeRun({pots:2,sensors:36,handsOff:true});
    const gap=w.list[0], moved=w.list[3];
    const target=fault==="same probe"?gap:fault==="earlier rise"?moved:w.list[6];
    reader=key=>{
      const g=w.target.progress, pot=g.potIndex+1;
      const post=g.phase==="observe" && Date.now()>=g.openingWatch.due;
      skew+=5800;
      if(pot===1 && post && g.pass===1 && Boolean(g.settling)!==(fault==="early gap") &&
        (key===gap || (fault==="two gaps" && key===w.list[2])))return json({error:"unavailable"},500);
      const delta=!post?0:pot===1?(key===moved?3:0):key===target?60:0;
      return json({sensorKey:key,rawValue:1830+delta,capturedAt:new Date().toISOString()});
    };
    const data=await w.drive(),g=w.target.progress;
    check(data.pulses===2 && data.status==="review" && !g.handoffPhase && !g.intent.experimentId &&
      g.evidence[1].reason.startsWith("Missing reading from ") && !g.evidence[1].complete &&
      g.missing.includes(1),"miss must stay flagged without extra water "+JSON.stringify(data));
    if(fault==="unrelated"){
      check(g.matches.length===1 && g.matches[0].pot===2 && g.matches[0].sensorKey===target &&
        g.evidence[2].isolated && g.evidence[2].adaptive.review,
        "a different probe fully observed in both trials must be reviewable "+JSON.stringify(g.pending));
    }else check(!g.matches.length && g.pending[2].match.sensorKey===target,
      "a signal with missing or conflicting evidence must stay held "+fault);
  });
}

// Two boards behind the controller's shared serial mutex. Each scheduler tick
// polls the same receipt, and no browser requests are made after start.
function localFleet(t: any, truth: (p: number) => string, fault = "") {
  const jobs = new Map<string, any>();
  const asked: string[][] = [];
  let negotiated = 0, reread = false;
  sweepMock = ({ id, keys, existing, stop }) => {
    if (existing && !jobs.has(id)) {
      negotiated++;
      return json({ error: "Local sweep unavailable" }, 409);
    }
    if (!existing) {
      const start = Date.now();
      const now = t.progress,
        post = now.phase === "observe" && start >= now.openingWatch.due;
      const missing = fault === "disconnect"
        ? [truth(1)].filter((k) => keys.includes(k))
        : fault === "retry" && post && !reread
        ? [truth(1)]
        : [];
      if (missing.length) reread = true;
      const rows = keys.filter((k: string) => !missing.includes(k)).map(
        (key: string, i: number) => {
          const began = start + Math.floor(i * 26 / 39) * 1450;
          let raw = 2000;
          for (const c of commands) {
            if (
              !c.pot || c.status !== "succeeded" ||
              (fault === "quiet" && c.pot === 1)
            ) continue;
            const source = fault === "duplicate" && c.pot === 2
              ? truth(1)
              : truth(c.pot);
            if (source === key) {
              raw += fault === "weak" && c.pot === 1
                ? 1.5
                : 40;
            }
          }
          return { key, began, c: began + 1450, raw };
        },
      );
      if (post) asked.push(keys);
      jobs.set(id, {
        id,
        keys,
        rows,
        missing,
        start,
        end: start + Math.ceil(keys.length * 26 / 39) * 1450,
      });
    }
    const j = jobs.get(id);
    if (stop) j.end = Date.now();
    return json({
      ...j,
      rows: j.rows.filter((r: any) => r.c <= Date.now()),
      end: j.end <= Date.now() ? j.end : null,
    });
  };
  return { asked, negotiated: () => negotiated };
}

Deno.test(
  "greedy fleet completes 35 clean pots unattended under five minutes each including setup",
  options,
  async () => {
    const w = await wholeRun({ pots: 35, sensors: 39, handsOff: true });
    const fleet = localFleet(w.target, w.truth);
    const out = await w.drive(), g = w.target.progress;
    console.log("Greedy fleet simulation", out);
    check(
      fleet.negotiated() === 1 && g.readerProtocol === 2 &&
        g.greedy.rows.length === 35,
      "automatic fleet selection",
    );
    check(
      out.right === 35 && out.wrongMatches === 0 && out.pulses === 35 &&
        out.minutes < 175 &&
        out.status === "applying" && g.handoffPhase === "install",
      JSON.stringify(out),
    );
    check(
      fleet.asked.length === 70 && fleet.asked.every((a) => a.length === 39),
      "every proof needs the complete fleet",
    );
    check(
      commands.every((c, i) =>
        !i ||
        Date.parse(c.started_at) - Date.parse(commands[i - 1].started_at) <
          300000
      ),
      "pulse spacing",
    );
  },
);

for (const fault of ["quiet", "duplicate", "weak", "retry", "disconnect"]) {
  Deno.test(
    "greedy reader protects the handoff on " + fault,
    options,
    async () => {
      const w = await wholeRun({ pots: 4, sensors: 8, handsOff: true });
      const fleet = localFleet(w.target, w.truth, fault);
      const out = await w.drive(), g = w.target.progress;
      check(
        out.pulses === 4 && !out.wrongMatches && g.greedy && out.minutes < 20,
        JSON.stringify(out),
      );
      if (fault === "retry") {
        check(
          out.right === 4 && out.status === "applying" &&
            fleet.asked.some((a) => a.length === 1),
          "only reread the missing sensor",
        );
      } else {
        check(
          out.status === "review" && !g.handoffPhase,
          "unresolved or weak rows never auto-install",
        );
        if (fault === "weak") {
          check(
            out.right === 4 && !g.evidence[1].adaptive &&
              !g.evidence[1].isolated,
            "weak rise proposed for review",
          );
        } else if (fault === "duplicate") {
          check(
            out.right === 2 && g.missing.sort().join() === "1,2",
            "revoke both claims",
          );
        } else {check(
            out.right === 3 && g.missing.join() === "1" &&
              g.evidence[2].isolated,
            "no cascade from one miss",
          );}
      }
    },
  );
}

Deno.test(
  "greedy proposals require repeatable timed raw and VWC readings and two-sided separation",
  options,
  async () => {
    const { scorePulse, greedyMatches } = await import("./greedy.ts");
    const ks = ["B:A", "B:a"];
    const sample = (c: number, v = 0) => ({
      c,
      t: c,
      raw: 2000 + v * 100,
      v: 20 + v,
    });
    const b = Object.fromEntries(ks.map((k) => [k, [sample(1), sample(2)]]));
    const after = (x: number, y: number) => ({
      "B:A": [sample(67003, x), sample(67004, x)],
      "B:a": [sample(67003, y), sample(67004, y)],
    });
    const row = (p: number, x: number, y: number) =>
      scorePulse(p, ks, b, after(x, y), 3, 7003, 67003);
    const early = row(13, .031, .01),
      real = row(79, 1.85, .013),
      peer = row(28, .01, .55);
    for (const rows of [[early, real, peer], [peer, real, early]]) {
      const m = greedyMatches(rows);
      check(
        m.size === 2 && m.get(79) === "B:A" && m.get(28) === "B:a",
        "weak early claim must yield regardless of order",
      );
    }
    check(
      !greedyMatches([row(1, .04, .025)]).size &&
        !greedyMatches([row(1, .04, 0), row(2, .035, 0)]).size,
      "ties in both directions",
    );
    check(!greedyMatches([row(1, .029, 0)]).size, "no guess on noise");
    for (
      const change of ["missing", "early", "repeat", "raw", "reversed", "spike"]
    ) {
      const a = after(.4, 0);
      if (change === "missing") a["B:a"].pop();
      if (change === "early") a["B:A"][0].c--;
      if (change === "repeat") a["B:A"][1].c--;
      if (change === "raw") a["B:A"][1].raw = NaN;
      if (change === "reversed") a["B:A"][1].raw = 1999;
      if (change === "spike") a["B:A"][1] = sample(67004, .01);
      let accepted = false;
      try {
        accepted = !!scorePulse(1, ks, b, a, 3, 7003, 67003).candidate;
      } catch { /* invalid acquisition */ }
      check(!accepted, "unsafe candidate on " + change);
    }
  },
);
