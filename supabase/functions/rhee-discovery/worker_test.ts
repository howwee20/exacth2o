// Drives the real worker against an in-memory database and probe reader.
// Run: deno test --allow-env --allow-net supabase/functions/rhee-discovery/worker_test.ts
// deno-lint-ignore-file no-explicit-any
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
    OWNER_HEALTH_BASE_URL: "http://pi.test/owner-health",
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
let holdRows:any[] = [];
let pairingRows: any[] = [], scheduledRows: any[] = [], experimentRows: any[] = [], assignmentRows: any[] = [];
let traceRows: any[] = [];
// A second, separate machine: its own project, controller, sensors, routes and reader.
const RHEE = { project_id: "22222222-2222-4222-8222-222222222222", device_id: "3100e37ee3205651fe3dd86dafd4dc0c" };
const BENCH = { project_id: "ef09cfa5-2efe-49bb-b628-3272300092f7", device_id: "a3aff410ae08406cbf6a3545df4c7472" };
const benchKeys = ["Q1:1", "Q1:2", "Q1:3", "Q1:4"];
let others: any[] = [], machineRows: any[] = [], accessRows: any[] | null = null, second = false;
const piCalls: { host: string; auth: string; key: string }[] = [], rpcBodies: any[] = [];
const json = (data: unknown, status = 200) => Response.json(data, { status });
type Cmd = Record<string, any>;
let run: Record<string, any>, commands: Cmd[], rpcCalls: number;
let reader: (key: string, n: number) => Response | Promise<Response>;
let rpcMode: "ok" | "committed-then-502" | "lost";
let level: Record<string, number>;
const asked: Record<string, number> = {};
const normal = (key: string) => json({ sensorKey: key, rawValue: level[key] });

function reset(pots: number[], probes = keys) {
  others = [];
  machineRows = [];
  accessRows = null;
  second = false;
  piCalls.length = 0;
  rpcBodies.length = 0;
  for (const k of benchKeys) asked[k] = 0;
  inventoryKeys = probes;
  graphHistoryKeys=[];
  holdRows=[];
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
  experiments: () => experimentRows,
  experiment_assignments: () => assignmentRows,
  device_config_state: () => {
    const config = (list: string[], relay: string, outlets: number) => ({
      pairings: relay === "0x24" ? pairingRows : [],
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
    return scoped(config(inventoryKeys, "0x24", 12), config(benchKeys, "0x20", 4));
  },
  device_runtime_state: () => {
    const state = {
      controller_state: "running",
      state_fresh_until: new Date(Date.now() + 60000).toISOString(),
    };
    return scoped(state, state);
  },
  device_control_executor_status: () => {
    const status = {
      manual_water_enabled: true,
      dry_run: false,
      local_api_reachable: true,
      observed_at: new Date().toISOString(),
    };
    return scoped(status, status);
  },
  // Rhee has twelve confirmed outlets here, the second machine four of its own.
  manual_valve_routes: () =>
    Array.from({ length: 12 }, (_, n) => n + 1).flatMap((n) => {
      const rhee = { pot_number: n, status: "confirmed", relay_address: 36, channel: n };
      if (!second) return [rhee];
      const bench = { ...BENCH, pot_number: n, status: "confirmed", relay_address: 32, channel: n };
      return [{ ...RHEE, ...rhee }, ...(n <= 4 ? [bench] : [])];
    }),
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
    if (op === "gt" && !(Date.parse(cell(row, col)) > Date.parse(value))) return false;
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
    const key = url.searchParams.get("key")!;
    piCalls.push({ host: url.host, auth: req.headers.get("Authorization") ?? "", key });
    return reader(key, ++asked[key]);
  }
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
      client_request_id: b.cmd,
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
  if (req.method === "PATCH") {
    const patch = await req.json();
    for (const row of rows) Object.assign(row, structuredClone(patch));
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
  for (let n = 0; n < limit && !done(); n++) await tick(target);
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
          body: JSON.stringify({ id: RUN, ...body }),
        }),
      )).json();
    await act({ action: "retry" });
    check(run.status === "running", "retry restarts the other pot");
    check(
      run.setup.pots[run.progress.potIndex].pot === 2 &&
        !run.progress.queue.length && run.progress.missing.includes(1),
      "the blanket retry leaves pot 1 unresolved and untouched",
    );
    await until(() => run.progress.phase === "receipt");
    check(commands.length === 2 && commands[1].pot === 2, "only pot 2 pulsed");
    run.status = "review";
    run.progress.missing = [1, 2];
    await act({ action: "retry", repulse: [1] });
    check(run.setup.pots[run.progress.potIndex].pot === 1, "explicit choice");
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
      body: JSON.stringify({ id: RUN, ...body }),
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
  check(!graph.error && graph.keys.length===twoBoards.length-1 && !graphHistoryKeys.includes("B1:A"),"reserved sensors excluded before history read");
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
const rheeRecord = { ...RHEE, label: "Rhee", calibration_enabled: true, single_probe_pattern: "^[A-Z]$", pulse_seconds: 3, single_pulse_seconds: 10, protected_pots: Array.from({ length: 12 }, (_, i) => i + 65), reader_base_url: null, reader_secret: "MATT_OWNER_HEALTH", hold_secret: "EXACTH2O_MANUAL_HOLD_SECRET", default_curve: "matts greenhouse pots" };
const benchRecord = () => ({ ...BENCH, label: "4 Pot Testbed", calibration_enabled: true, disabled_reason: null, single_probe_pattern: null, pulse_seconds: 3, single_pulse_seconds: 5, protected_pots: [], reader_base_url: "https://pi2.test/owner-health", reader_secret: "TESTBED_OWNER_HEALTH", hold_secret: null, default_curve: null });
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
  check(started.run.system === "4 Pot Testbed" && started.run.pulse.single === 5, "the phone is told which system and its pulse lengths");

  await until(() => bench.progress.phase === "pulse", 40, bench);
  check(piCalls.length >= 12 && piCalls.every((c) => c.host === "pi2.test" && c.auth === basic("bench", "bench-pass") && benchKeys.includes(c.key)), "every read went to the second machine's reader with its own credentials");
  await tick(bench);
  check(bench.progress.phase === "receipt" && rpcBodies.length === 1 && rpcBodies[0].run_id === bench.id && rpcBodies[0].expected_valve === "0x20:1", "the pulse is asked for this machine's own valve route: " + JSON.stringify(rpcBodies));
  confirm();
  await tick(bench);
  level["Q1:2"] += 13;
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

Deno.test("a single-pot test uses the machine's own address rule and pulse length", options, async () => {
  twoMachines();
  others = [{ id: "33333333-3333-4333-8333-333333333333", ...BENCH, owner_id: "owner", status: "review", worker_version: 2, revision: 0, dispatch_token: null, lease_until: null, updated_at: new Date().toISOString(), setup: benchSetup([1]),
    progress: { evidence: {}, phase: "review", potIndex: 0, pass: 0, cursor: 0, probes: [], candidates: [], baseline: {}, after: {}, matches: [], missing: [1], coefficients: curve, message: "", command: "", pulseAt: 0 } }];
  const bench = others[0];
  const started = await act({ action: "single", id: bench.id, projectId: BENCH.project_id, pot: 1 });
  check(!started.error && bench.status === "running", "single-pot test starts: " + started.error);
  check(rpcBodies.at(-1).eligible_probes.map((p: any) => p.key).join() === benchKeys.join(), "a machine without the uppercase rule follows its own numbered addresses");
  const seen = (await act({ action: "status", id: bench.id, projectId: BENCH.project_id, detail: true })).run;
  check(seen.trace.single === true && seen.trace.seconds === 5, "the trace records this machine's 5-second test, not Rhee's 10");
  // Rhee keeps its uppercase rule.
  Object.assign(run, { status: "review" });
  Object.assign(run.progress, { phase: "review", missing: [1] });
  inventoryKeys = [...keys, "B1:a", "B1:b"];
  await act({ action: "single", pot: 1 });
  check(rpcBodies.at(-1).run_id === RUN && rpcBodies.at(-1).eligible_probes.map((p: any) => p.key).join() === keys.join(), "Rhee still follows uppercase addresses only: " + JSON.stringify(rpcBodies.at(-1)));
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

Deno.test("switching calibration off stops that machine's run before the valve; the other machine keeps going", options, async () => {
  twoMachines();
  await act({ action: "start", version: 2, projectId: BENCH.project_id, setup: benchSetup([1]) });
  const bench = others[0];
  await until(() => bench.progress.phase === "pulse", 40, bench);
  Object.assign(machineRows[1], { calibration_enabled: false, disabled_reason: "Testbed is being rewired." });
  await tick(bench);
  check(bench.status === "review" && bench.progress.message === "Testbed is being rewired." && rpcBodies.length === 0 && !commands.length, "the run stopped with the reason and no pulse: " + bench.progress.message);
  await until(() => run.progress.phase === "pulse");
  check(run.status === "running", "Rhee carried on to its own baseline");
});

Deno.test("Rhee's saved record reproduces its map and protections", options, async () => {
  twoMachines();
  const shown = (await act({ action: "machine" })).machine;
  check(shown.label === "Rhee" && shown.calibration && shown.map.length === 100, "Rhee is the default system with its 100-pot map");
  check(shown.map[64].status === "protected" && shown.map[62].status === "unresolved" && shown.map[0].relayAddress === 36 && shown.map[0].channel === 1, "Pan's pots stay protected and pot 63 unresolved");
  check(shown.pulseSeconds === 3 && shown.singlePulseSeconds === 10 && shown.defaultCurve === "matts greenhouse pots", "Rhee's pulse lengths and curve are unchanged");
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
  check((await act({ action: "record" })).error === "Rhee project access is required.", "no Rhee access, no Rhee record");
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
