import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { compileControlPlan, inventoryFromDeviceConfig } from "../experiment-builder/experiment-policy.mjs";
import { normalizedValveKey } from "../_shared/installation-field-map.mjs";
import { autopairReadiness } from "../_shared/autopair-readiness.mjs";
import {
  isProjectId,
  loadMachine,
  machineDevice,
  shownMachine,
} from "../_shared/machines.mjs";
import type { Machine } from "../_shared/machines.d.mts";
import {
  potHolders,
  reportedPairings,
  shownStudyName,
  studyHolds,
} from "../_shared/pot-availability.mjs";
import {
  type Choice,
  clearResponse,
  type Coverage,
  coverage,
  type CoverageDecision,
  coverageGap,
  type Match,
  type Pair,
  type Probe,
  rankResponses,
  type ReadNote,
  type ReadState,
  type Rise,
  route,
  type Sample,
  sensorId,
  type Setup,
  validateSetup,
  valveId,
  withDecision,
} from "./model.ts";
import { appendCapture, openingSamples, sinceRecheck, latestThree, RECHECK_MS, type OpeningWatch } from "./trial-clock.ts";
import { isRunId, SAVED_STATUSES, savedRecord } from "./record.ts";
import {autoPairPolicy,twoSweep} from "../_shared/two-sweep.mjs";
import {adaptivePolicy, adaptiveSweep} from "../_shared/adaptive-sweep.mjs";
import type {AdaptiveEvidence} from "../_shared/adaptive-sweep.d.mts";
import { type HeldMatch, inspectWindow, isolatedResponse, LATE_MS, type WeakSignal } from "./window-review.ts";
import { greedyMatches, type GreedyRow, scorePulse } from "./greedy.ts";
type Phase =
  | "baseline"
  | "pulse"
  | "receipt"
  | "observe"
  | "review"
  | "apply"
  | "monitor";
// Live readings of every sensor outside an experiment. This mode has no path to a valve command.
type Watch = {
  startedAt: number;
  until: number; // stops itself; a forgotten phone must not keep the reader busy
  by: string;
  paused?: boolean;
  probes: Probe[]; // no controller pairing: read one at a time through the bench reader
  scheduled: string[]; // paired but idle: the controller already records these on its schedule
  cursor: number;
  sweeps: number;
  sweepStarted: number;
  sweepMs?: number;
  syncedAt: number; // newest scheduled reading already copied in
  samples: Record<string, Sample[]>;
  reads: Record<string, ReadNote>;
};
const WATCH_KEEP = 40; // readings kept per sensor
// Leave the reader free between probes so scheduled measurements keep their cadence.
const WATCH_YIELD_MS = Number(Deno.env.get("RHEE_WATCH_YIELD_MS") ?? 1500);
type Trace = {
  pot: number; seconds: number; single?: boolean; command: string;
  before: Record<string, Sample[]>; after: Record<string, Sample[]>;
  queuedAt: number; openedAt?: number; closedAt?: number; acknowledgedAt?: number;
  baselinePasses?:number; recheckAt?:number; comparisonPasses?: number;
  // Every identity that was eligible, with the outcome of its last read. Absent on older traces.
  eligible?: string[]; reads?: Record<string, ReadNote>; decisions?: CoverageDecision[];
};
type FieldPlan = {
  pots: number[];
  field: { pot: number; key: string; before: number; after: number }[];
};
type Progress = {
  intent?: {draft: Record<string, unknown>; alerts?: {enabled:boolean; bounds:{min:string; max:string}|null}; experimentId?: string; revision?: string; phase:"pairing"|"creating"};
  // Only a new, explicitly submitted create request can opt in. No session token is saved.
  handoffVersion?: 1;
  handoffPhase?: "install" | "launch";
  handoffError?: string;
  experimentSlug?: string;
  adaptiveVersion?: 1;
  greedy?: {version: 1; rows: GreedyRow[]};
  // Only new AutoPair-and-create requests opt in. Saved decisions keep their original review policy.
  verifySettling?: true;
  rule?:2; readerProtocol?:1|2; localSweep?:string; timing?: 1; openingWatch?: OpeningWatch;
  // Opt in at creation. Never change the continuation policy of an in-flight run.
  continueOnMiss?: boolean;
  // One new baseline per outlet after a verified refusal before opening.
  automaticWaits?: Record<number, string>;
  // The machine reports each pulse's own ON and OFF times (controller and command program 0.6+).
  outputTiming?: boolean;
  // Sensor adapters left out when the run started. The same set holds for the whole run, so a
  // health flag that flickers cannot change which sensors a pot is judged against.
  darkAtStart?: string[];
  selectedValves?: Record<number, string>;
  // Physical outlet => most recent fault or verified, explicitly requested retest in this run.
  valveChecks?: Record<string, { at: number; why?: string }>;
  deferred?: Record<number, { candidate?: Match; seen: string[] }>;
  // An unanswered pulse can still account for a later unbound probe. Keep its
  // dependent observations out of matches and out of the install payload.
  unanswered?: number[];
  pending?: Record<number, HeldMatch & { checked?: boolean }>;
  settling?: { checkFlat?: true; seen?: string[]; rounds: number; unsteady?: number; earlier: Record<string, Sample[]>; after: number };
  quietUntil?: number; // no baseline is read before this: an earlier pulse's water may still be arriving
  loose?: Record<string, number>; // sensors that rose in a pot's window without becoming that pot's match
  output?: { pot: number; requestedMs: number; confirmedMs: number; reportLagMs: number };
  sequence?: boolean;
  installNext?: boolean; // the controller takes 19 pairings at a time
  outageAt?: number; // start of the outage this run is waiting through
  // Sensors the operator chose to continue without, because they stopped giving readings.
  leftOut?: { key: string; by: string; at: number }[];
  series?: { startedAt: number; known: string[] };

  singlePot?: number;
  lastPot?: number;
  openedAt?: number;
  archive?: Trace;
  phase: Phase;
  evidence?: Record<
    number,
    { isolated?: true; weak?: WeakSignal; flatCheck?: true; rises: Rise[]; complete: boolean; reason: string; postVwc?: number[]; firstRiseMs?: number; coverage?: Coverage; adaptive?: AdaptiveEvidence }
  >;
  watch?: Watch;
  reads?: Record<string, ReadNote>; // last outcome for every eligible probe
  coverage?: Coverage; // snapshot at the last hold or verdict
  decisions?: CoverageDecision[];
  queue?: number[];
  baselineRetries?: number;
  potIndex: number;
  pass: number;
  cursor: number;
  probes: Probe[];
  candidates: string[];
  baseline: Record<string, Sample[]>;
  after: Record<string, Sample[]>;
  matches: Match[];
  missing: number[];
  coefficients: number[];
  message: string;
  command: string;
  pulseAt: number;
  batch?: string;
  acknowledgedAt?: number;
  intakeAt?: number;
  tries?: number; // attempts on the probe at `cursor`
  reread?: number; // the pass (1 or 2) whose silent sensors were already asked a second time
  streak?: number; // failed reads in a row, across probes
  holds?: number; // reader outages in a row
  holdUntil?: number;
  unsure?: string[]; // faulted (not silent) during discovery; kept as candidates
  fill?: string[]; // candidates still short of three readings after pass 3
  readMs?: number;
  issues?: Issue[];
  // carried: known before this run began. reported: the controller's own fault report, which it clears itself.
  unconfirmed?: { pot: number; at: number; why: string; carried?: boolean; reported?: boolean }[];
  flagged?: { pot: number; reason: string }[]; // pots the operator went on without
  repulse?: number[];
};
type Issue = {
  t: number;
  probe: string;
  phase: Phase;
  pass: number;
  pot?: number;
  reason: string;
};
type Read = { raw: number; capturedAt?: number } | { silent: true } | {
  fault: string;
  state: ReadState;
  fatal?: boolean;
};
const READ_BUDGET_MS = 40_000;
// The controller allows 5 seconds for lookup and 35 for capture. Leave room for transport.
const PROBE_TIMEOUT_MS = 45_000;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const clock = (t: number) =>
  new Date(t).toLocaleTimeString("en-US", { timeZone: "America/Detroit" });
type Run = {
  id: string;
  project_id: string;
  device_id: string;
  owner_id: string;
  status: string;
  setup: Setup;
  progress: Progress;
  revision: number;
  worker_version: number;
  field_continuation?: FieldPlan;
  dispatch_token?: string;
  lease_until: string | null;
  updated_at: string;
};
const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);
const table = () => db.from("rhee_discovery_runs");
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, x-client-info, content-type",
  "Cache-Control": "no-store",
};
const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: cors });
const msg = (e: unknown) => e instanceof Error ? e.message : String(e);
// A short outage (controller check-in or database reply). Nothing was decided and nothing was queued.
class Outage extends Error {}
const OUTAGE_MS = 15 * 60_000;
function requireData<T>(
  r: { data: T; error: { message: string; code?: string } | null },
): NonNullable<T> {
  // An answer from the database carries a code. No code means the reply itself was lost.
  if (r.error) throw r.error.code ? Error(r.error.message) : new Outage("Waiting for the database.");
  return r.data as NonNullable<T>;
}
// One outlet at a time.
const oneByOne = (g: Progress) => g.sequence === true && !g.singlePot;
const neverStops = (g: Progress) => g.continueOnMiss === true && g.rule === 2 && oneByOne(g) && !g.series;
// Time limits follow the real pace: a full pass over 85 sensors takes about 7 minutes.
// Explicit retries can release a pending observation recorded by an older matcher.
// Keep these mixed-policy batches in review even when the retry itself was strong.
const reviewPots = (g: Progress) => g.matches.filter(m =>
  g.handoffError || g.evidence?.[m.pot]?.isolated || (g.adaptiveVersion === adaptivePolicy.version && (g.evidence?.[m.pot]?.adaptive?.review ?? true))
).map(m => m.pot);
const passMs = (g: Progress) => g.candidates.length * (g.readMs ?? 0) * 1.25;
const baselineAgeMs = (g: Progress) => Math.max(15 * 60_000, 1.5 * passMs(g));
const observeMs = (g: Progress) => Math.max(30 * 60_000, (g.settling ? 16 : 5) * passMs(g) + 10 * 60_000);
// Every query names the machine. One machine's run, readings and commands are never another's.
const machineFor = (projectId: string, deviceId: string) =>
  loadMachine(db, projectId, deviceId, Deno.env.toObject()) as Promise<Machine>;
async function current(m: Machine) {
  return requireData(
    await table().select("*").eq("project_id", m.projectId).eq(
      "device_id",
      m.deviceId,
    )
      .in("status", ["running", "review", "applying", "ready"]).maybeSingle(),
  ) as Run | null;
}
// A finished run of this machine, for reading only. Changing actions never see it: they all
// work on `current(m)`, which holds open runs alone.
async function saved(m: Machine, id: unknown) {
  if (!isRunId(id)) return null;
  return requireData(
    await table().select("*").eq("id", id).eq("project_id", m.projectId)
      .eq("device_id", m.deviceId).in("status", [...SAVED_STATUSES]).maybeSingle(),
  ) as Run | null;
}
function joinedTrace(g:Progress){
  const opening=openingSamples(g.openingWatch,g.openedAt);
  return Object.fromEntries(g.candidates.map(k=>[k,[...(opening[k]??[]),...(g.settling?.earlier[k]??[]),...(g.after[k]??[])]]));
}
function twoSweepPreview(g: Progress) {
  const trace=joinedTrace(g);
  return g.candidates.flatMap(key=>{
    const b=g.baseline[key],p=trace[key]?.at(-1);
    if(b?.length!==2||!p)return [];
    const delta=p.v-(b[0].v+b[1].v)/2, rawDelta=(p.raw??0)-((b[0].raw??0)+(b[1].raw??0))/2;
    return delta>0 ? [{key,delta,rawDelta}] : [];
  }).sort((a,b)=>b.delta-a.delta).slice(0,5);
}
function liveTrace(r: Run, m: Machine): Trace | null {
  const g = r.progress, pot = r.setup.pots[g.potIndex]?.pot;
  if (!pot) return null;
  const single = g.singlePot === pot;
  return {
    pot, seconds: single ? m.singlePulseSeconds : m.pulseSeconds, single,
    command: g.command,
    before: g.baseline, after: g.rule===2 && g.openingWatch ? joinedTrace(g) : g.timing && !g.openingWatch?.initialized && g.openingWatch?.command === g.command ? openingSamples(g.openingWatch,g.openedAt) : g.after, queuedAt: g.pulseAt || 0,
    ...(g.rule===2 ? {baselinePasses:2,comparisonPasses:2,recheckAt:g.openingWatch?.due}: g.series ? { comparisonPasses: 2 } : {}),
    openedAt: g.openedAt, closedAt: g.openingWatch?.closedAt, acknowledgedAt: g.acknowledgedAt,
    eligible: g.rule===2 ? g.candidates : g.probes.map((p) => p.key), reads: g.reads, decisions: g.decisions,
  };
}
const postPasses = (g: Progress) => g.rule===2 ? 2 : g.series ? 3 : g.singlePot ? 4 : 3;
function covered(g: Progress, post = 0): Coverage {
  const out = new Set(g.leftOut?.map((p) => p.key));
  return coverage(
    (g.rule===2 ? g.candidates : g.probes.map((p) => p.key)).filter((key) => !out.has(key)),
    g.baseline,
    g.after,
    g.reads,
    { baseline: g.rule===2?2:3, post },
    g.decisions,
  );
}
// While running, coverage is live. Afterwards it is the snapshot taken at the hold or verdict;
// runs saved before snapshots existed still hold their last readings.
function shownCoverage(r: Run): Coverage | null {
  const g = r.progress;
  if (r.status === "running") {
    return covered(g, g.phase === "observe" ? (g.series ? 2 : postPasses(g)) : 0);
  }
  // A two-sweep run may hold after its first pass. Only probes missing on the
  // completed pass can be omitted. A responding probe is not missing a future sweep.
  if (g.rule === 2 && r.status === "review" && /^Missing reading(?: from |\. Held pot )/.test(g.message)) {
    const baseline = g.message.includes("during this baseline.");
    const points = baseline ? g.baseline : g.after;
    const omitted = new Set(g.leftOut?.map(p => p.key));
    const required = Math.min(2, g.pass + 1);
    const short = g.candidates.filter(key => !omitted.has(key) && (points[key]?.length ?? 0) < required);
    return {...covered(g, baseline ? 0 : required), short};
  }
  if (g.rule === 2 && r.status === "review" && g.leftOut?.length && g.message.startsWith("Continuing without ")) {
    return {...covered(g), short:[]};
  }
  if (g.coverage) return g.coverage;
  if (!Object.keys(g.baseline ?? {}).length && !g.reads) return null;
  return covered(g, Object.keys(g.after ?? {}).length ? postPasses(g) : 0);
}
// Compact for a phone that polls every few seconds: [time, raw] pairs, capture time when known.
function shownWatch(r: Run, detail: boolean) {
  const w = r.progress.watch;
  if (!w) return undefined;
  const live = r.status === "running" && r.progress.phase === "monitor";
  const keys = [...w.probes.map((p) => p.key), ...w.scheduled];
  return {
    live,
    paused: w.paused === true,
    startedAt: w.startedAt,
    until: w.until,
    sweeps: w.sweeps,
    sweepMs: w.sweepMs,
    cursor: w.cursor,
    probing: w.probes.length,
    scheduled: w.scheduled.length,
    reporting: keys.filter((k) => w.samples[k]?.length).length,
    keys: detail ? keys : undefined,
    coefficients: detail ? r.progress.coefficients : undefined,
    samples: detail
      ? Object.fromEntries(
        Object.entries(w.samples).filter(([k]) => keys.includes(k)).map((
          [k, list],
        ) => [k, list.map((s) => [s.c ?? s.t, s.raw, s.c ? 1 : 0])]),
      )
      : undefined,
    quiet: detail
      ? Object.fromEntries(
        Object.entries(w.reads).filter(([k, n]) =>
          keys.includes(k) && n.state !== "ok" && !w.samples[k]?.length
        ).map(([k, n]) => [k, n.state]),
      )
      : undefined,
  };
}
function blindBoards(g: Progress, c: Coverage) {
  g.coverage = c;
  const list = c.boards.filter((b) => c.blind.includes(b.board));
  return Error(
    list.map((b) =>
      "Board " + b.board + " did not answer: 0 of " + b.eligible +
      " eligible probes returned a reading."
    ).join(" ") +
      " Autopair cannot tell an unused board from an unreadable one, so it stopped before watering." +
      " Check that the board is connected and its other sensors are reporting, then retry, or confirm the board is unused.",
  );
}
const visible = (
  r: Run | null,
  m: Machine,
  uid: string,
  admin = false,
  detail = false,
) =>
  r
    ? {
      id: r.id,
      projectId: r.project_id,
      deviceId: r.device_id,
      system: m.label,
      pulse: { seconds: m.pulseSeconds, single: m.singlePulseSeconds },
      owner: r.owner_id === uid,
      // Private experiment fields must never be returned to another observer or in a saved trace.
      ...(r.owner_id === uid && r.progress.intent && !SAVED_STATUSES.includes(r.status as typeof SAVED_STATUSES[number])
        ? {intent:r.progress.intent} : {}),
      canClose: admin || r.owner_id === uid,
      updatedAt: r.updated_at,
      workerVersion: r.worker_version,
      sequence: r.progress.sequence === true,
      continueOnMiss: r.progress.continueOnMiss === true,
      // A held observation is re-evaluated when the source is identified. It
      // is not itself a request to pulse another outlet.
      reviewPots: reviewPots(r.progress),
      handsOff: !!r.progress.handoffVersion && !r.progress.handoffError,
      handoffError: r.progress.handoffError,
      pendingPots: Object.keys(r.progress.pending ?? {}).map(Number),
      retryRevision: r.progress.continueOnMiss && r.status === "review" ? r.revision : undefined,
      settling: !!r.progress.settling,
      waitUntil: r.status === "running" && r.progress.phase === "baseline" ? r.progress.quietUntil : undefined,
      output: r.progress.output,
      singlePot: r.progress.series ? undefined : r.progress.singlePot,
      continuation: r.field_continuation ? {
        ...r.field_continuation,
        startedAt: r.progress.series?.startedAt,
        canStart: r.status === "review" && (!r.progress.series ||
          (!r.progress.pulseAt && !r.progress.unconfirmed?.length && !!nextSeriesPot(r))),
      } : undefined,
      lastPot: r.progress.lastPot,
      trace: detail ? liveTrace(r, m) : undefined,
      evidence: r.progress.evidence ?? {},
      flagged: r.progress.flagged ?? [],
      coverage: shownCoverage(r),
      decisions: r.progress.decisions ?? [],
      leftOut: r.progress.leftOut?.map((p) => p.key) ?? [],
      watch: shownWatch(r, detail),
      preview: r.progress.phase === "observe"
        ? r.progress.rule===2 ? twoSweepPreview(r.progress) : rankResponses(
          r.progress.baseline,
          r.progress.timing && !r.progress.openingWatch?.initialized ? openingSamples(r.progress.openingWatch,r.progress.openedAt) : r.progress.after,
          r.progress.candidates,
        ).filter((rise) => !r.progress.matches.some((match) => match.sensorKey === rise.key)).slice(0, 5)
        : [],
      status: r.status,
      setup: r.setup,
      message: r.progress.message,
      recheckAt: r.progress.timing && r.progress.phase === "observe" ? r.progress.openingWatch?.nextPass ?? r.progress.openingWatch?.due : undefined,
      phase: !r.progress.timing && !r.progress.singlePot && r.progress.phase === "observe" &&
          Date.now() - (r.progress.acknowledgedAt ?? 0) < 60000
        ? "soak"
        : r.progress.phase,
      soakUntil: !r.progress.timing && r.progress.phase === "observe"
        ? (r.progress.acknowledgedAt ?? 0) + 60000
        : undefined,
      scan: ["baseline", "observe"].includes(r.progress.phase)
        ? {
          pass: r.progress.pass + 1,
          done: r.progress.cursor,
          total: r.progress.candidates.length
            ? (r.progress.pass < (r.progress.phase === "observe" ? postPasses(r.progress) : r.progress.rule===2?2:3)
              ? r.progress.candidates.length
              : r.progress.fill?.length ?? 0)
            : r.progress.probes.length,
          answering: r.progress.candidates.length ||
            Object.keys(r.progress.baseline).length,
          readMs: r.progress.readMs,
          holdUntil: r.progress.holdUntil,
        }
        : undefined,
      issues: r.progress.issues ?? [],
      unconfirmed: r.progress.unconfirmed ?? [],
      pot: r.setup.pots[r.progress.potIndex]?.pot,
      finished: Object.keys(r.progress.evidence ?? {}).length,
      matches: r.progress.matches,
      missing: r.progress.missing,
    }
    : null;
async function sensorInventory(machine: Machine) {
  const project = machine.projectId, device = machine.deviceId;
  const [cf, es, as] = await Promise.all([
    db.from("device_config_state").select(
      "pairings,sensors,valves,calibrations,config_hash,updated_at",
    ).eq("project_id", project).eq("device_id", device).single(),
    db.from("experiments").select("id,name,current_revision_id,visible_to_roles").eq(
      "project_id",
      project,
    ).in("status", [
      "published_sensing",
      "active",
      "activating",
      "activation_failed",
    ]),
    db.from("experiment_assignments").select(
      "experiment_id,revision_id,pairing_name,sensor_key_snapshot,valve_key_snapshot,pot_number",
    ).eq("project_id", project),
  ]);
  const config=requireData(cf), active=requireData(es), rows=requireData(as);
  const assignments = rows.filter((a) =>
    active.some((e) =>
      e.id === a.experiment_id && e.current_revision_id === a.revision_id
    )
  );
  const names = new Set(assignments.map((a) => a.pairing_name));
  const occupiedSensors = new Set(
    assignments.map((a) => a.sensor_key_snapshot),
  );
  const occupiedValves = new Set(
    assignments.map((a) => normalizedValveKey(a.valve_key_snapshot)),
  );
  const occupiedPots = new Set(assignments.map((a) => a.pot_number));
  const recordingRows=requireData(await db.rpc("autopair_recording_holds",{p_project: project,p_device:device}));
  for(const h of recordingRows as {pot_number:number|null;sensor_key:string|null}[]) {
    if(h.sensor_key) occupiedSensors.add(h.sensor_key);
    if(h.pot_number!=null) {
      occupiedPots.add(h.pot_number);
      const on=machine.map.find(p=>p.pot===h.pot_number);
      if(on?.relayAddress!=null && on.channel!=null) occupiedValves.add(normalizedValveKey(on.relayAddress+":"+on.channel));
    }
  }
  const pairs: Pair[] = config.pairings;
  for (const p of pairs) {
    if (names.has(p.name)) {
      occupiedSensors.add(sensorId(p));
      occupiedValves.add(valveId(p));
    }
  }
  // The same availability rule the portal's pickers use. It also names the study that holds a pot.
  const holds = studyHolds(active.map((e) => ({
    id: e.id,
    name: shownStudyName(e),
    status: "active",
    assignments: assignments.filter((a) => a.experiment_id === e.id),
  })));
  return {
    machine,
    config,
    pairs,
    occupiedSensors,
    occupiedValves,
    occupiedPots,
    holds,
    // Sensor adapters that are not answering; filled in from the controller's report by inventory().
    darkAdapters: new Set<string>(),
  };
}
const RUNTIME_COLUMNS = "controller_state,state_fresh_until,raw_status";
const EXECUTOR_COLUMNS = "executor_version,sync_ready,manual_water_enabled,dry_run,local_api_reachable,observed_at";
function pulseHold(machine: Machine, runtime: Inventory["runtime"], executor: Inventory["executor"]) {
  if (!executor?.manual_water_enabled || Deno.env.get("RHEE_DISCOVERY_PULSES_ENABLED") !== "1" ||
      Deno.env.get("CONTROL_COMMAND_INTAKE_ENABLED") !== "1") return "Timed pulses are disabled on " + machine.label + ".";
  if (executor.sync_ready !== true) return "Controller settings sync is unavailable on " + machine.label + ".";
  if (!reportsOutputTiming(runtime, executor))
    return machine.label + " needs verified valve timing from controller 0.6.0 or later before AutoPair can start.";
  if (machine.pulseSeconds !== autoPairPolicy.pulseSeconds || machine.singlePulseSeconds !== autoPairPolicy.pulseSeconds)
    return "AutoPair pulse settings have not synchronized.";
}
// A successful legacy receipt cannot establish electrical shutoff. Require
// the current executor and the controller's timing capability on every device.
function supportsRunningSetup(executor: Inventory["executor"]) {
  const version = /^exacth2o-control-executor\/(\d+)\.(\d+)\.\d+(?:\+.*)?$/.exec(executor?.executor_version ?? "");
  return !!version && (+version[1] > 0 || +version[2] >= 7);
}
function reportsOutputTiming(runtime: Inventory["runtime"], executor: Inventory["executor"]) {
  const version = /^exacth2o-control-executor\/(\d+)\.(\d+)\.\d+(?:\+.*)?$/.exec(executor?.executor_version ?? "");
  return runtime?.raw_status?.valve_lock?.pulse_timing === 1 && !!version && (+version[1] > 0 || +version[2] >= 6);
}
/** What the portal shows before a run: the same checks the server refuses with. */
function readerHold(machine: Machine) {
  return machine.quiet ? machine.label + " is not reporting right now." : machine.label + " needs a probe reader before AutoPair can start.";
}
async function readinessFor(machine: Machine) {
  const project = machine.projectId, device = machine.deviceId;
  const [rt, ex] = await Promise.all([
    db.from("device_runtime_state").select(RUNTIME_COLUMNS)
      .eq("project_id", project).eq("device_id", device).maybeSingle(),
    db.from("device_control_executor_status").select(EXECUTOR_COLUMNS)
      .eq("project_id", project).eq("device_id", device).maybeSingle(),
  ]);
  const runtime = requireData(rt), executor = requireData(ex);
  const state = autopairReadiness({ label: machine.label, runtime, executor });
  const hold = state.ready && pulseHold(machine, runtime!, executor!);
  if (hold) return {...state, ready: false, reasons: [hold]};
  // A machine can still have a fresh heartbeat after the reported probe reader address expires.
  if (state.ready && !machine.reader) return {...state, ready:false, reasons:[readerHold(machine)]};
  return state;
}
async function inventory(machine: Machine) {
  const project = machine.projectId, device = machine.deviceId;
  const [sensors, rt, ex, cs] = await Promise.all([
    sensorInventory(machine),
    db.from("device_runtime_state").select(RUNTIME_COLUMNS)
      .eq("project_id", project).eq("device_id", device).single(),
    db.from("device_control_executor_status").select(EXECUTOR_COLUMNS)
      .eq("project_id", project).eq("device_id", device).single(),
    db.from("commissioning_sessions").select("run_id").eq("project_id", project)
      .eq("device_id", device).eq("active", true).limit(1),
  ]);
  if (requireData(cs).length) throw Error("Another Autopair session is open on " + machine.label + ".");
  // A controller that is not running takes no readings, so its report of silent adapters means nothing.
  const runtime = requireData(rt), dark = String(runtime.controller_state ?? "").toLowerCase() === "running" ? runtime.raw_status?.sensor_boards_dark : null;
  return {...sensors, runtime, executor:requireData(ex),
    darkAdapters: new Set<string>(Array.isArray(dark) ? dark.filter((board: unknown) => typeof board === "string") : [])};
}
// Events use physical valve routes, independently of any proposed sensor-to-pot match.
async function calibrationGraph(r: Run, m: Machine) {
  const project = m.projectId, device = m.deviceId;
  const inventoryNow = await sensorInventory(m);
  // Reading saved history is independent of eligibility to test or match a probe.
  const keys = [...new Set<string>(inventoryNow.config.sensors.flatMap(
    (s: {boardSerialId?:string;address?:string}) =>
      s.boardSerialId && s.address ? [s.boardSerialId+":"+s.address] : [],
  ))];
  const paired = new Set(inventoryNow.pairs.map(sensorId));
  const routes = new Map<string, number>();
  for (const {pot} of [...r.setup.pots, ...(r.setup.existing ?? [])]) {
    const key = normalizedValveKey(route(m.map, pot).key);
    if (key && !inventoryNow.occupiedValves.has(key)) routes.set(key, pot);
  }
  const asOf = Date.now(), since = asOf - 86400000, iso = new Date(since).toISOString();
  const [history, holds, commands, automatic] = await Promise.all([
    db.rpc("rhee_calibration_history", {rid:r.id, eligible:keys, scheduled:keys.filter(k => paired.has(k)), since_ms:since}),
    db.from("manual_hold_sessions").select("id,relay_address,channel,status,end_reason,started_at,ended_at")
      .eq("project_id", project).eq("device_id", device).gte("started_at",iso).in("status",["open","closed"]).order("started_at",{ascending:false}),
    db.from("project_control_commands").select("id,result").eq("project_id", project).eq("device_id", device)
      .eq("command_type","manual_water").eq("status","succeeded").gte("requested_at",iso).order("requested_at",{ascending:false}),
    db.from("valve_events").select("event_id,valve_key,device_recorded_at,duration_ms").eq("project_id",project).eq("device_id",device)
      .eq("action","open").eq("source_class","automatic").in("valve_key", [...routes.keys()].flatMap(k => {
        const [relay,channel] = k.split(":"); return [k,"0x"+Number(relay).toString(16)+":"+channel];
      })).gte("device_recorded_at",iso).order("device_recorded_at",{ascending:false}),
  ]);
  const events: {id:string;pot:number;at:number;end?:number;source:string}[] = [];
  for(const h of requireData(holds)) {
    const pot = routes.get(h.relay_address+":"+h.channel);
    if (!pot || (h.status === "closed" && !["released","expired","continuous_limit","preempted","controller_stop"].includes(h.end_reason))) continue;
    events.push({id:h.id, pot, at:Date.parse(h.started_at), ...(h.ended_at ? {end:Date.parse(h.ended_at)} : {}), source:"Manual hold"});
  }
  for (const cmd of requireData(commands)) {
    if (cmd.result?.dryRun !== false || !Array.isArray(cmd.result.pulses)) continue;
    for (const p of cmd.result.pulses) {
      if (p?.ok !== true || !String(p.pulseId).startsWith(cmd.id+":")) continue;
      const pot = routes.get(normalizedValveKey(String(p.pulseId).slice(cmd.id.length+1)) ?? "");
      const at = Date.parse(p.outputTiming?.onAt ?? p.startedAt);
      if (pot && Number.isFinite(at) && at >= since) {
        const closed=Date.parse(p.closedAt);
        events.push({id:p.pulseId,pot,at,...(Number.isFinite(closed) && closed>=at?{end:closed}:{}),source:"Valve pulse"});
      }
    }
  }
  for (const e of requireData(automatic)) {
    const pot = routes.get(normalizedValveKey(e.valve_key) ?? ""), at = Date.parse(e.device_recorded_at);
    if (pot && Number.isFinite(at)) events.push({id:e.event_id,pot,at,source:"Controller watering"});
  }
  return {keys, samples:requireData(history), coefficients:r.progress.coefficients, asOf, events:events.sort((a,b)=>a.at-b.at)};
}
type Inventory = Awaited<ReturnType<typeof inventory>>;
function checkSelection(i: Inventory, setup: Setup, installed: Match[] = []) {
  for (const choice of setup.pots) {
    const v = route(i.machine.map, choice.pot),
      vk = normalizedValveKey(v.key);
    const holders = potHolders(
      choice.pot,
      i.holds,
      reportedPairings(i.pairs),
      i.machine.map,
    );
    if (
      holders.length || i.occupiedPots.has(choice.pot) ||
      i.occupiedValves.has(vk)
    ) {
      throw Error(
        holders.length
          ? "Pot " + choice.pot + " is in use by " +
            holders.map((h: { name: string }) => h.name).join(", ") + "."
          : "Pot " + choice.pot + " is reserved by an active experiment.",
      );
    }
    // The physical valve is the pot's identity. Another valve may carry this pot's number in an
    // older controller name; that is a label and does not make this pot paired.
    const owners = i.pairs.filter((p) => valveId(p) === vk);
    if (owners.length > 1) {
      throw Error(
        "Pot " + choice.pot + " has more than one controller pairing: " +
          owners.map((p) => p.name).join(", ") + ".",
      );
    }
    if (
      owners.length && !setup.retest &&
      !(owners.length === 1 &&
        installed.some((m) =>
          m.pot === choice.pot && m.name === owners[0].name &&
          m.sensorKey === sensorId(owners[0]) && valveId(owners[0]) === vk
        ))
    ) {
      throw Error(
        "Pot " + choice.pot +
          " already has a controller pairing. Use the existing pairing in experiment setup.",
      );
    }
    if (
      !i.config.valves.some((val: { relayAddress: string; address: string }) =>
        normalizedValveKey(val.relayAddress + ":" + val.address) === vk
      )
    ) {
      throw Error(
        "Valve for pot " + choice.pot +
          " is missing from controller inventory.",
      );
    }
  }
  const curve = i.config.calibrations.find((c: { name: string }) =>
    c.name === setup.curve
  );
  if (!curve) throw Error("Choose an installed soil curve.");
  const coefficients = String(curve.polynomialCoefficientsCommaDelimited).split(
    ",",
  ).map((s) => s.trim() ? Number(s) : NaN);
  if (!coefficients.length || !coefficients.every(Number.isFinite)) {
    throw Error("The soil curve has invalid coefficients.");
  }
  return coefficients;
}
// No pulse while the machine is closing its valves, stale or missing a relay board: the same reasons the portal shows.
// A sensor adapter that is not answering does not stop the machine; its probes are left out of the run instead.
function checkController(i: Inventory) {
  const readiness = autopairReadiness({ label: i.machine.label, runtime: i.runtime, executor: i.executor });
  if (!readiness.ready) throw new Outage(readiness.reasons.join(" "));
}
function probes(i: Awaited<ReturnType<typeof sensorInventory>>): Probe[] {
  const used = new Set(
    i.pairs.filter((p) => i.occupiedValves.has(valveId(p))).map(sensorId),
  );
  const seen = new Set<string>();
  return i.config.sensors.flatMap(
    (s: { id: number; boardSerialId: string; address: string }) => {
      const key = s.boardSerialId + ":" + s.address;
      if (
        !s.boardSerialId || !s.address || used.has(key) ||
        i.occupiedSensors.has(key) || i.darkAdapters.has(s.boardSerialId)
      ) return [];
      if (seen.has(key)) {
        throw Error("Duplicate sensor identity in controller inventory.");
      }
      seen.add(key);
      return [{ id: s.id, key }];
    },
  );
}
// Never throws for a read problem: the caller decides whether one probe or the reader is at fault.
function unpairedProbes(inventory: Awaited<ReturnType<typeof sensorInventory>>): Probe[] {
  const paired = new Set(inventory.pairs.map(sensorId));
  return probes(inventory).filter(probe => !paired.has(probe.key));
}
// A retest reads every sensor outside an experiment, so a saved pairing can be confirmed or found wrong.
const runProbes = (setup: Setup, i: Awaited<ReturnType<typeof sensorInventory>>, g?: Progress) => {
  const out = new Set(g?.leftOut?.map((p) => p.key));
  return (setup.retest ? probes(i) : unpairedProbes(i)).filter((p) => !out.has(p.key));
};
// Water that was not this trial's own pulse can make the wrong sensor rise.
async function otherWatering(r: Run, i: Inventory) {
  const g = r.progress, since = new Date(g.pulseAt).toISOString();
  const [holds, commands, automatic] = await Promise.all([
    db.from("manual_hold_sessions").select("id,relay_address,channel").eq("project_id", r.project_id)
      .eq("device_id", r.device_id).gte("started_at", since),
    db.from("project_control_commands").select("client_request_id,payload").eq("project_id", r.project_id)
      .eq("device_id", r.device_id).eq("command_type", "manual_water")
      .in("status", ["accepted", "running", "succeeded"]).gte("requested_at", since),
    db.from("valve_events").select("event_id,valve_key").eq("project_id", r.project_id)
      .eq("device_id", r.device_id).eq("action", "open").eq("source_class", "automatic")
      .gte("device_recorded_at", since),
  ]);
  // An experiment's own valves cannot reach a sensor this run reads.
  const inExperiment = (key: unknown) => {
    const valve = normalizedValveKey(key);
    return valve !== null && i.occupiedValves.has(valve);
  };
  return requireData(holds).some((h) => !inExperiment(h.relay_address + ":" + h.channel)) ||
    requireData(commands).some((c) => {
      const valves = c.payload?.valve_keys;
      return c.client_request_id !== g.command &&
        !(Array.isArray(valves) && valves.length > 0 && valves.every(inExperiment));
    }) ||
    requireData(automatic).some((e) => !inExperiment(e.valve_key));
}
const noReader = (m: Machine) => m.quiet
  ? new Outage("Waiting for " + m.label + " to report in.")
  : Error(m.label + " probe access is unavailable.");
async function rawProbe(probe: Probe, m: Machine): Promise<Read> {
  // Each machine is read through its own reader with its own credentials.
  if (!m.reader) throw noReader(m);
  const { baseUrl: base, user, password: pass } = m.reader;
  let status = 0, text = "";
  try {
    const resp = await fetch(
      base.replace(/\/$/, "") + "/api/bench-sensor-read?" +
        new URLSearchParams({ id: String(probe.id), key: probe.key }),
      {
        headers: { Authorization: "Basic " + btoa(user + ":" + pass) },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        redirect: "error",
      },
    );
    status = resp.status;
    text = await resp.text();
  } catch (e) {
    const timedOut = (e as Error)?.name === "TimeoutError";
    return {
      state: timedOut ? "timeout" : "unreachable",
      fault: timedOut
        ? "no answer from the controller within " + PROBE_TIMEOUT_MS / 1000 + " s"
        : "could not reach the controller (" + msg(e) + ")",
    };
  }
  let data: {
    error?: string;
    sensorKey?: string;
    rawValue?: unknown;
    capturedAt?: unknown;
  } = {};
  try {
    data = JSON.parse(text) ?? {};
  } catch { /* a proxy error page; reported below */ }
  if (status === 503 && /no valid reading/.test(data.error || "")) {
    return { silent: true };
  }
  if (status === 409 && /identity changed/i.test(data.error || "")) {
    return { state: "identity", fault: data.error!, fatal: true };
  }
  if (status < 200 || status > 299) {
    return {
      state: status === 409 && /being read/.test(data.error || "")
        ? "busy"
        : status === 504 || status === 408
        ? "timeout"
        : "fault",
      fault: "HTTP " + status + " · " +
        (data.error ||
          text.replace(/<[^>]*>|\s+/g, " ").trim().slice(0, 90) ||
          "empty reply"),
    };
  }
  if (data.sensorKey !== probe.key) {
    return {
      state: "identity",
      fault: "the reader answered for " + (data.sensorKey || "no probe"),
      fatal: true,
    };
  }
  if (!Number.isFinite(data.rawValue)) {
    return { state: "invalid", fault: "the reader returned a non-numeric value" };
  }
  // The controller's own capture time. The worker's receipt time is kept beside it.
  const captured = typeof data.capturedAt === "string" ||
      typeof data.capturedAt === "number"
    ? new Date(data.capturedAt).getTime()
    : NaN;
  return {
    raw: data.rawValue as number,
    capturedAt: Number.isFinite(captured) ? captured : undefined,
  };
}
function remember(g: Progress, key: string, state: ReadState, detail?: string) {
  const prior = (g.reads ??= {})[key], t = Date.now();
  g.reads[key] = {
    state,
    t,
    ...(detail ? { detail } : {}),
    ...(state === "ok" ? { last: t } : prior?.last ? { last: prior.last } : {}),
  };
}
function note(r: Run, probe: string, reason: string) {
  const g = r.progress, issues = g.issues ??= [];
  issues.push({
    t: Date.now(),
    probe,
    phase: g.phase,
    pass: g.pass + 1,
    pot: r.setup.pots[g.potIndex]?.pot,
    reason,
  });
  if (issues.length > 30) issues.splice(0, issues.length - 30);
}
// Mid-tick heartbeat. A stop or close bumps the revision, so no match means "stop reading".
async function checkpoint(r: Run) {
  const saved = await table().update({
    progress: r.progress,
    updated_at: new Date().toISOString(),
  }).eq("id", r.id).eq("revision", r.revision).select("id");
  return !saved.error && saved.data?.length === 1;
}
function resetScans(g: Progress) {
  delete g.localSweep;
  delete g.reread;
  g.pass = 0;
  g.cursor = 0;
  g.tries = 0;
  delete g.fill;
}
// Before any water for this pot: a sensor that does not answer is left out and the baseline starts
// again. It can no longer be matched, so its own pot ends flagged, and no other pot waits for it.
// When no sensor answers at all the reader is out of reach, which is an outage, not a sensor.
function leaveOutSilent(r: Run, i: Inventory, silent: string[], keys: string[]) {
  const g = r.progress;
  if (!neverStops(g) || g.phase !== "baseline" || !silent.length) return false;
  if (silent.length >= keys.length) throw new Outage("No sensor answered on " + i.machine.label + ".");
  g.leftOut = [...(g.leftOut ?? []), ...silent.map((key) => ({ key, by: "auto", at: Date.now() }))];
  withdrawProposals(g, silent, "Probe stopped responding");
  g.probes = g.probes.filter((p) => !silent.includes(p.key));
  // A subset of a verified fleet pass is still a valid acquisition for
  // the responding probes. Recheck inventory before the next pass or pulse.
  const retained = keys.filter(key => !silent.includes(key));
  if (g.greedy && g.readerProtocol === 2 && retained.every(k => g.baseline[k]?.length === g.pass + 1)) {
    for (const k of silent) delete g.baseline[k];
    g.candidates = retained;
    g.cursor = 0;
    g.pass++;
    delete g.reread;
  } else {
    g.baseline = {};
    resetScans(g);
  }
  g.message = "Left out " + silent.join(", ") + " · not answering. Reading the baseline again.";
  return true;
}
// A point reader collects the same full passes as the Pi batch endpoint. Keep the
// cursor between worker leases. Never turn a stale sample, missing key or read error into a zero.
async function readPointPass(r:Run,i:Inventory,keys:string[],points:Record<string,Sample[]>,base:boolean) {
  const g=r.progress, start=Date.now(), due=g.settling?.after ?? g.openingWatch?.due;
  if(!base && (due===undefined || start<due))throw Error("Confirmation sweep started before the one-minute recheck.");
  let saved=start;
  while(g.cursor<keys.length && Date.now()-start<READ_BUDGET_MS){
    const key=keys[g.cursor],probe=g.probes.find(p=>p.key===key)!;
    // On the second time round only the sensors that did not answer are asked again.
    if(points[key]?.length===g.pass+1){g.cursor++;continue;}
    const asked=Date.now(),value=await rawProbe(probe,i.machine),now=Date.now();
    if ("fault" in value && !value.fatal && ["busy","timeout","unreachable"].includes(value.state) && (g.tries ?? 0) < 2) {
      // Repeat only the failed acquisition, never the valve command.
      g.tries = (g.tries ?? 0) + 1;
      g.holdUntil = now + g.tries * 5000;
      g.message = "Waiting for sensor " + key + ".";
      return false;
    }
    g.tries = 0;
    const raw="raw" in value?value.raw:NaN,c="capturedAt" in value?value.capturedAt:undefined,v=vwc(g,raw);
    if(!Number.isFinite(raw)||raw<=0||!Number.isFinite(v)||c===undefined||!Number.isFinite(c)||
       c<asked-1000||c>now+1000||c<=(points[key]?.at(-1)?.c??0)||(!base&&c<due!)){
      const reason="fault" in value?value.fault:"Missing, stale or invalid reading.";
      remember(g,key,"fault" in value?value.state:("silent" in value?"silent":"invalid"),reason);
      note(r,key,reason);
    }else{
      (points[key]??=[]).push({v,raw,c,t:now});remember(g,key,"ok");
    }
    g.cursor++;g.readMs=Math.round(g.readMs?g.readMs*.8+(now-asked)*.2:now-asked);
    g.message=(base?"Baseline":"Confirmation")+" "+(g.pass+1)+"/2 · "+g.cursor+"/"+keys.length;
    if(now-saved>10_000){if(!await checkpoint(r))return false;saved=now;}
  }
  if(g.cursor<keys.length)return false;
  const missing=keys.filter(key=>points[key]?.length!==g.pass+1);
  if(missing.length){
    // One reading that fails says little. Ask the silent sensors once more, with no more water,
    // before a sensor is left out or a pot is flagged.
    if(neverStops(g)&&g.reread!==g.pass+1&&missing.length<keys.length){g.reread=g.pass+1;g.cursor=0;return false;}
    if(leaveOutSilent(r,i,missing,keys))return false;
    if(!base)g.archive=liveTrace(r,i.machine)!;
    throw Error("Missing reading from "+missing.join(", ")+". Held pot "+r.setup.pots[g.potIndex].pot+".");
  }
  return true;
}
// A quiet run on the serial reader used to do six post-pulse sweeps plus two
// new baseline sweeps. Only optimize *negative* decisions. A spike, motion,
// missing value or even a small trend keeps the full settling procedure.
function quietWindow(g: Progress, keys: string[], late: boolean) {
  const w = g.openingWatch, earlier = g.settling?.earlier;
  if (!w?.closedAt || !w.due || !g.openedAt || w.command !== g.command ||
      g.readerProtocol !== 1 || !neverStops(g) || g.adaptiveVersion !== adaptivePolicy.version ||
      !keys.length || g.settling?.seen?.length) return false;
  const early = openingSamples(w, g.openedAt);
  return keys.every(key => {
    const b = g.baseline[key], current = g.after[key];
    const pair = late ? earlier?.[key] : current;
    if (b?.length !== 2 || pair?.length !== 2 || current?.length !== (late ? 1 : 2)) return false;
    const mean = (b[0].v + b[1].v) / 2;
    const points = [...b, ...(early[key] ?? []), ...pair, ...(late ? current : [])];
    return b[1].c! < g.openedAt! && pair[0].c! >= w.due! &&
      (!late || current[0].c! >= w.closedAt! + LATE_MS) &&
      points.every((s, j) => Number.isFinite(s.raw) && s.raw! > 0 && Number.isFinite(s.c) &&
        (!j || s.c! > points[j-1].c!) && Math.abs(s.v - mean) <= 0.04);
  });
}

// Both readers collect two complete fleet sweeps and use one decision function.
// Polling a pending Pi job uses its receipt and never creates another acquisition.
async function strictScan(r:Run,i:Inventory) {
  const g=r.progress, base=g.phase==="baseline", pot=r.setup.pots[g.potIndex].pot;
  const reader=i.machine.reader;if(!reader)throw noReader(i.machine);
  const assigned=new Set(reservedMatches(g).map(p=>p.sensorKey));
  const eligible=runProbes(r.setup,i,g).filter(p=>!assigned.has(p.key));
  const keys=eligible.map(p=>p.key).sort();
  if(!keys.length||keys.length!==g.probes.filter(p=>!assigned.has(p.key)).length||
     eligible.some(p=>!g.probes.some(old=>old.id===p.id&&old.key===p.key))){
    // Another experiment took or returned a sensor. Before this pot's water, the pot is simply
    // judged against the sensors that are free now, from a fresh baseline.
    if(!keys.length||!neverStops(g)||!base)throw Error("Eligible probes changed. Review the fleet.");
    withdrawProposals(g, g.probes.filter(p => !eligible.some(n => n.id === p.id && n.key === p.key))
      .map(p => p.key), "Eligible probe changed");
    g.probes=runProbes(r.setup,i,g);g.baseline={};resetScans(g);
  }
  g.candidates=keys;
  if (g.holdUntil && Date.now() < g.holdUntil) return;
  // A controller may have acquired sweep support since registration.
  // Looking up an unknown receipt never starts a read or changes its configuration.
  if (base && g.greedy && g.readerProtocol === 1) {
    try {
      const reply = await fetch(reader.baseUrl.replace(/\/$/,"")+"/api/probe-sweep", {
        method:"POST", redirect:"error", signal:AbortSignal.timeout(8000),
        headers:{Authorization:"Basic "+btoa(reader.user+":"+reader.password),"Content-Type":"application/json"},
        body:JSON.stringify({id:crypto.randomUUID(), keys, existing:true}),
      });
      if (reply.status === 409 && (await reply.json()).error === "Local sweep unavailable") {
        g.readerProtocol = 2;
      } else await reply.body?.cancel();
    } catch { /* Keep the registered reader when the capability is unknown. */ }
    // The serial reader can take longer than a response window for a
    // single pass. Keep its original long-window policy on old devices.
    if (g.readerProtocol === 1) delete g.greedy;
  }
  const points=base?g.baseline:g.after;
  const completedSweeps = g.pass === 2;
  let flatCheck = false;
  if(g.pass<2){
    if(g.readerProtocol===1){
      if(!await readPointPass(r,i,keys,points,base))return;
    }else{
      const retry = !!g.greedy && g.reread === g.pass + 1;
      const requested = retry ? keys.filter(k => points[k]?.length !== g.pass + 1) : keys;
      const existing=!!g.localSweep, id=g.localSweep??crypto.randomUUID();
      const call=await fetch(reader.baseUrl.replace(/\/$/,"")+"/api/probe-sweep",{method:"POST",redirect:"error",
        headers:{Authorization:"Basic "+btoa(reader.user+":"+reader.password),"Content-Type":"application/json"},
        body:JSON.stringify({id,keys:requested,existing}),signal:AbortSignal.timeout(12000)});
      if ([408, 429, 500, 502, 503, 504].includes(call.status) && (g.tries ?? 0) < 2) {
        g.tries = (g.tries ?? 0) + 1;
        g.holdUntil = Date.now() + g.tries * 5000;
        g.message = "Waiting for the sensor reader.";
        return;
      }
      if(!call.ok)throw Error("Local fleet reader unavailable ("+call.status+").");
      g.tries = 0;
      const job=await call.json();
      if(job.id!==id||JSON.stringify(job.keys)!==JSON.stringify(requested)||!Array.isArray(job.rows)||!Array.isArray(job.missing))throw Error("Wrong sweep receipt.");
      g.localSweep=id;g.cursor=keys.length-requested.length+job.rows.length;g.message=(base?"Baseline":"Confirmation")+" "+(g.pass+1)+"/2 · "+g.cursor+"/"+keys.length;
      if(job.end===null)return;
      const due=g.settling?.after ?? g.openingWatch?.due;
      if(!Number.isFinite(job.start)||!Number.isFinite(job.end)||job.end<job.start||job.end>Date.now()+1000||(!base&&(due===undefined||job.start<due)))throw Error("Invalid sweep time.");
      const values=new Map<string,Sample>();
      for(const row of job.rows){
        const v=vwc(g,row.raw);
        if(!requested.includes(row.key)||values.has(row.key)||!Number.isFinite(row.raw)||row.raw<=0||!Number.isFinite(v)||
          !Number.isFinite(row.began)||!Number.isFinite(row.c)||row.began<job.start||row.c<row.began||row.c>job.end||
          row.began<=(points[row.key]?.at(-1)?.c??0))throw Error("Invalid or repeated sensor acquisition.");
        values.set(row.key,{v,raw:row.raw,c:row.c,t:row.c});
      }
      for(const [key,v] of values){(points[key]??=[]).push(v);remember(g,key,"ok")}
      delete g.localSweep;
      const missing = requested.filter(key => !values.has(key));
      if (job.missing.length !== missing.length || missing.some(k => !job.missing.includes(k))) {
        throw Error("Inconsistent sweep receipt.");
      }
      if(missing.length){
        for(const key of missing)remember(g,key,"silent");
        if (g.greedy && !retry) {
          g.reread = g.pass + 1;
          g.message = "Rechecking " + missing.length + " silent probes.";
          return;
        }
        if(leaveOutSilent(r,i,missing,keys))return;
        if(!base)g.archive=liveTrace(r,i.machine)!;
        throw Error("Missing reading from "+missing.join(", ")+". Held pot "+pot+".");
      }
    }
    g.cursor=0;g.pass++;
    if (g.pass < 2) {
      const settling = g.settling;
      if (base || !settling?.checkFlat || settling.rounds !== 1 || g.output?.pot !== pot ||
          !quietWindow(g, keys, true)) return;
      // Keep every acquisition once in the saved trace. Reuse the second
      // confirmation and the full late scan as the final negative comparison.
      for (const key of keys) points[key].unshift(settling.earlier[key].pop()!);
      g.pass = 2;
      flatCheck = true;
    }
  }
  if(base){
    if(keys.some(k=>points[k]?.length!==2))throw Error("Incomplete baseline.");
    if (g.continueOnMiss && !stable(keys, points)) {
      // No water has moved for this pot, so waiting for the soil to settle costs nothing.
      if ((g.baselineRetries ?? 0) >= (neverStops(g) ? 20 : 2)) throw Error("VWC is still changing. Check the probes.");
      g.baselineRetries = (g.baselineRetries ?? 0) + 1;
      resetScans(g);
      g.baseline = {};
      g.holdUntil = Date.now() + 15000;
      g.message = "Waiting for a stable baseline.";
      return;
    }
    g.phase="pulse";g.command=crypto.randomUUID();g.openingWatch={command:g.command,cursor:0,samples:{}};g.message="Baseline ready for pot "+pot;return;
  }
  // Freeze policy for a running trial. An explicit retry starts a new timed baseline.
  const adaptive = g.adaptiveVersion === adaptivePolicy.version && neverStops(g);
  const decide = adaptive ? adaptiveSweep : twoSweep;
  const judge = decide(keys,g.baseline,g.after,g.openedAt??NaN,g.openingWatch?.due??NaN);
  const metrics = "adaptive" in judge ? (judge.adaptive as AdaptiveEvidence | null) : null;
  const rises=judge.comparisons.map(({key,deltas})=>({key,delta:Math.min(...deltas),rawDelta:(points[key][1].raw??0)-((g.baseline[key][0].raw??0)+(g.baseline[key][1].raw??0))/2,strong:judge.winner===key,sustained:judge.winner===key || deltas.every(d=>d>=autoPairPolicy.minRiseVwcPoints-1e-9)})).sort((a,b)=>b.delta-a.delta);
  let best=rises.find(x=>x.key===judge.winner)??null;
  let reason = judge.reason;
  if (g.greedy) {
    const watch = g.openingWatch!;
    if (!adaptive || g.output?.pot !== pot || !watch.closedAt || !watch.due ||
        watch.command !== g.command || !g.openedAt) throw Error("Missing verified irrigation event.");
    const row = scorePulse(pot, keys, g.baseline, points, g.openedAt, watch.closedAt,
      watch.due, openingSamples(watch, g.openedAt));
    const rows = [...g.greedy.rows, row];
    const selection = greedyMatches(rows);
    const winner = selection.get(pot);
    best = rises.find(x => x.key === winner) ?? null;
    const proof = best && judge.winner === winner ? metrics : null;
    // Keep the normal automatic-install threshold. A smaller, clearly
    // separated rise is a proposal only. An unstable peer vetoes handoff.
    if (proof && best) {
      if (!stable(keys.filter(k => k !== best!.key), points) ||
          (!proof.falling && !stable([best.key], points))) proof.review = true;
      else if (proof.falling && proof.review && best.delta >= autoPairPolicy.minRiseVwcPoints &&
          g.verifySettling && !g.missing.length && !g.unanswered?.length) {
        if (!completedSweeps) {
          g.message = "Verifying the response for pot " + pot + ".";
          return;
        }
        await verifySettledWinner(g, i, keys, best.key, proof);
      }
    }
    if (await otherWatering(r, i)) throw Error("Other watering overlapped this trial.");
    // Scores stay in the leased run. New evidence may withdraw a previous
    // proposal, but a disconnected sensor can never be reinstated from history.
    g.greedy.rows = rows;
    withdrawProposals(g, g.matches.filter(m => selection.get(m.pot) !== m.sensorKey)
      .map(m => m.sensorKey), "Sensor conflict");
    for (const rise of rises) {
      rise.strong = rise === best && !!proof && !proof.review;
      if (rise === best) rise.sustained = true;
    }
    reason = best ? (proof ? "Matched" : "Small sustained VWC rise") :
      row.candidate ? "Sensor conflict" : row.spikes.length ? "Inconsistent rise" :
      reason === "Matched" ? "Competing probe response" : reason;
    finishScan(r,i,pot,true,covered(g,2),rises,best,reason,proof);
    return;
  }
  if (g.continueOnMiss && oneByOne(g) && !g.series) {
    if (judge.missing.length) throw Error("Missing or stale confirmation. Check the probes.");
    const crossingFloor = adaptive ? adaptivePolicy.minimum : autoPairPolicy.minRiseVwcPoints;
    const previous = g.settling;
    // The display trace is capped. The decision must remember every probe
    // crossing, including one seen only in a discarded middle round.
    const early = openingSamples(g.openingWatch, g.openedAt);
    const crossings = new Set(previous?.seen);
    for (const {key, mean} of judge.comparisons) {
      const samples = [...(early[key] ?? []), ...(previous?.earlier[key] ?? []), ...points[key]];
      if (samples.some(s => s.v - mean >= crossingFloor - 1e-9)) crossings.add(key);
    }
    const seen = [...crossings];
    if (flatCheck && (best || seen.length)) throw Error("Unexpected change during the late check.");
    if (seen.length > 1) best = null;
    const steady = stable(keys, points) || (!!best && !!metrics?.falling &&
      stable(keys.filter(key => key !== judge.winner), points));
    // The sweeps just judged began at `asked`. With no rise yet, this valve stays alone until a
    // sweep that began after the late window has also shown nothing.
    const asked = previous?.after ?? g.openingWatch?.due ?? Date.now();
    const lateUntil = (g.openingWatch?.closedAt ?? g.openedAt ?? asked) + LATE_MS;
    const waitLate = neverStops(g) && steady && !best && !!previous && asked < lateUntil;
    if (!steady || (!best && !previous) || waitLate) {
      const unsteady = (previous?.unsteady ?? 0) + (steady ? 0 : 1);
      if (unsteady > 6) {
        g.archive = liveTrace(r, i.machine)!;
        throw Error("VWC is still changing at pot " + pot + ". Check the probes before continuing.");
      }
      // Later evidence must come from this pot's own window, before another outlet can open.
      // Only the newest sweeps are kept from a long wait; the first two are always kept.
      const earlier = Object.fromEntries(keys.map(k => {
        const kept = [...(previous?.earlier[k] ?? []), ...points[k]];
        return [k, kept.length > 8 ? [...kept.slice(0, 2), ...kept.slice(-6)] : kept];
      }));
      // For a flat, slow two-pass acquisition start the next sweep *after*
      // the isolation deadline. A sweep starting just before it cannot close
      // the window, however long it takes to finish. Short and fast readers
      // keep observing throughout the window to catch transient responses.
      const checkFlat = !previous && steady && !best && !seen.length && !r.setup.retest &&
        g.output?.pot === pot && Date.now() - asked >= LATE_MS / 2 && quietWindow(g, keys, false);
      const after = checkFlat ? Math.max(Date.now(), lateUntil)
        : waitLate ? Math.max(Date.now(), Math.min(Date.now() + 60000, lateUntil))
        : Date.now() + (previous ? 15000 : 50000);
      g.settling = { ...(checkFlat ? {checkFlat:true as const} : {}), earlier, seen, after, unsteady, rounds: (previous?.rounds ?? 0) + 1 };
      g.openingWatch!.nextPass = after;
      g.after = {};
      resetScans(g);
      g.message = checkFlat ? "No rise yet. Checking all probes again after the ten-minute window."
        : "Checking for a delayed VWC rise.";
      return;
    }
    if (flatCheck) {
      reason = "No VWC rise";
      (g.deferred ??= {})[pot] = { seen: [] };
    } else if (previous) {
      // A unique repeat winner that just needed to settle is already known.
      // Remove it from the next candidate pool so its continued soak cannot
      // be mistaken for the next pot. Only genuinely late wins wait for review.
      const original = decide(keys, g.baseline, Object.fromEntries(
        keys.map(key => [key, previous.earlier[key].slice(0, 2)])
      ), g.openedAt!, g.openingWatch!.due!);
      if (!best || original.winner !== best.key) {
        reason = seen.length > 1 ? "Multiple probes rose" : best ? "Delayed VWC rise" :
          seen.length ? "Inconsistent rise" : "No VWC rise";
        (g.deferred ??= {})[pot] = { seen };
      }
    }
  }
  // A strong response may be falling at the end of the two complete sweeps.
  // Keep the original evidence and candidate set. An extra read can establish
  // stability for this same winner, never select a winner or replace a missing read.
  if (best && metrics?.falling && metrics.review && best.delta >= autoPairPolicy.minRiseVwcPoints &&
      g.verifySettling && g.intent?.phase === "pairing" && !g.intent.experimentId &&
      g.output?.pot === pot && !g.settling && !g.missing.length && !g.unconfirmed?.length &&
      !g.flagged?.length && !g.unanswered?.length && !g.deferred && !g.pending) {
    // Use a separate lease so a slow single read cannot overrun a full fleet scan.
    if (!completedSweeps) {
      g.message = "Verifying the response for pot " + pot + ".";
      return;
    }
    await verifySettledWinner(g, i, keys, best.key, metrics);
  }
  // A point-reader pass may spend 40 s in I/O after the tick's first check.
  if (adaptive && (best || flatCheck) && await otherWatering(r, i)) {
    throw Error("Other watering overlapped this trial. Review the response before advancing.");
  }
  finishScan(r,i,pot,!judge.missing.length,covered(g,2),rises,best,reason, best ? metrics : null, flatCheck);
  if (adaptive && !r.setup.retest && g.outputTiming && g.archive) await reviewWindows(r);
}

async function verifySettledWinner(
  g: Progress, i: Inventory, keys: string[], key: string, metrics: AdaptiveEvidence,
) {
  const watch = g.openingWatch!;
  // Bind the extra read to this command across any database-outage retries.
  if (watch.verification === undefined) {
    const probe = g.probes.find(p => p.key === key)!;
    const asked = Date.now();
    const read = await rawProbe(probe, i.machine);
    const t = Date.now();
    watch.verification = null;
    if ("raw" in read && read.raw > 0 && read.capturedAt !== undefined) {
      const v = vwc(g, read.raw), c = read.capturedAt;
      if (Number.isFinite(v) && c >= asked - 1000 && c <= t + 1000 &&
          keys.every(k => c > g.after[k][1].c!) && t - watch.due! <= observeMs(g)) {
        watch.verification = { key, asked, t, c, raw: read.raw, v };
      }
    }
  }
  const point = watch.verification;
  if (!point || point.key !== key) return;
  metrics.verification = point;
  const last = g.after[key][1];
  if (Math.abs(point.v - last.v) > 0.10 + 1e-9) return;
  // Reuse the full peer comparison, including raw separation, the original
  // absolute floor and the drift test. A failed check leaves review in place.
  const checked = adaptiveSweep(keys, g.baseline, {...g.after, [key]: [last, point]}, g.openedAt!, watch.due!);
  if (checked.winner === key && checked.adaptive?.review === false) metrics.review = false;
}

function stable(keys: string[], points: Record<string, Sample[]>) {
  return keys.every(k => points[k]?.length === 2 && Math.abs(points[k][1].v - points[k][0].v) <= 0.1 + 1e-9);
}

// A response observed after a miss is a reviewable match, never a reservation.
// Keep sampling that probe through the rest of the batch and any operator retry.
// A second claim (including a transient one) withdraws the proposal.
const reservedMatches = (g: Progress) => g.greedy ? [] : g.matches.filter(m => !g.evidence?.[m.pot]?.isolated);

function withdrawProposals(g: Progress, keys: string[], reason: string) {
  if (!keys.length) return;
  if (reason === "Sensor conflict") {
    // A second claim on a withheld response invalidates both. Never
    // release it just because its original source was retried.
    for (const { match } of Object.values(g.pending ?? {})) {
      if (!keys.includes(match.sensorKey)) continue;
      delete g.pending![match.pot];
      g.evidence![match.pot].reason = "Sensor conflict";
      (g.loose ??= {})[match.sensorKey] = match.pot;
    }
  }
  for (const m of g.matches) {
    if ((!g.greedy && !g.evidence?.[m.pot]?.isolated) || !keys.includes(m.sensorKey)) continue;
    g.matches = g.matches.filter(candidate => candidate !== m);
    if (!g.missing.includes(m.pot)) g.missing.push(m.pot);
    g.evidence![m.pot].reason = reason;
    if (g.greedy) {
      unanswered(g, m.pot);
      for (const rise of g.evidence![m.pot].rises) rise.strong = false;
    }
    (g.loose ??= {})[m.sensorKey] = m.pot;
  }
}

async function reviewWindows(r: Run) {
  const g = r.progress, current = g.archive!, evidence = g.evidence!;
  const held = Object.values(g.pending ?? {}).filter(p => !p.checked);
  const windows = new Map<number, NonNullable<ReturnType<typeof inspectWindow>>>();
  const add = (t: Trace) => {
    const e = evidence[t.pot];
    if (!e) return;
    const gap = e.complete ? undefined : t.eligible?.find(key =>
      e.reason === "Missing reading from " + key && t.reads?.[key]?.state === "fault");
    if (!gap && (!e.complete || !e.coverage?.recorded || e.coverage.short.length || e.coverage.blind.length ||
        e.coverage.eligible !== t.eligible?.length)) return;
    const w = inspectWindow(t,gap);
    if (!w) return;
    if (w.weak && e.reason === "No VWC rise") e.weak = w.weak;
    windows.set(t.pot,w);
  };
  add(current);
  if (!held.length || g.unconfirmed?.length) return;
  // Only fetch the necessary receipts when a new response needs them. This also
  // handles trials completed before this worker took over an existing run.
  const needed = new Set(held.flatMap(p => [p.match.pot,...p.sources]));
  needed.delete(current.pot);
  if (needed.size) {
    try {
      const history = await db.from("rhee_discovery_traces").select("pot,command_id,trace")
        .eq("run_id",r.id).in("pot",[...needed]).order("saved_at",{ascending:false})
        .abortSignal(AbortSignal.timeout(8000));
      if (history.error || !history.data) return;
      const loaded = new Set<number>();
      for (const row of history.data) {
        if (!needed.has(row.pot) || loaded.has(row.pot)) continue;
        loaded.add(row.pot);
        if (row.trace?.pot === row.pot && row.trace.command === row.command_id) add(row.trace);
      }
    } catch {
      // Missing history cannot release a hold or interrupt the next outlet.
      return;
    }
  }
  for (const p of held) {
    const {match:m, sources} = p, e = evidence[m.pot];
    if (!windows.has(m.pot) || !sources.every(pot => windows.has(pot))) continue;
    p.checked = true;
    if (!e?.adaptive || !e.complete || e.reason !== "Inconsistent rise" || !g.missing.includes(m.pot) ||
        g.selectedValves?.[m.pot] !== m.valveKey || g.loose?.[m.sensorKey] !== undefined ||
        g.leftOut?.some(k => k.key === m.sensorKey) || !g.probes.some(k => k.key === m.sensorKey) ||
        g.matches.some(x => x.sensorKey === m.sensorKey || x.pot === m.pot) ||
        held.some(other => other !== p && other.match.sensorKey === m.sensorKey) ||
        !sources.every(pot => g.unanswered?.includes(pot) &&
          (evidence[pot]?.reason === "No VWC rise" || windows.get(pot)?.lateGap)) ||
        !isolatedResponse(p, windows)) continue;
    e.isolated = true;
    e.adaptive.review = true;
    e.reason = "Matched";
    g.matches.push(m);
    g.missing = g.missing.filter(pot => pot !== m.pot);
    delete g.pending![m.pot];
  }
  if (r.status === "review") g.message = g.matches.length + " of " + r.setup.pots.length + " pots matched. Review the results.";
}

function unanswered(g: Progress, pot: number) {
  if (!(g.unanswered ??= []).includes(pot)) g.unanswered.push(pot);
}

// Start with a hold. A completed negative window can release an isolated
// proposal for review. Ambiguous responses still need a verified source.
function recordMatch(g: Progress, m: Match) {
  const sources = (g.unanswered ?? []).filter(p => p !== m.pot && !g.matches.some(other => other.pot === p));
  if (g.greedy && sources.length) {
    g.evidence![m.pot].isolated = true;
  } else if (neverStops(g) && !m.installed && sources.length) {
    const evidence = g.evidence![m.pot];
    (g.pending ??= {})[m.pot] = { match: m, sources, reason: evidence.reason };
    evidence.reason = "Inconsistent rise";
    if (!g.missing.includes(m.pot)) g.missing.push(m.pot);
    return;
  }
  g.matches.push(m);
}

// Revisit only validated candidates from isolated, fully captured windows.
// Never use "last sensor left", newer samples, or an extra pulse to fill a gap.
function reviewDeferred(g: Progress) {
  const pending = Object.values(g.deferred ?? {});
  for (const row of pending) {
    const m = row.candidate;
    if (!m) continue;
    const conflict = row.seen.length !== 1 || row.seen[0] !== m.sensorKey ||
      pending.some(other => other !== row && other.candidate?.sensorKey === m.sensorKey) ||
      g.matches.some(other => other.sensorKey === m.sensorKey || other.pot === m.pot);
    if (conflict) {
      g.evidence![m.pot].reason = "Sensor conflict";
      continue;
    }
    g.matches.push(m);
    g.missing = g.missing.filter(p => p !== m.pot);
  }
  delete g.deferred;
  if (!g.pending) return;
  for (const { match, sources, reason } of Object.values(g.pending)) {
    if (g.matches.some(m => m.sensorKey === match.sensorKey) || g.loose?.[match.sensorKey] !== undefined) {
      g.evidence![match.pot].reason = "Sensor conflict";
    } else {
      if (!sources.every(pot => g.matches.some(m => m.pot === pot))) continue;
      g.matches.push(match);
      g.evidence![match.pot].reason = reason;
      g.missing = g.missing.filter(p => p !== match.pot);
    }
    delete g.pending[match.pot];
  }
}

async function scan(r: Run, i: Inventory) {
  if(r.progress.rule===2)return await strictScan(r,i);
  const g = r.progress;
  const baseline = g.phase === "baseline",
    first = baseline && !g.candidates.length && g.pass === 0;
  if (Date.now() < (g.holdUntil ?? 0)) return;
  const passes = baseline ? 3 : postPasses(g);
  let early = false;
  const keys = first
    ? g.probes.map((p) => p.key)
    : g.pass < passes
    ? g.candidates
    : g.fill ?? [];
  const eligible = new Set(runProbes(r.setup, i, g).map((s) => s.key));
  const readings = baseline ? g.baseline : g.after;
  const pot = r.setup.pots[g.potIndex].pot;
  const label = () =>
    (first ? "Finding probes" : baseline ? "Baseline" : "Watching moisture") +
    " for pot " + pot + " · " +
    (g.pass < passes ? "pass " + (g.pass + 1) + "/" + passes : "re-reading missed probes") +
    " · " + g.cursor + "/" + keys.length + " probes";
  const started = Date.now();
  let saved = started;
  while (g.cursor < keys.length && Date.now() - started < READ_BUDGET_MS) {
    const key = keys[g.cursor], probe = g.probes.find((s) => s.key === key)!;
    if (!eligible.has(key)) {
      throw Error(
        "Probe inventory changed. Recheck the run before continuing.",
      );
    }
    const asked = Date.now();
    const read = await rawProbe(probe, i.machine);
    if ("fault" in read) {
      remember(g, key, read.state, read.fault);
      if (read.fatal) {
        throw Error(
          "Probe " + key + ": " + read.fault +
            ". Recheck the run before continuing.",
        );
      }
      g.streak = (g.streak ?? 0) + 1;
      if (g.streak >= 4) {
        // Four failed reads in a row is the reader, not a probe: wait instead of skipping probes.
        g.holds = (g.holds ?? 0) + 1;
        g.streak = 0;
        g.tries = 0;
        if (g.holds > 5) {
          throw Error(
            "The probe reader stopped answering during " +
              (baseline ? "the baseline" : "the moisture watch") + " for pot " +
              pot + " (last: probe " + key + " · " + read.fault + ").",
          );
        }
        g.holdUntil = Date.now() +
          Math.min(120000, 15000 * 2 ** (g.holds - 1));
        g.message = "Probe reader is not answering (probe " + key + " · " +
          read.fault + "). Retry " + g.holds + "/5 at " + clock(g.holdUntil) +
          ".";
        return;
      }
      g.tries = (g.tries ?? 0) + 1;
      if (g.tries < 2) {
        await sleep(/being read/.test(read.fault) ? 1500 : 500);
        continue;
      }
      // Skip this probe for this pass only; passes 4 and 5 come back for it.
      note(r, key, read.fault + " · read twice, skipped this pass");
      if (first) (g.unsure ??= []).push(key);
    } else {
      g.streak = 0;
      g.holds = 0;
      g.readMs = Math.round(
        g.readMs
          ? .8 * g.readMs + .2 * (Date.now() - asked)
          : Date.now() - asked,
      );
      const raw = "raw" in read ? read.raw : NaN;
      const v = g.coefficients.reduceRight((value, c) => value * raw + c, 0);
      const c = "raw" in read ? read.capturedAt : undefined;
      const last = readings[key]?.at(-1)?.c ?? 0;
      const fresh = g.timing ? c !== undefined && c > last && c >= asked-1000 && c <= Date.now()+1000 && (baseline || c >= (g.openingWatch?.due ?? Infinity)) : oneByOne(g)
        // A repeated or pre-water capture is not a new reading. Both times are the controller's own.
        ? c === undefined || (c > last && (baseline || c >= (g.openedAt ?? 0)))
        : !g.series || (c && c > (readings[key]?.at(-1)?.c ?? 0) &&
        c >= asked - 60000 && c <= Date.now() + 5000 && (baseline || c >= (g.openedAt ?? g.pulseAt)));
      if (Number.isFinite(raw) && raw > 0 && Number.isFinite(v) && fresh) {
        (readings[key] ??= []).push({
          v,
          raw,
          t: Date.now(),
          ...(c ? { c } : {}),
        });
        remember(g, key, "ok");
      } else if ("raw" in read) {
        // An acknowledgement or zero frame is not moisture and not a reading.
        remember(g, key, "invalid", fresh ? "raw value " + raw : "missing, stale or duplicate capture time");
      } else remember(g, key, "silent");
    }
    g.tries = 0;
    g.cursor++;
    if ((g.series || oneByOne(g)) && !baseline && (g.timing
      ? g.cursor===keys.length && sinceRecheck(g.after,g.candidates,g.openingWatch?.due ?? Infinity) : g.pass === 2)) {
      // Two complete comparisons on both boards, plus a third independent capture of the winner.
      const ranks = rankResponses(g.baseline, g.timing ? latestThree(g.after) : g.after, comparable(g));
      if (ranks[0]?.delta >= .3 && clearResponse(ranks, !coverageGap(covered(g, 2)))) {
        early = true;
        break;
      }
    }
    if (g.series && WATCH_YIELD_MS > 0) await sleep(WATCH_YIELD_MS);
    if (Date.now() - saved > 10000) {
      g.message = label();
      if (!await checkpoint(r)) return;
      saved = Date.now();
    }
  }
  g.message = label();
  if (!early && g.cursor < keys.length) return;
  if (first) {
    g.candidates = keys.filter((k) =>
      g.baseline[k]?.length || g.unsure?.includes(k)
    );
    delete g.unsure;
    const minimum = g.singlePot ? 1 : r.setup.pots.length;
    if (g.candidates.length < minimum) {
      throw Error(
        "Only " + g.candidates.length +
          " available probes returned a raw reading for " +
          minimum + " pots. Check that the probes are plugged in.",
      );
    }
    // A whole board with nothing answering is a coverage hole, not an empty bench.
    const found = covered(g);
    if (found.blind.length) throw blindBoards(g, found);
    if (g.series) {
      const missing = g.series.known.filter(key => !g.candidates.includes(key));
      if (missing.length) throw Error("Previously reporting probes did not answer: " + missing.join(", "));
      g.series.known = [...new Set([...g.series.known, ...g.candidates])];
      const previous = g.watch?.samples ?? {};
      if (g.candidates.every(k => {
        const past = previous[k]?.slice(-2), current = g.baseline[k]?.[0]?.c;
        return current && past?.length === 2 && past[0].c && past[1].c &&
          past[0].c < past[1].c && past[1].c < current && current - past[0].c < 15 * 60000;
      })) {
        for (const k of g.candidates) g.baseline[k] = [...previous[k].slice(-2), ...g.baseline[k]];
        g.pass = 2;
      }
    }
  }
  g.cursor = 0;
  g.pass++;
  if ((!early || !g.timing) && g.pass < passes) {
    if ((g.series || oneByOne(g)) && !baseline && g.pass === 2) {
      const leader = rankResponses(g.baseline, g.after, comparable(g))[0]?.key;
      if (leader) g.candidates = [leader, ...g.candidates.filter(k => k !== leader)];
    }
    return;
  }
  // One failed read must not end the run: re-read only the probes that are short, at most twice.
  const short = g.candidates.filter((k) => (readings[k]?.length ?? 0) < passes);
  if (!early && short.length && g.pass < passes + 2) {
    g.fill = short;
    g.message = "Re-reading " + short.length + " missed probe" +
      (short.length > 1 ? "s" : "") + " for pot " + pot;
    return;
  }
  delete g.fill;
  if (baseline) {
    if (short.length) {
      // Still short after five passes: leave those probes out, visibly, and keep going.
      for (const k of short) {
        note(
          r,
          k,
          "left out of this run · " + (g.baseline[k]?.length ?? 0) +
            " of 3 baseline readings",
        );
        delete g.baseline[k];
      }
      g.candidates = g.candidates.filter((k) => !short.includes(k));
      const assigned = new Set(g.matches.map((m) => m.sensorKey));
      const available = g.candidates.filter((k) => !assigned.has(k)).length;
      const needed = g.singlePot ? 1 : r.setup.pots.length - g.matches.length;
      if (available < needed) {
        throw Error(
          "Only " + available + " free probes kept three baseline readings for " + needed + " unresolved pots. Check the probe reader.",
        );
      }
    }
    if (
      g.candidates.some((k) => {
        // A pot this run already watered and matched may still be soaking.
        if ((g.series || oneByOne(g)) && g.matches.some(m => m.sensorKey === k)) return false;
        const v = g.baseline[k].map((s) => s.v);
        return Math.max(...v) - Math.min(...v) > .5;
      })
    ) {
      g.baselineRetries = (g.baselineRetries ?? 0) + 1;
      if (oneByOne(g) && g.baselineRetries <= 6) {
        // Keep the two newest readings and take one more pass, until the soil settles.
        for (const k of g.candidates) g.baseline[k] = g.baseline[k].slice(-2);
        g.pass = 2;
        g.message = "Waiting for stable moisture before watering pot " + pot + ".";
        return;
      }
      if (g.baselineRetries > 2) {
        throw Error(
          "Moisture is still changing before watering. Review and retry when the readings settle.",
        );
      }
      g.baseline = {};
      resetScans(g);
      g.message = "Waiting for stable moisture before the next pulse.";
      return;
    }
    // Last check before water: every eligible board must be read or explicitly ruled out.
    const ready = covered(g);
    if (ready.blind.length) throw blindBoards(g, ready);
    if ((g.series || oneByOne(g)) && (short.length || coverageGap(ready))) {
      g.coverage = ready;
      if (oneByOne(g) && ready.short.length) {
        throw Error((ready.short.length === 1 ? "Sensor " + ready.short[0] + " stopped" :
          ready.short.length + " sensors stopped") + " giving readings.");
      }
      throw Error("Baseline incomplete. " + (coverageGap(ready) || short.join(", ")));
    }
    g.phase = "pulse";
    g.command = crypto.randomUUID();
    if (g.timing) g.openingWatch = { command: g.command, cursor: 0, samples: {} };
    g.message = "Baseline ready for pot " + r.setup.pots[g.potIndex].pot;
    return;
  }
  // Complete means every eligible identity is accounted for, not only the ones that answered.
  const needed = early ? 2 : passes;
  const cov = g.coverage = covered(g, needed);
  const gap = coverageGap(cov);
  const complete = !gap && (!g.timing || sinceRecheck(g.after,g.candidates,g.openingWatch?.due ?? Infinity)) &&
    g.candidates.every((k) => (g.after[k]?.length ?? 0) >= needed);
  // Single-pot trials show the immediate response and score three subsequent readings.
  const forMatching = g.timing ? latestThree(g.after) : g.singlePot
    ? Object.fromEntries(g.candidates.map(k => [k, (g.after[k] ?? []).slice(-3)]))
    : g.after;
  const rises = rankResponses(g.baseline, forMatching, comparable(g));
  const winner = clearResponse(rises, complete);
  const best = (g.series || oneByOne(g)) && winner && winner.delta < .3 ? null : winner;
  finishScan(r,i,pot,complete,cov,rises,best,best?"Clear response":gap||(!complete?"Incomplete readings":rises.length?"No distinct, sustained rise":"No rise recorded"));
}
function finishScan(r:Run,i:Inventory,pot:number,complete:boolean,cov:Coverage,rises:Rise[],best:Rise|null,reason:string, metrics?:AdaptiveEvidence|null, flatCheck = false) {
  const g=r.progress;
  const evidence=(g.evidence??={})[pot]={rises:rises.slice(0,8),complete,coverage:cov,reason,...(flatCheck ? {flatCheck:true as const} : {}),...(metrics ? {adaptive:metrics} : {})};
  if (best && g.handoffVersion) {
    // Preserve the winning probe's actual calibrated sweeps, including negative values.
    // Relative rise alone cannot prove that the absolute moisture value can drive irrigation.
    g.evidence![pot].postVwc = (g.after[best.key] ?? []).slice(-2).map(sample => sample.v);
  }
  if (best && g.timing && g.openedAt) {
    const base=g.rule===2 ? (g.baseline[best.key][0].v+g.baseline[best.key][1].v)/2 : g.baseline[best.key]?.at(-1)?.v;
    const first=[...(openingSamples(g.openingWatch,g.openedAt)[best.key]??[]),...(g.after[best.key]??[])].find(s=>s.c !== undefined && base !== undefined && s.v-base>=(metrics?.required ?? autoPairPolicy.minRiseVwcPoints)-1e-9);
    if (first?.c) g.evidence![pot].firstRiseMs=first.c-g.openedAt;
  }
  if (neverStops(g)) {
    const crossings = g.deferred?.[pot]?.seen ?? (best ? [best.key] : []);
    // A single spike or a contested rise cannot account for this pulse.
    if (!best) unanswered(g, pot);
    if (!g.greedy) withdrawProposals(g, crossings, "Sensor conflict");
  }
  const prior = best
    ? g.matches.find((m) => m.sensorKey === best.key)
    : undefined;
  // A sensor that already rose for another pot in this run, without becoming its match, cannot be
  // told apart from that pot's water still arriving.
  const loose = !g.greedy && best && !prior && g.loose?.[best.key] !== undefined && g.loose[best.key] !== pot;
  if (loose) {
    g.missing.push(pot);
    evidence.reason = "Sensor conflict";
  } else if (prior && neverStops(g)) {
    // Two valves raised one sensor. Neither claim is kept; both pots are flagged.
    g.matches = g.matches.filter((m) => m !== prior);
    g.missing.push(pot);
    if (!g.missing.includes(prior.pot)) g.missing.push(prior.pot);
    evidence.reason = "Sensor conflict";
    (g.evidence ??= {})[prior.pot] = { ...(g.evidence?.[prior.pot] ?? { rises: [] }), reason: "Sensor conflict" };
    (g.loose ??= {})[best!.key] = pot;
  } else if (prior) {
    if (g.sequence || g.series) {
      // A reserved probe can expose a plumbing conflict. Keep its first assignment and
      // evidence intact; the current outlet remains unresolved and the sequence pauses.
      g.missing.push(pot);
      evidence.reason = best!.key + " is already matched to pot " + prior.pot +
        " and rose again. Review both outlets.";
    } else {
      // Historical batch runs had provisional results until the whole batch was scored.
      g.matches = g.matches.filter((m) => m !== prior);
      g.missing.push(prior.pot, pot);
      evidence.reason = "More than one outlet produced this response";
      if (g.evidence?.[prior.pot]) g.evidence[prior.pot].reason = evidence.reason;
    }
  } else if (best) {
    const v = route(i.machine.map, pot);
    const saved = i.pairs.find((p) => valveId(p) === normalizedValveKey(v.key));
    const elsewhere = i.pairs.filter((p) => sensorId(p) === best.key && p !== saved);
    if (elsewhere.length) {
      g.missing.push(pot);
      evidence.reason = "Responding probe already has a controller route" +
        (r.setup.retest ? " (" + elsewhere.map((p) => p.name).join(", ") + ")" : "");
    } else if (saved && sensorId(saved) && sensorId(saved) !== best.key) {
      // A disagreement is shown for a person to settle. Nothing is changed on the controller.
      g.missing.push(pot);
      evidence.reason = "Saved sensor is " + sensorId(saved) + " but " + best.key + " responded";
    } else {
      recordMatch(g, {
        pot,
        name: saved?.name ?? v.name,
        valveKey: v.key,
        sensorKey: best.key,
        delta: best.delta,
        ...(saved ? { installed: true } : {}),
      });
    }
  } else g.missing.push(pot);
  g.lastPot = pot;
  g.archive = liveTrace(r, i.machine)!;
  if (!g.greedy && neverStops(g) && !g.pending?.[pot] && !g.matches.some((m) => m.pot === pot)) {
    for (const rise of rises) if (rise.delta >= (g.adaptiveVersion ? adaptivePolicy.minimum : autoPairPolicy.minRiseVwcPoints) - 1e-9 && g.loose?.[rise.key] === undefined) (g.loose ??= {})[rise.key] = pot;
  }
  // A second clear claim on a pending delayed sensor makes both ambiguous.
  // Keep both claims together so neither wins by being scored first.
  if (best && g.deferred && Object.values(g.deferred).some(row => row.candidate?.sensorKey === best.key)) {
    g.deferred[pot] ??= { seen: [best.key] };
  }
  if (g.deferred?.[pot]) {
    const candidate = g.matches.find(m => m.pot === pot);
    if (candidate) {
      g.deferred[pot].candidate = candidate;
      g.matches = g.matches.filter(m => m.pot !== pot);
      g.missing.push(pot);
    }
  }
  delete g.settling;
  g.baselineRetries = 0;
  if (g.series) {
    g.missing = r.setup.pots.filter(p => !g.matches.some(m => m.pot === p.pot)).map(p => p.pot);
    const next = nextSeriesPot(r);
    if (g.matches.some(m => m.pot === pot) && next !== undefined) {
      prepareSeriesPot(r, next, g.after);
    } else {
      r.status = "review";
      g.phase = "review";
      g.message = next === undefined ? "All remaining pots matched. Review the field and automatic results."
        : "Paused at pot " + pot + ": " + evidence.reason + ". Review its trace before watering again.";
    }
    return;
  }
  if (g.singlePot === pot) {
    r.status = "review";
    g.phase = "review";
    g.missing = r.setup.pots.filter((p) => !g.matches.some((m) => m.pot === p.pot)).map((p) => p.pot);
    g.message = "Pot " + pot + " · " + evidence.reason + ". Single-pot test finished.";
    return;
  }
  const unmatched = !g.matches.some(m => m.pot === pot);
  if (g.sequence && unmatched && !neverStops(g)) {
    // Runs started under an older rule keep their hold.
    r.status = "review";
    g.phase = "review";
    g.missing = r.setup.pots.filter((p) => !g.matches.some((m) => m.pot === p.pot)).map((p) => p.pot);
    g.message = "Paused at pot " + pot + ": " + evidence.reason + ". No other valve was opened.";
    return;
  }
  g.command = "";
  g.pulseAt = 0;
  delete g.openedAt;
  delete g.acknowledgedAt;
  delete g.openingWatch;
  g.potIndex = g.queue
    ? (g.queue.shift() ?? r.setup.pots.length)
    : g.potIndex + 1;
  resetScans(g);
  // Two recent, complete confirmation passes can double as the next baseline.
  // The worker rechecks eligibility, stability and age before the next pulse.
  if (g.rule === 2) {
    const reserved = new Set(reservedMatches(g).map(m => m.sensorKey));
    g.candidates = g.candidates.filter(k => !reserved.has(k));
  }
  // Keep unanswered pulses on the record even when a later match is isolated.
  // Greedy runs always measure the whole fleet again. A stable, complete
  // pair is also the next baseline. Never use a partial or stale pass.
  const reuse = complete && (!unmatched || flatCheck || !!g.greedy) && g.candidates.every((key) => {
    const samples = g.after[key];
    return oneByOne(g)
      ? samples.length >= 2 && Date.now() - samples[samples.length - 2].t < Math.max(15 * 60000, 3 * passMs(g))
      : samples.length >= 3 && Date.now() - samples[samples.length - 2].t < 5 * 60000;
  });
  g.baseline = reuse
    ? Object.fromEntries(
      g.candidates.map((key) => [key, g.after[key].slice(-2)]),
    )
    : {};
  if (reuse && g.greedy && metrics?.verification && !metrics.review) {
    const point = metrics.verification;
    g.baseline[point.key] = [g.baseline[point.key][1], point];
  }
  if (reuse) g.pass = 2;
  g.after = {};
  if (g.potIndex >= r.setup.pots.length) {
    reviewDeferred(g);
    r.status = "review";
    g.phase = "review";
    g.message = g.matches.length + " of " + r.setup.pots.length +
      " pots matched. Review the results.";
  } else {
    g.phase = "baseline";
    g.message = (reuse ? "Checking the recent baseline for pot " : "Collecting a fresh baseline for pot ") +
      r.setup.pots[g.potIndex].pot;
  }
}
// A matched pot still soaking would look like a response to the next pot's water. While its sensor is
// climbing before the valve opens, it cannot count for or against the pot being tested.
function comparable(g: Progress) {
  if (!oneByOne(g)) return g.candidates;
  const matched = new Set(g.matches.map((m) => m.sensorKey));
  return g.candidates.filter((k) => {
    const pre = g.baseline[k] ?? [];
    return !matched.has(k) || !pre.length || pre.at(-1)!.v - pre[0].v <= .1;
  });
}
const vwc = (g: Progress, raw: number) =>
  g.coefficients.reduceRight((value, c) => value * raw + c, 0);
function nextSeriesPot(r: Run) {
  return r.field_continuation?.pots.find(pot => !r.progress.matches.some(m => m.pot === pot));
}
// Each pot is an individually fenced 10-second trial. The SQL pulse guard only accepts its
// current singlePot with an empty queue. A verdict advances the saved cursor transactionally.
function prepareSeriesPot(r: Run, pot: number, previous: Record<string, Sample[]>) {
  const g = r.progress;
  g.potIndex = r.setup.pots.findIndex(p => p.pot === pot);
  if (g.potIndex < 0) throw Error("Pot is missing from the saved setup.");
  g.singlePot = pot;
  g.queue = [];
  g.phase = "baseline";
  g.command = "";
  g.pulseAt = 0;
  delete g.openedAt;
  delete g.acknowledgedAt;
  delete g.fill;
  delete g.unsure;
  delete g.coverage;
  g.baselineRetries = 0;
  g.holds = g.tries = g.streak = g.holdUntil = 0;
  resetScans(g);
  g.baseline = {};
  g.after = {};
  // Reuse two recent actual captures only after surveying the current inventory. Always
  // capture one new baseline per probe for this pot. An older sweep falls back to new passes.
  if (g.candidates.length && g.candidates.every(k => {
    const a = previous[k]?.slice(-2);
    return a?.length === 2 && a[0].c && a[1].c && a[0].c < a[1].c && Date.now() - a[0].c < 15 * 60000;
  })) {
    g.baseline = Object.fromEntries(g.candidates.map(k => [k, previous[k].slice(-2)]));
    g.pass = 2;
  }
  g.message = "Collecting the baseline for pot " + pot + ".";
}
async function startSeries(r: Run, m: Machine) {
  const plan = r.field_continuation, g = r.progress;
  if (!plan || (g.series && (g.pulseAt || g.unconfirmed?.length))) {
    throw Error("Review the previous pulse before continuing.");
  }
  const i = await inventory(m);
  checkController(i);
  const coeff = checkSelection(i, r.setup, g.matches);
  if (JSON.stringify(coeff) !== JSON.stringify(g.coefficients)) throw Error("The soil curve changed.");
  const free = unpairedProbes(i);
  const ids = new Set(free.map(p => p.key));
  for (const field of plan.field) {
    if (!ids.has(field.key) || !r.setup.pots.some(p => p.pot === field.pot)) throw Error("A field-verified probe or pot is unavailable.");
    const existing = g.matches.find(m => m.pot === field.pot || m.sensorKey === field.key);
    if (existing && (existing.pot !== field.pot || existing.sensorKey !== field.key)) throw Error("A field result conflicts with a saved match.");
    if (!existing) {
      const v = route(m.map, field.pot);
      g.matches.push({pot:field.pot, name:v.name, valveKey:v.key, sensorKey:field.key, delta:vwc(g,field.after)-vwc(g,field.before)});
    }
  }
  const pot = nextSeriesPot(r);
  if (!pot || plan.pots.some(p => !r.setup.pots.some(c => c.pot === p) || g.unconfirmed?.some(u => u.pot === p))) {
    throw Error("These pots are complete or need review of an earlier pulse.");
  }
  if (!g.series) {
    for (const p of [...plan.pots, ...plan.field.map(f => f.pot)]) {
      if (g.evidence) delete g.evidence[p];
    }
  }
  g.series ??= {startedAt:Date.now(), known:Object.keys(g.watch?.samples ?? {}).filter(k => ids.has(k))};
  g.series.known = [...new Set([...g.series.known,...g.matches.map(m=>m.sensorKey)])];
  g.probes = free;
  g.candidates = [];
  g.reads = {};
  g.decisions = [];
  g.repulse = [];
  delete g.archive;
  g.missing = r.setup.pots.filter(p => !g.matches.some(m => m.pot === p.pot)).map(p => p.pot);
  prepareSeriesPot(r, pot, {});
  const now = new Date().toISOString();
  requireData(await table().update({status:"running", progress:g, revision:r.revision+1,
    dispatch_after:now, updated_at:now, lease_until:null, dispatch_token:null})
    .eq("id",r.id).eq("status","review").eq("revision",r.revision).select("id").single());
}
function keep(w: Watch, key: string, sample: Sample) {
  const list = w.samples[key] ??= [];
  list.push(sample);
  if (list.length > WATCH_KEEP) list.splice(0, list.length - WATCH_KEEP);
}
function endWatch(r: Run, why: string) {
  r.status = "review";
  r.progress.phase = "review";
  r.progress.message = why + " No valve was opened.";
}
// Read-only by construction: this function reads probes and copies scheduled readings. It never
// queues a command, never touches the pulse phase, and ends by returning the run to review.
async function watchProbes(r: Run, i: Inventory) {
  const g = r.progress, w = g.watch!;
  if (Date.now() >= w.until) {
    return endWatch(
      r,
      "Live readings ended after " +
        Math.round((w.until - w.startedAt) / 60000) + " minutes.",
    );
  }
  if (Date.now() < (g.holdUntil ?? 0)) return;
  const free = probes(i), paired = new Set(i.pairs.map(sensorId));
  const next = w.probes[w.cursor]?.key;
  w.probes = free.filter(p => !paired.has(p.key));
  w.scheduled = free.filter(p => paired.has(p.key)).map(p => p.key);
  const position = w.probes.findIndex(p => p.key === next);
  w.cursor = position >= 0 ? position : Math.min(w.cursor, w.probes.length);
  if (!w.probes.length && !w.scheduled.length) {
    return endWatch(r, "Every followed sensor is now in an experiment.");
  }
  const label = () =>
    "Reading " + (w.probes.length + w.scheduled.length) +
    " sensors that are not in an experiment · pass " + (w.sweeps + 1) + " · " +
    Math.min(w.cursor, w.probes.length) + "/" + w.probes.length +
    " probed. No valve opens.";
  const started = Date.now();
  let saved = started;
  while (Date.now() - started < READ_BUDGET_MS) {
    if (w.cursor >= w.probes.length) {
      // One pass finished: bring in what the controller recorded on its own schedule meanwhile.
      await copyScheduled(r, w);
      w.sweepMs = Date.now() - w.sweepStarted;
      w.sweepStarted = Date.now();
      w.sweeps++;
      w.cursor = 0;
      // Save each finished pass before starting the next one.
      break;
    }
    const probe = w.probes[w.cursor], asked = Date.now();
    let read = await rawProbe(probe, i.machine);
    if ("fault" in read && read.state === "busy") {
      await sleep(1500); // the reader was serving a scheduled measurement
      read = await rawProbe(probe, i.machine);
    }
    const prior = w.reads[probe.key];
    const noteAs = (state: ReadState, detail?: string) => {
      w.reads[probe.key] = {
        state,
        t: Date.now(),
        ...(detail ? { detail } : {}),
        ...(state === "ok"
          ? { last: Date.now() }
          : prior?.last
          ? { last: prior.last }
          : {}),
      };
    };
    if ("fault" in read) {
      if (read.fatal) {
        throw Error(
          "Probe " + probe.key + ": " + read.fault + ". Live readings stopped.",
        );
      }
      noteAs(read.state, read.fault);
      g.streak = (g.streak ?? 0) + 1;
      if (g.streak >= 4) {
        g.holds = (g.holds ?? 0) + 1;
        g.streak = 0;
        if (g.holds > 5) {
          throw Error(
            "The probe reader stopped answering (last: probe " + probe.key +
              " · " + read.fault + "). Live readings stopped.",
          );
        }
        g.holdUntil = Date.now() + Math.min(120000, 15000 * 2 ** (g.holds - 1));
        g.message = "Probe reader is not answering (probe " + probe.key + " · " +
          read.fault + "). Retry " + g.holds + "/5 at " + clock(g.holdUntil) +
          ".";
        return;
      }
    } else {
      g.streak = 0;
      g.holds = 0;
      g.readMs = Math.round(
        g.readMs ? .8 * g.readMs + .2 * (Date.now() - asked) : Date.now() - asked,
      );
      const raw = "raw" in read ? read.raw : NaN, v = vwc(g, raw);
      if (Number.isFinite(raw) && raw > 0 && Number.isFinite(v)) {
        const c = "raw" in read ? read.capturedAt : undefined;
        keep(w, probe.key, { v, raw, t: Date.now(), ...(c ? { c } : {}) });
        noteAs("ok");
      } else if ("raw" in read) noteAs("invalid", "raw value " + raw);
      else noteAs("silent");
    }
    w.cursor++;
    if (Date.now() - saved > 10000) {
      g.message = label();
      if (!await checkpoint(r)) return;
      saved = Date.now();
    }
    await sleep(WATCH_YIELD_MS);
  }
  g.message = label();
}
// The database reads these through the run, so they are that run's own machine's readings.
async function copyScheduled(r: Run, w: Watch) {
  if (!w.scheduled.length) return;
  const g = r.progress, eligible = new Set(w.scheduled);
  const rows = await db.rpc("rhee_watch_scheduled", {rid:r.id, since_time:new Date(w.syncedAt).toISOString()});
  // A failed copy is retried at the next pass; the probed sensors are unaffected.
  if (rows.error) return;
  for (const row of rows.data ?? []) {
    if (!eligible.has(row.sensor_key)) continue;
    const c = Date.parse(row.device_recorded_at), raw = Number(row.raw_value);
    if (!Number.isFinite(c)) continue;
    w.syncedAt = Math.max(w.syncedAt, c);
    const v = vwc(g, raw);
    // An acknowledgement or zero frame is not moisture.
    if (!Number.isFinite(raw) || raw <= 0 || !Number.isFinite(v)) {
      w.reads[row.sensor_key] = { state: "invalid", t: c, detail: "raw value " + raw };
      continue;
    }
    keep(w, row.sensor_key, {
      v,
      raw,
      t: Date.parse(row.server_received_at) || c,
      c,
    });
    w.reads[row.sensor_key] = { state: "ok", t: c, last: c };
  }
}
// One bounded, serialized read per probe per visit. This only observes; the timed
// valve closes independently, including if this worker dies while reading.
async function captureOpening(r: Run, i: Inventory, stop=false) {
  const g=r.progress,w=g.openingWatch;
  if (!w || w.command !== g.command || !g.candidates.length) return;
  if(g.rule===2 && g.readerProtocol!==1){
    const reader=i.machine.reader;if(!reader)throw noReader(i.machine);
    const keys=[...g.candidates].sort(), eligible=new Map(runProbes(r.setup,i,g).map(p=>[p.key,p.id]));
    if(keys.some(k=>eligible.get(k)!==g.probes.find(p=>p.key===k)?.id))throw Error("Opening-watch inventory changed.");
    if(stop&&!w.localId)return;
    const existing=!!w.localId,id=w.localId??crypto.randomUUID();
    const response=await fetch(reader.baseUrl.replace(/\/$/,"")+"/api/probe-sweep",{method:"POST",redirect:"error",
      headers:{Authorization:"Basic "+btoa(reader.user+":"+reader.password),"Content-Type":"application/json"},
      body:JSON.stringify({id,keys,existing,stop}),signal:AbortSignal.timeout(12000)});
    if(!response.ok)throw Error("Opening watch unavailable.");
    const job=await response.json();
    if(job.id!==id||JSON.stringify(job.keys)!==JSON.stringify(keys)||!Array.isArray(job.rows))throw Error("Invalid opening watch receipt.");
    w.localId=id;
    for(const row of job.rows)if(keys.includes(row.key)&&Number.isFinite(row.began)&&Number.isFinite(row.c)&&Number.isFinite(row.raw))
      appendCapture(w,row.key,{asked:row.began,c:row.c,t:Date.now(),raw:row.raw,v:vwc(g,row.raw)});
    if(stop||job.end!==null)delete w.localId;
    return;
  }
  if(stop)return;
  const began=Date.now(), allowed=new Map(runProbes(r.setup,i,g).map(p=>[p.key,p.id]));
  for(let n=0;n<g.candidates.length && Date.now()-began<6000;n++) {
    const asked=Date.now();
    if(w.due && asked>=w.due) break;
    const key=g.candidates[w.cursor++ % g.candidates.length], probe=g.probes.find(p=>p.key===key);
    if(!probe || allowed.get(key)!==probe.id) continue;
    const result=await rawProbe(probe,i.machine);
    if("raw" in result && result.capturedAt !== undefined) appendCapture(w,key,{asked,t:Date.now(),c:result.capturedAt,raw:result.raw,v:vwc(g,result.raw)});
  }
}
async function pulse(r: Run, i: Inventory) {
  const m = i.machine, project = m.projectId, device = m.deviceId;
  const g = r.progress,
    pot = r.setup.pots[g.potIndex].pot,
    v = route(m.map, pot);
  if (!m.enabled) throw Error(m.reason ?? "Calibration is not enabled here.");
  if (
    g.unconfirmed?.some((u) => u.pot === pot) && !g.repulse?.includes(pot)
  ) {
    throw Error(
      "Pot " + pot +
        " has an unconfirmed pulse. Choose it explicitly to pulse this outlet again.",
    );
  }
  if (!reportsOutputTiming(i.runtime, i.executor)) {
    throw Error(m.label + " cannot verify valve timing. Check the controller before retrying.");
  }
  if (g.rule === 2) {
    if (!g.timing || !g.openingWatch || g.openingWatch.command !== g.command) throw Error("Refresh the timed baseline.");
    const hold = pulseHold(m, i.runtime, i.executor);
    if (hold) throw Error(hold);
  }
  if (g.series && (nextSeriesPot(r) !== pot || g.singlePot !== pot || g.queue?.length !== 0)) {
    throw Error("The outlet is outside the current continuation step.");
  }
  const free = !g.rule && (g.series || g.singlePot) ? unpairedProbes(i) : runProbes(r.setup, i, g);
  if (g.probes.some(probe => !free.some(current => current.key === probe.key && current.id === probe.id))) {
    throw Error("Available probes changed. Refresh the baseline before continuing.");
  }
  if (g.series) {
    if (free.length !== g.probes.length) {
      throw Error("Available probes changed. Refresh the baseline before continuing.");
    }
  }
  if (!m.reader) throw noReader(m);
  const liveRoute = requireData(
    await db.from("manual_valve_routes").select("status,relay_address,channel")
      .eq("project_id", project).eq("device_id", device).eq("pot_number", pot)
      .single(),
  );
  if (
    liveRoute.status !== "confirmed" ||
    normalizedValveKey(liveRoute.relay_address + ":" + liveRoute.channel) !==
      normalizedValveKey(v.key)
  ) {
    throw Error(
      "The physical valve route changed. Review the field map before testing this pot.",
    );
  }
  if (
    !i.executor.manual_water_enabled ||
    Deno.env.get("RHEE_DISCOVERY_PULSES_ENABLED") !== "1" ||
    Deno.env.get("CONTROL_COMMAND_INTAKE_ENABLED") !== "1"
  ) throw Error("Timed pulses are disabled on " + m.label + ".");
  const last = Math.min(
    ...g.candidates.map((k) => g.baseline[k]?.at(-1)?.t ?? 0),
  );
  if (Date.now() - last > baselineAgeMs(g)) {
    g.phase = "baseline";
    resetScans(g);
    g.baseline = {};
    g.message = "Refreshing the baseline before watering.";
    return;
  }
  const hold = requireData(
    await db.from("manual_hold_sessions").select("id").eq("project_id", project)
      .eq("device_id", device).in("status", ["opening", "open"]).limit(1),
  );
  if (hold.length) throw Error("Manual watering is in progress.");
  const now = Date.now();
  const armed = g.timing ? captureOpening(r,i).catch(() => {}) : Promise.resolve();
  const queued = await db.rpc("pulse_rhee_discovery", {
    run_id: r.id,
    expected_revision: r.revision,
    pot,
    cmd: g.command,
    expected_valve: v.key,
  });
  await armed;
  if (queued.error) {
    // An SQLSTATE means the database rejected the pulse and rolled back: nothing was queued.
    if (/^[0-9A-Z]{5}$/.test(queued.error.code ?? "") &&
        !queued.error.code.startsWith("08") && queued.error.code !== "40003") {
      // Every machine rests between waterings. Wait it out, then read a fresh baseline before any water.
      if (oneByOne(g) && /already active or cooling down/.test(queued.error.message)) {
        g.phase = "baseline";
        resetScans(g);
        g.baseline = {};
        throw new Outage("Waiting for the rest time between waterings.");
      }
      throw Error(queued.error.message);
    }
    // Otherwise the reply was lost and the pulse may have queued. Queuing moves the run to
    // "receipt" in the same transaction, so fence the row while it still says "pulse": the
    // revision bump makes a late enqueue fail, and no match means the pulse is already queued.
    const fence = await table().update({ revision: r.revision + 1 }).eq(
      "id",
      r.id,
    ).eq("revision", r.revision).eq("progress->>phase", "pulse").select(
      "revision",
    );
    if (fence.error) {
      unconfirmed(g, pot, "the pulse request may have queued");
      throw Error(
        "Pot " + pot + ": the pulse request got no reply (" +
          queued.error.message +
          "). It may have queued, so Autopair will not pulse this outlet again on its own.",
      );
    }
    if (fence.data?.length) {
      r.revision = fence.data[0].revision;
      throw Error(
        "Pot " + pot + ": the pulse request did not reach the database (" +
          queued.error.message + "). It was withdrawn. The valve did not open.",
      );
    }
  }
  g.phase = "receipt";
  g.pulseAt = now;
  g.message = "Waiting for controller confirmation for pot " + pot;
}
function unconfirmed(g: Progress, pot: number, why: string) {
  const key = normalizedValveKey(g.selectedValves?.[pot]);
  if (key) (g.valveChecks ??= {})[key] = { at: Date.now(), why };
  g.unconfirmed = [
    ...(g.unconfirmed ?? []).filter((u) => u.pot !== pot),
    { pot, at: g.pulseAt || Date.now(), why },
  ];
  g.repulse = (g.repulse ?? []).filter((p) => p !== pot);
  (g.evidence ??= {})[pot] = {
    rises: [],
    complete: false,
    reason: "Pulse not confirmed · " + why,
  };
}
async function receipt(r: Run, m: Machine) {
  const g = r.progress, pot = r.setup.pots[g.potIndex].pot;
  const c = requireData(
    await db.from("project_control_commands").select(
      "id,status,result,error,started_at,completed_at,expires_at",
    ).eq("project_id", r.project_id).eq("device_id", r.device_id).eq(
      "client_request_id",
      g.command,
    ).single(),
  );
  // Never claimed and no longer claimable: the controller cannot have opened the valve.
  if (
    !c.started_at &&
    (["expired", "canceled"].includes(c.status) ||
      (["queued", "accepted"].includes(c.status) &&
        Date.parse(c.expires_at) < Date.now()))
  ) {
    g.phase = "review"; // A terminal, unclaimed command cannot open the valve.
    throw Error(
      "Pot " + pot + ": the controller never picked up the pulse sent at " +
        clock(g.pulseAt) + " (" + (c.error || "it expired unclaimed") +
        "). The valve did not open.",
    );
  }
  // A failed command normally means an opening is possible. Only the controller's
  // explicit pre-open refusal for this exact pulse allows a new baseline. A lost
  // reply, a text error, an old executor or any sign of an opening stays on hold.
  const refusal = c.result?.admission;
  const assigned = route(m.map, pot).key;
  const [board, channel] = assigned.split(":").map(Number);
  if (neverStops(g) && g.outputTiming && !g.repulse?.includes(pot) &&
      !g.unconfirmed?.some((u) => u.pot === pot) && !g.openedAt && !g.acknowledgedAt &&
      c.status === "failed" && c.started_at && c.completed_at && isRunId(c.id) &&
      c.result?.dryRun === false && !c.result.pulses && !c.result.interrupted && !c.result.interruptions &&
      refusal?.code === "automatic_busy_before_open" && refusal.commandId === c.id &&
      refusal.pulseId === c.id + ":" + assigned && refusal.relayAddress === board &&
      refusal.address === channel && refusal.durationMilliseconds === m.pulseSeconds * 1000) {
    if (g.automaticWaits?.[pot]) {
      g.phase = "review";
      r.status = "review";
      g.message = "Automatic watering still has the supply. No pulse started for pot " + pot + ".";
      g.missing = r.setup.pots.filter((p) => !g.matches.some((match) => match.pot === p.pot)).map((p) => p.pot);
      return;
    }
    (g.automaticWaits ??= {})[pot] = c.id;
    g.quietUntil = Date.now() + RECHECK_MS;
    g.phase = "baseline";
    g.message = "Waiting for automatic watering before a fresh baseline for pot " + pot + ".";
    g.command = "";
    g.pulseAt = 0;
    g.baseline = {};
    g.after = {};
    delete g.openingWatch;
    resetScans(g);
    return;
  }
  const timed = c.result?.pulses?.[0];
  const output = timed?.outputTiming;
  // Saved runs can predate the capability flag. Never downgrade a two-sweep receipt.
  const strict = g.rule === 2;
  const opened = Date.parse(strict ? output?.onAt : timed?.startedAt);
  const closed = Date.parse(timed?.closedAt);
  const completed = Date.parse(c.completed_at);
  const routeKey = route(m.map, pot).key;
  const recordedRoute = String(timed?.pulseId ?? "").split(":").slice(1).join(":");
  const expectedSeconds = g.singlePot ? m.singlePulseSeconds : m.pulseSeconds;
  // Only the controller sees the full driver interval. Network delivery may be later.
  const duration = expectedSeconds * 1000, tolerance = 500;
  const verifiedOutput = !strict || (
    timed?.ok === true && timed.status === "closed" && !timed.interruptedBy && output?.durationMs === duration &&
    [output.openMs, output.offRequestedMs, output.offConfirmedMs].every(n => Number.isSafeInteger(n) && n >= 0) &&
    output.openMs <= tolerance && output.offRequestedMs - output.openMs >= duration - tolerance &&
    output.offConfirmedMs >= output.offRequestedMs && output.offConfirmedMs <= duration + tolerance &&
    opened >= Date.parse(timed.startedAt) && opened >= g.pulseAt - 1000 &&
    Math.abs(closed - opened - output.offConfirmedMs) <= tolerance &&
    closed - opened >= duration - tolerance && closed - opened <= duration + tolerance &&
    closed <= completed + 1000 && completed <= Date.now() + 1000);
  const verifiedTimer = verifiedOutput && ((!g.series && !g.timing) || (timed?.commandId === c.id && c.id &&
    String(timed?.pulseId ?? "").startsWith(c.id + ":") && c.result?.failSafe === "controller_timed_pulse" &&
    normalizedValveKey(recordedRoute) === normalizedValveKey(routeKey) &&
    c.result?.durationSeconds === expectedSeconds && Number.isFinite(opened) &&
    completed - opened >= duration - 500));
  const clean = verifiedTimer && c.status === "succeeded" && c.result &&
    c.result.dryRun === false && Array.isArray(c.result.pulses) &&
    c.result.pulses.length === 1 && !c.result?.interruptions?.length &&
    !c.result?.interrupted && !c.result?.interruptedBy;
  if (!clean) {
    // The controller names why a pulse did not end on its own timer.
    const cause = [c.result?.interrupted, c.result?.interruptedBy, ...(c.result?.interruptions ?? []).map(
      (entry: { interruptedBy?: unknown }) => entry?.interruptedBy,
    )];
    const mayBeOpen = cause.some((by) => by === "close_failed" || by === "close_not_confirmed");
    const settled = ["succeeded", "failed", "expired", "canceled"].includes(
      c.status,
    );
    if (!settled && Date.now() - g.pulseAt <= 180000) return;
    // Claimed by the controller without a clean receipt: the valve may have opened.
    const why = c.status === "succeeded"
      ? !verifiedOutput ? "output timing or shutoff was not confirmed. Check this valve now" : !verifiedTimer ? "the timed receipt did not verify the expected outlet, duration and opening" : mayBeOpen ? "the valve did not confirm that it closed, check this pot now" : "the controller reported an interrupted or simulated pulse"
      : settled
      ? "the controller reported " + c.status +
        (c.error ? " · " + c.error : "")
      : "no receipt after 3 minutes (still " + c.status + ")";
    unconfirmed(g, pot, why);
    throw Error(
      "Pot " + pot + ": the pulse sent at " + clock(g.pulseAt) +
        " was not confirmed (" + why +
        "). The valve may have opened. Autopair will not pulse this outlet again on its own.",
    );
  }
  if (Number.isFinite(opened)) g.openedAt = opened;
  if (strict) g.output = { pot, requestedMs: output.offRequestedMs, confirmedMs: output.offConfirmedMs,
    reportLagMs: Math.max(0, completed - closed) };
  else delete g.output;
  g.acknowledgedAt = Date.parse(c.completed_at) || Date.now();
  if (g.timing) {
    const w=g.openingWatch;
    if (!w || w.command!==g.command || !g.openedAt) throw Error("Opening watch does not match this receipt.");
    const off = g.rule === 2 || timed.closedAt != null ? closed : g.acknowledgedAt;
    if (!Number.isFinite(off) || off < opened + expectedSeconds*1000-500 || off > g.acknowledgedAt+1000)
      throw Error("The closing time on this pulse could not be verified.");
    w.closedAt=off; w.due=off+RECHECK_MS;
  }
  if (g.repulse?.includes(pot)) {
    const key = normalizedValveKey(routeKey);
    if (!key || !Number.isFinite(closed)) throw Error("The closing time on this pulse could not be verified.");
    (g.valveChecks ??= {})[key] = { at: Date.now() };
    g.repulse = g.repulse.filter(p => p !== pot);
  }
  g.unconfirmed = (g.unconfirmed ?? []).filter((u) => u.pot !== pot);
  g.phase = "observe";
  resetScans(g);
  g.message = g.timing ? "Output off. Watching VWC until the one-minute recheck." : g.singlePot ? "Pulse confirmed. Reading the first sensor responses." : "Pulse confirmed. Waiting for water to reach the probes.";
}
function automaticHandoff(r: Run) {
  const g = r.progress;
  return g.handoffVersion === 1 && g.intent?.phase === "pairing" && !g.intent.experimentId &&
    !r.setup.retest && !r.setup.existing?.length && !g.intent.alerts?.enabled &&
    neverStops(g) && !g.handoffError && !g.unconfirmed?.length && !g.missing.length &&
    !g.flagged?.length && !g.leftOut?.length && !g.unanswered?.length &&
    !Object.keys(g.pending ?? {}).length && !Object.keys(g.deferred ?? {}).length &&
    g.matches.length === r.setup.pots.length && !reviewPots(g).length &&
    r.setup.pots.every(({pot}) => {
      const evidence = g.evidence?.[pot];
      return evidence?.complete && evidence.reason === "Matched" && evidence.adaptive?.review === false &&
        g.matches.some(m => m.pot === pot && !m.installed && m.valveKey === g.selectedValves?.[pot]);
    });
}

function calibrationIssue(r: Run) {
  const g = r.progress;
  if (!g.handoffVersion) return;
  const invalid = g.matches.filter(({pot}) => {
    const samples = g.evidence?.[pot]?.postVwc;
    return samples?.length !== 2 || samples.some(v => !Number.isFinite(v) || v < 0 || v > 100);
  });
  if (invalid.length) return "Check the soil curve for pot " + invalid.map(m => m.pot).join(", ") +
    ". Two readings within 0–100% VWC are required. Choose a verified calibration before starting.";
}

// The scheduled worker uses the same plan compiler as the signed-in experiment builder.
// Both the install and launch RPCs fence the lease and revalidate the actor and inventory.
async function continueHandoff(r: Run, i: Inventory) {
  const g = r.progress;
  if (!automaticHandoff(r) || calibrationIssue(r)) throw Error("Review these matches before continuing.");
  const access = requireData(await db.from("portal_access").select("role")
    .eq("project_id", r.project_id).eq("access_scope", "project").eq("user_id", r.owner_id).maybeSingle());
  if (!["admin", "researcher"].includes(access?.role)) throw Error("Researcher access is required.");
  if (g.handoffPhase === "install") return await apply(r, i);

  const positions = new Map(g.matches.map(m => [m.name, {zone: Math.ceil(m.pot / 25), pot_number: m.pot}]));
  const inventoryNow = inventoryFromDeviceConfig(i.config, positions);
  const assignments = r.setup.pots.map(({pot, group, target}) => {
    const match = g.matches.find(m => m.pot === pot)!;
    const pairing = inventoryNow.find((p: {name:string}) => p.name === match.name);
    if (!pairing || pairing.sensor_key !== match.sensorKey ||
        normalizedValveKey(pairing.valve_key) !== normalizedValveKey(match.valveKey) ||
        pairing.calibration_name !== r.setup.curve || pairing.measurement_interval_ms !== 30000 ||
        pairing.valve_open_time_ms !== 1000 || pairing.wtc_percent_limit !== -999999) {
      throw Error("The installed settings for pot " + pot + " changed. Check the controller.");
    }
    return {pairing_name: match.name, treatment: group.trim(), watering_enabled: target !== null,
      target_vwc_percent: target, valve_open_seconds: 1, measurement_interval_minutes: 0.5};
  });
  const {draft, messages, plan} = compileControlPlan({...g.intent!.draft, name:r.setup.name,
    mode:r.setup.mode, bench_calibration_name:r.setup.curve, assignments}, inventoryNow);
  if (messages.length || !plan || draft.questions.length) throw Error(messages.join(" ") || "Review the experiment draft.");
  requireData(await db.rpc("finish_autopair_experiment", {
    run_id:r.id, expected_revision:r.revision, expected_hash:i.config.config_hash,
    reviewed_draft:draft, compiled_plan:plan,
  }));
  // The RPC also closes this run and increments its revision, fencing any lost-response retry.
}

async function apply(r: Run, i: Inventory) {
  const matches = r.progress.matches;
  if (
    !matches.length || r.progress.missing.length || r.progress.unconfirmed?.length ||
    matches.length !== r.setup.pots.length || new Set(matches.map(m => m.pot)).size !== matches.length ||
    new Set(matches.map(m => m.sensorKey)).size !== matches.length ||
    matches.some(m => !r.setup.pots.some(p => p.pot === m.pot) ||
      normalizedValveKey(m.valveKey) !== normalizedValveKey(route(i.machine.map, m.pot).key))
  ) {
    throw Error(
      "Every selected pot needs a clear match before creating this experiment.",
    );
  }
  // Saved means the same name, sensor and valve. A name alone can belong to another pot's valve.
  const unsaved = matches.filter((m) =>
    !i.pairs.some((p) =>
      m.name === p.name && m.sensorKey === sensorId(p) &&
      normalizedValveKey(m.valveKey) === valveId(p)
    )
  );
  const pending = unsaved.slice(0, 19);
  if (!pending.length) {
    // Every pot was already paired to the sensor that responded. The controller needs no change.
    r.status = "ready";
    r.progress.message = "Saved pairings confirmed. Nothing to install.";
    return;
  }
  const taken = unsaved.find((m) =>
    i.pairs.some((p) => p.name.toLowerCase() === m.name.toLowerCase())
  );
  if (taken) {
    throw Error(
      "Pot " + taken.pot + " matched " + taken.sensorKey + ", but the controller name " + taken.name +
        " is already used for another outlet. Rename that pairing, then save the matches.",
    );
  }
  const free = new Set(probes(i).map((p) => p.key));
  if (
    pending.some((m) =>
      !free.has(m.sensorKey) || i.pairs.some((p) => sensorId(p) === m.sensorKey)
    )
  ) throw Error("A matched sensor is now in use.");
  const cmd = (command_type: string, payload: unknown) => ({
    command_type,
    payload,
    client_request_id: crypto.randomUUID(),
    requires_confirmation: true,
  });
  if (!supportsRunningSetup(i.executor)) {
    throw Error("This controller needs live study setup before saving matches. Results kept in review.");
  }
  const commands = pending.map((m) =>
    cmd("create_pairing", {
      name: m.name, sensor_key: m.sensorKey, valve_key: m.valveKey,
      live_study: true, calibration_name: r.setup.curve,
      disable_watering: true, open_time_seconds: 1, measurement_interval_seconds: 30,
    })
  );
  requireData(
    await db.rpc(r.progress.handoffPhase === "install" ? "install_autopair_batch" : "apply_rhee_discovery_batch", {
      run_id: r.id,
      expected_revision: r.revision,
      expected_hash: i.config.config_hash,
      restore_state: "running",
      batch_id: crypto.randomUUID(),
      commands,
    }),
  );
}
async function step(r: Run, action: string) {
  const g = r.progress;
  // The machine is the one the run was started on, read fresh on every step.
  const m = await machineFor(r.project_id, r.device_id);
  const handoff = r.status === "applying" && g.handoffPhase;
  if (r.status === "applying" && (!handoff || (g.batch && handoff === "install"))) {
    const list = requireData(
      await db.from("project_control_commands").select(
        "status,error,completed_at",
      ).eq(
        "batch_id",
        g.batch,
      ),
    );
    if (
      list.some((c) => ["failed", "expired", "canceled"].includes(c.status))
    ) {
      throw Error(
        "Controller setup stopped: " +
          (list.find((c) => c.error)?.error ||
            "one step failed. Inspect the controller before retrying."),
      );
    }
    if (!list.length || list.some((c) => c.status !== "succeeded")) return;
    const i = await inventory(m);
    const done = g.matches.filter((match) =>
      i.pairs.some((p) =>
        p.name === match.name && sensorId(p) === match.sensorKey &&
        valveId(p) === normalizedValveKey(match.valveKey) &&
        (match.installed ||
          (p as Pair & { Calibration?: { name: string } }).Calibration?.name ===
            r.setup.curve)
      )
    );
    if (done.length === g.matches.length) {
      r.status = "ready";
      g.message =
        "Controller pairings and soil curve confirmed. Create the experiment below.";
    } else if (done.length >= 19 && g.matches.length > 19) {
      r.status = "review";
      g.installNext = true;
      g.message = "Installing the remaining matches.";
    } else if (
      Date.now() -
          Math.max(...list.map((c) => Date.parse(c.completed_at) || 0)) > 180000
    ) {
      throw Error(
        "Waiting for the controller to report the installed pairings.",
      );
    }
    return;
  }
  // Switching calibration off for a machine stops its run at the next step.
  if (!m.enabled) throw Error(m.reason ?? "Calibration is not enabled here.");
  const i = await inventory(m);
  if (g.darkAtStart && r.status === "running") i.darkAdapters = new Set(g.darkAtStart);
  checkController(i);
  if (g.selectedValves && r.setup.pots.some(({pot}) => g.selectedValves![pot] !== route(m.map, pot).key)) {
    throw Error("The selected valve map changed. Review the outlets and start a new run.");
  }
  delete g.outageAt;
  const coeff = checkSelection(
    i,
    r.setup,
    r.status === "review" || handoff ? g.matches : [],
  );
  if (JSON.stringify(coeff) !== JSON.stringify(g.coefficients)) {
    throw Error("The soil curve changed. Start a fresh discovery.");
  }
  if (handoff && action === "tick") return await continueHandoff(r, i);
  if (r.status === "review" && action === "apply") {
    await apply(r, i);
    return;
  }
  if (r.status !== "running") return;
  if (g.phase === "monitor") return await watchProbes(r, i);
  if (g.series && g.phase === "observe") {
    const otherWater = requireData(await db.from("manual_hold_sessions").select("id")
      .eq("project_id", r.project_id).eq("device_id", r.device_id)
      .gte("started_at", new Date(g.pulseAt).toISOString()).limit(1));
    if (otherWater.length) throw Error("Manual watering overlapped this trial. Review the response before advancing.");
  }
  if ((g.timing || (g.sequence && !g.singlePot)) && g.phase === "observe" && await otherWatering(r, i)) {
    throw Error("Other watering overlapped this trial. Review the response before advancing.");
  }
  if (g.phase === "baseline" && g.quietUntil) {
    if (Date.now() < g.quietUntil) {
      g.message = "Baseline for pot " + r.setup.pots[g.potIndex].pot + " at " + clock(g.quietUntil);
      return;
    }
    delete g.quietUntil;
    resetScans(g);
    g.baseline = {};
  }
  if (g.phase === "baseline") await scan(r, i);
  else if (g.phase === "pulse") await pulse(r, i);
  else if (g.phase === "receipt") {
    await receipt(r, m);
    if (g.timing && r.status === "running" && (g.phase as Phase) !== "review") await captureOpening(r,i);
  }
  else if (g.phase === "observe" && g.timing) {
    const w=g.openingWatch;
    if (!w?.due || w.command!==g.command || !g.openedAt) throw Error("Cannot verify the pulse observation window.");
    if (Date.now()-w.due > observeMs(g)) throw Error("The observation window expired. This outlet will not be pulsed again automatically.");
    if(Date.now()<w.due) { await captureOpening(r,i); return; }
    if(w.nextPass && Date.now()<w.nextPass) return;
    if(!w.initialized) { if(g.rule===2)await captureOpening(r,i,true); g.after=g.rule===2?{}:openingSamples(w,g.openedAt); w.initialized=true; if(g.rule!==2)w.samples={}; }
    const pass=g.pass;
    await scan(r,i);
    if(g.rule!==2 && g.phase==="observe" && g.pass!==pass) w.nextPass=Date.now()+RECHECK_MS;
  }
  else if (
    g.phase === "observe" &&
    (!!g.singlePot || Date.now() - (g.acknowledgedAt ?? Date.now()) >= 60000)
  ) {
    if (Date.now() - (g.acknowledgedAt ?? 0) > observeMs(g)) {
      throw Error(
        "The observation window expired. The pulse will not be repeated automatically.",
      );
    }
    await scan(r, i);
  }
}
// One pot's failure never stops the run. The pot is flagged with its reason and the next pot
// starts from a fresh baseline. The controller alone decides whether an output may open, and it
// refuses while any output is not confirmed closed, so a flagged valve cannot add water to the
// next pot. With `rest`, every pot not yet tried is flagged with the same reason and the run ends.
function flagAndMoveOn(r: Run, pot: number, reason: string, rest = false) {
  const g = r.progress;
  // A close that was not confirmed in this run: no other valve is asked to open. The run ends here
  // with the pots that paired, this pot flagged, and the rest not tested.
  const doubt = !!g.unconfirmed?.some((u) => !u.carried);
  // Water left this valve and the pot was not judged. Its sensor may still rise.
  const watered = !doubt && g.phase === "observe";
  if (watered) {
    unanswered(g, pot);
    // Even a failed scan can disprove a previous assignment. An incomplete
    // observation may revoke a proposed match but never establish one.
    if (g.archive?.pot === pot && g.adaptiveVersion === adaptivePolicy.version) {
      const t = g.archive;
      const crossed = Object.keys(t.after).filter(key => {
        const b = t.before[key];
        return b?.length === 2 && t.after[key].some(a =>
          a.v - (b[0].v + b[1].v) / 2 >= adaptivePolicy.minimum - 1e-9);
      });
      withdrawProposals(g, crossed, "Sensor conflict");
    }
  }
  const quietUntil = (g.openingWatch?.closedAt ?? Date.now()) + LATE_MS;
  const flag = (p: number) => {
    if (g.matches.some(m => m.pot === p)) return;
    if (!g.missing.includes(p)) g.missing.push(p);
    const old = g.evidence?.[p];
    (g.evidence ??= {})[p] = { ...old, rises: old?.rises ?? [], complete: false,
      reason: g.unconfirmed?.some(u => u.pot === p) ? "Valve close not confirmed" : reason };
  };
  flag(pot);
  if (doubt) {
    for (const p of r.setup.pots) if (!g.matches.some((m) => m.pot === p.pot) && !g.missing.includes(p.pot)) g.missing.push(p.pot);
    if (g.queue) g.queue = [];
    rest = true;
  } else if (rest) {
    const left = g.queue ? g.queue : r.setup.pots.map((_, index) => index).filter(index => index > g.potIndex);
    for (const index of left) flag(r.setup.pots[index].pot);
    if (g.queue) g.queue = [];
  }
  if (g.deferred) delete g.deferred[pot];
  g.lastPot = pot;
  g.command = "";
  g.pulseAt = 0;
  delete g.openedAt;
  delete g.acknowledgedAt;
  delete g.openingWatch;
  delete g.settling;
  delete g.outageAt;
  g.potIndex = rest ? r.setup.pots.length : g.queue ? (g.queue.shift() ?? r.setup.pots.length) : g.potIndex + 1;
  resetScans(g);
  g.baseline = {};
  g.after = {};
  g.baselineRetries = 0;
  g.holdUntil = 0;
  if (g.potIndex >= r.setup.pots.length) {
    reviewDeferred(g);
    r.status = "review";
    g.phase = "review";
    g.message = g.matches.length + " of " + r.setup.pots.length + " pots matched.";
  } else {
    g.phase = "baseline";
    if (watered) g.quietUntil = quietUntil;
    g.message = "Pot " + pot + " flagged. Collecting a fresh baseline for pot " + r.setup.pots[g.potIndex].pot;
  }
}
// Pots whose valve was last left with an unconfirmed close, by this machine's own run records or by
// the controller's report. A new run does not water them; each is retested only by name.
async function heldValves(m: Machine, i: Inventory, pots: number[]) {
  const held = new Map<number, { at: number; why: string; reported?: boolean }>();
  // Page only the safety fields. A later setup, Continue, or an unrelated
  // job is not evidence of recovery. Compare event times, not edit times.
  type History = Pick<Run, "id" | "updated_at"> &
    Pick<Progress, "valveChecks" | "unconfirmed" | "flagged" | "selectedValves">;
  const latest = new Map<string, { at: number; why?: string }>();
  const remember = (key: string, event: { at: number; why?: string }) => {
    const old = latest.get(key);
    if (!old || event.at > old.at || (event.at === old.at && event.why)) latest.set(key, event);
  };
  const outlets = new Map(pots.map(p => [p, normalizedValveKey(route(m.map, p).key)!]));
  let cursor = "";
  for (;;) {
    const query = table().select("id,updated_at,valveChecks:progress->valveChecks,unconfirmed:progress->unconfirmed,flagged:progress->flagged,selectedValves:progress->selectedValves")
      .eq("project_id", m.projectId).eq("device_id", m.deviceId).order("id").limit(100);
    const page = requireData(await (cursor ? query.gt("id", cursor) : query)) as unknown as History[];
    for (const row of page) {
      for (const [key, event] of Object.entries(row.valveChecks ?? {})) remember(key, event);
      // Older jobs only recorded a pot number, sometimes just a flag after Continue.
      const previous = (pot: number, at: number, why: string) => {
        const key = normalizedValveKey(row.selectedValves?.[pot]) ?? outlets.get(pot);
        if (key && !row.valveChecks?.[key]) remember(key, { at, why });
      };
      for (const u of row.unconfirmed ?? []) if (!u.reported && !u.carried) previous(u.pot, u.at, u.why);
      for (const f of row.flagged ?? []) if (f.reason === "Valve close not confirmed")
        previous(f.pot, Date.parse(row.updated_at), f.reason);
    }
    if (page.length < 100) break;
    cursor = page[page.length - 1].id;
  }
  for (const [pot, key] of outlets) {
    const event = latest.get(key);
    if (event?.why !== undefined) held.set(pot, { at: event.at, why: event.why });
  }
  const faults = i.runtime?.raw_status?.valve_lock?.outlets;
  if (Array.isArray(faults)) {
    for (const pot of pots) {
      const key = normalizedValveKey(route(m.map, pot).key);
      const reported = faults.some((f: { relayAddress?: unknown; address?: unknown }) =>
        normalizedValveKey("0x" + Number(f?.relayAddress).toString(16) + ":" + f?.address) === key);
      if (reported && !held.has(pot)) held.set(pot, { at: Date.now(), why: "The controller reports a fault on this valve", reported: true });
    }
  }
  return held;
}
// The first sentence of a refusal, without its full stop: the reason shown beside a flagged pot.
const flagReason = (e: unknown) => msg(e).split(/(?<=[.!?])\s/)[0].replace(/[.]$/, "").slice(0, 120);
async function advance(r: Run, action: string, ticket?: string) {
  if (r.lease_until && Date.parse(r.lease_until) > Date.now()) return;
  let claim = table().update({
    revision: r.revision + 1,
    lease_until: new Date(Date.now() + 100_000).toISOString(),
    dispatch_token: null,
  }).eq("id", r.id).eq("revision", r.revision);
  if (ticket) claim = claim.eq("dispatch_token", ticket);
  const leased = requireData(await claim.select("*").maybeSingle()) as
    | Run
    | null;
  if (!leased) return;
  r = leased;
  try {
    if (
      action === "tick" && r.status === "running" && !oneByOne(r.progress) &&
      Date.now() - Date.parse(r.updated_at) > 180000
    ) {
      throw Error(
        "Autopair paused after losing its worker heartbeat. Review the pots before retrying.",
      );
    }
    const wasRunning = r.status === "running";
    await step(r, action);
    const g = r.progress;
    // Keep all automatic transitions in a cron-dispatched status, including the gap
    // between the 19th and 20th installations. A restart simply picks up this phase.
    if (action === "tick" && g.handoffVersion && (wasRunning || g.handoffPhase) &&
        (r.status === "review" || r.status === "ready")) {
      const issue = calibrationIssue(r);
      if (issue) g.handoffError = g.message = issue;
      if (automaticHandoff(r)) {
        g.handoffPhase = r.status === "ready" ? "launch" : "install";
        delete g.batch;
        delete g.installNext;
        g.phase = "apply";
        g.message = g.handoffPhase === "launch" ? "Starting the experiment." : "Saving the verified matches.";
        r.status = "applying";
      }
    }
  } catch (e) {
    // Say plainly whether water was involved, so the operator never has to guess.
    const g = r.progress;
    const pot = r.setup.pots[g.potIndex]?.pot;
    // Ride out a short outage. Each phase still has its own time limit, so nothing stale is used.
    const waiting = e instanceof Outage && action === "tick" && (g.phase !== "receipt" || neverStops(g)) &&
      (r.status === "applying" || (oneByOne(g) && g.phase !== "monitor")) &&
      Date.now() - (g.outageAt ??= Date.now()) < OUTAGE_MS;
    if (action === "tick" && !waiting && g.phase === "receipt" && pot != null &&
        !g.unconfirmed?.some((u) => u.pot === pot)) {
      unconfirmed(g, pot, msg(e));
    }
    g.message = msg(e) + (action === "tick" && !waiting && g.phase === "baseline"
      ? " Autopair did not open the valve for pot " + pot + " during this baseline."
      : "");
    if (waiting) {
      g.message += " Continues on its own until " + clock(g.outageAt! + OUTAGE_MS) + ".";
    } else if (action === "tick" && r.status === "running" && neverStops(g) && pot != null) {
      if (g.phase === "receipt" && !g.unconfirmed?.some((u) => u.pot === pot)) unconfirmed(g, pot, msg(e));
      // A machine that stayed out of reach cannot be asked about any remaining pot either.
      flagAndMoveOn(r, pot, flagReason(e), e instanceof Outage && Date.now() - (g.outageAt ?? Date.now()) >= OUTAGE_MS);
    } else if (action === "tick") {
      reviewDeferred(g);
      if (g.handoffVersion) {
        g.handoffError = g.message;
        delete g.handoffPhase;
      }
      delete g.outageAt;
      r.status = "review";
      r.progress.phase = "review";
      r.progress.missing = r.setup.pots.filter((p) =>
        !r.progress.matches.some((m) => m.pot === p.pot)
      ).map((p) => p.pot);
    }
  }
  const next = r.progress.installNext && r.status === "review";
  delete r.progress.installNext;
  const now = new Date().toISOString();
  const saved = await table().update({
    status: r.status,
    progress: r.progress,
    lease_until: null,
    dispatch_after: now,
    updated_at: now,
    revision: r.revision + 1,
  }).eq("id", r.id).eq("revision", r.revision).select("*");
  if (saved.error) throw Error(saved.error.message);
  // The operator already chose to install every match. Queue the next batch from the saved state.
  if (next && action === "tick" && saved.data?.length) await advance(saved.data[0] as Run, "apply");
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "POST required." }, 405);
  try {
    const body = await req.json(), action = body.action;
    if (action === "dispatch") {
      const ticket = req.headers.get("x-rhee-ticket") ?? "";
      const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
      if (!uuid.test(ticket) || !uuid.test(body.id ?? "")) {
        return reply({ error: "Invalid worker ticket." }, 401);
      }
      const r = requireData(
        await table().select("*").eq("id", body.id).eq("dispatch_token", ticket)
          .eq("worker_version", 2).in("status", ["running", "applying"])
          .maybeSingle(),
      ) as Run | null;
      if (!r) return reply({ error: "Expired worker ticket." }, 401);
      await advance(r, "tick", ticket);
      return reply({ accepted: true });
    }
    const token =
      req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const { data: { user } } = await db.auth.getUser(token);
    if (!user) return reply({ error: "Sign in." }, 401);
    // The caller always names the system.
    const project = body.projectId;
    if (!isProjectId(project)) return reply({ error: "Choose a system." }, 400);
    const access = requireData(
      await db.from("portal_access").select("role").eq("project_id", project)
        .eq("access_scope", "project").eq("user_id", user.id).maybeSingle(),
    );
    if (!access) {
      return reply({
        error: "Access to this system is required.",
      }, 403);
    }
    const device = typeof body.deviceId === "string" && body.deviceId
      ? body.deviceId
      : await machineDevice(db, project);
    if (!device) {
      // Nothing is registered for this project: calibration is simply not available here.
      if (action === "machine") return reply({ machine: null });
      if (action === "readiness") return reply({ readiness: { ready: false, reasons: ["Calibration is not set up on this system yet."] } });
      if (action === "status" || action === "tick" || action === "record") return reply({ run: null });
      return reply({
        error: "Calibration is not set up on this system yet.",
      }, 409);
    }
    const m = await machineFor(project, device);
    if (action === "machine") return reply({ machine: shownMachine(m), autoPairPolicy, adaptivePolicy });
    if (action === "readiness") return reply({ readiness: await readinessFor(m) });
    let r = await current(m);
    if (action === "graph") {
      if (!r || r.id !== body.id) return reply({error:"Calibration setup unavailable."},404);
      return reply(await calibrationGraph(r, m));
    }
    if (action === "record") {
      // The open run answers as it always does. A finished one answers as a read-only record.
      if (r && r.id === body.id) {
        return reply({ run: visible(r, m, user.id, access.role === "admin", true) });
      }
      const kept = await saved(m, body.id);
      if (!kept) return reply({ run: null });
      const traced = requireData(
        await db.from("rhee_discovery_traces").select("pot").eq("run_id", kept.id),
      ) as { pot: number }[];
      return reply({
        run: savedRecord(
          visible(kept, m, user.id)!,
          kept.updated_at ?? null,
          traced.map((row) => row.pot),
        ),
      });
    }
    if (action === "trace") {
      // A saved trace of a finished run can be read; nothing else about that run is reachable.
      const open = r && r.id === body.id;
      const traceRun = open ? r : await saved(m, body.id);
      if (!traceRun || !traceRun.setup.pots.some((p) => p.pot === body.pot)) {
        return reply({ error: "This pot is unavailable in the current setup." }, 404);
      }
      const record = requireData(await db.from("rhee_discovery_traces").select("trace")
        .eq("run_id", traceRun.id).eq("pot", body.pot).order("saved_at", {ascending:false}).limit(1));
      const trace: Trace | null = record[0]?.trace ?? null;
      // Older traces kept no eligible list. The run's own last readings still cover its last pulse.
      const cov = trace?.eligible
        ? coverage(trace.eligible, trace.before, trace.baselinePasses===2 ? Object.fromEntries(Object.entries(trace.after).map(([k,rows])=>[k,rows.filter(s=>(s.c??0)>=(trace.recheckAt??Infinity))])) : trace.after, trace.reads, {
          baseline: trace.baselinePasses??3,
          // Older traces carry no single-pot flag; their single test was always 10 seconds.
          post: trace.comparisonPasses ?? ((trace.single ?? trace.seconds === 10) ? 4 : 3),
        }, trace.decisions)
        : trace && trace.command === traceRun.progress.command && traceRun.status !== "running"
        ? shownCoverage(traceRun)
        : null;
      return reply({ trace, coverage: cov });
    }
    if (action === "status" || action === "tick") {
      if (action === "status" && body.followId && r?.id !== body.followId) {
        const done = await saved(m, body.followId);
        if (done?.owner_id === user.id && done.status === "closed" && done.progress.experimentSlug) {
          return reply({run:{id:done.id, projectId:done.project_id, deviceId:done.device_id, owner:true, status:"closed", completedSlug:done.progress.experimentSlug}});
        }
      }
      return reply({ run: visible(r, m, user.id, access.role === "admin", body.detail === true) });
    }
    if (!["admin", "researcher"].includes(access.role)) {
      return reply({ error: "Researcher access is required." }, 403);
    }
    // Stopping and closing always stay available. Everything else needs calibration enabled here.
    if (!m.enabled && action !== "stop" && action !== "close") {
      return reply({
        error: m.reason ?? "Calibration is not enabled on this system.",
      }, 409);
    }
    if (["start", "single", "series", "retry"].includes(action) && !m.reader) {
      return reply({ error: readerHold(m) }, 409);
    }
    if (action === "start") {
      if (body.version !== 2) {
        return reply(
          { error: "Refresh the portal before starting Autopair." },
          409,
        );
      }
      // A finished run that was left open never refuses the next one: it is closed and its record kept.
      // Only a run that is working right now, or one another person finished minutes ago, holds the machine.
      const done = r && (r.status === "review" || r.status === "ready") &&
        (r.owner_id === user.id || Date.now() - Date.parse(r.updated_at) > 30 * 60_000);
      if (r && done) {
        const closed = await db.rpc("stop_rhee_discovery", { run_id: r.id, keep_setup: false });
        if (closed.error) throw Error(closed.error.message);
      } else if (r) {
        return reply({
          run: visible(r, m, user.id, access.role === "admin"),
          error: "AutoPair in use on " + m.label + ".",
        }, 409);
      }
      const setup: Setup = body.setup;
      validateSetup(setup, m.map);
      const i = await inventory(m);
      checkController(i);
      const coefficients = checkSelection(i, setup);
      const hold = pulseHold(m, i.runtime, i.executor);
      if (hold) throw Error(hold);
      const selectedValves = Object.fromEntries(setup.pots.map(({pot}) => [pot, route(m.map, pot).key]));
      if (new Set(Object.values(selectedValves).map(key => normalizedValveKey(key))).size !== setup.pots.length)
        throw Error("Two selected pots share an outlet. Check the valve map.");
      const prospective = runProbes(setup,i);
      if (prospective.length < setup.pots.length) {
        throw Error("There are too few free probes.");
      }
      let intent: Progress["intent"];
      if (body.intent != null) {
        if (!supportsRunningSetup(i.executor)) throw Error("This machine needs the running study update before AutoPair and launch.");
        const {draft, alerts, experimentId, revision} = body.intent;
        if (alerts != null && (typeof alerts.enabled !== "boolean" ||
            (alerts.bounds !== null && (typeof alerts.bounds?.min !== "string" ||
            typeof alerts.bounds?.max !== "string" || JSON.stringify(alerts.bounds).length > 128)))) {
          return reply({error:"Check the email alert range."},400);
        }
        if (!draft || typeof draft.name !== "string" || draft.name.trim() !== setup.name ||
            draft.mode !== setup.mode || !Array.isArray(draft.assignments) ||
            draft.assignments.length > m.map.length || JSON.stringify(draft).length > 120000 ||
            ((experimentId != null || revision != null) && (!isRunId(experimentId) || !isRunId(revision)))) {
          return reply({error:"Check the experiment setup."},400);
        }
        intent = {draft, ...(alerts ? {alerts:{enabled:alerts.enabled,bounds:alerts.bounds}} : {}), phase:"pairing", ...(experimentId ? {experimentId,revision} : {})};
      }
      // A valve left in doubt is not watered by a new run. Its pot starts flagged; the others run.
      const held = await heldValves(m, i, setup.pots.map((p) => p.pot));
      const order = setup.pots.flatMap((p, index) => held.has(p.pot) ? [] : [index]);
      const progress: Progress = {
        ...(intent ? {intent} : {}),
        ...(body.handsOff === true && intent && !intent.experimentId && !setup.retest && !setup.existing?.length &&
          !intent.alerts?.enabled && Array.isArray(intent.draft.assignments) && !intent.draft.assignments.length &&
          !(intent.draft.questions as unknown[] | undefined)?.length ? {
            handoffVersion:1 as const, greedy: {version:1 as const, rows:[]},
          } : {}),
        adaptiveVersion: adaptivePolicy.version,
        ...(intent && !intent.experimentId && !setup.retest ? {verifySettling: true as const} : {}),
        sequence: true, continueOnMiss: true, outputTiming: reportsOutputTiming(i.runtime, i.executor),
        darkAtStart: [...i.darkAdapters], selectedValves, timing: 1, rule:autoPairPolicy.rule, readerProtocol:m.readerProtocol??1,
        evidence: Object.fromEntries([...held.keys()].map((pot) => [pot, { rises: [], complete: false, reason: "Valve close not confirmed" }])),
        unconfirmed: [...held].map(([pot, h]) => ({ pot, ...h, carried: true })),
        phase: order.length ? "baseline" : "review",
        potIndex: order[0] ?? setup.pots.length,
        queue: order.slice(1),
        pass: 0,
        cursor: 0,
        probes: prospective,
        candidates: [],
        baseline: {},
        after: {},
        matches: [],
        missing: [...held.keys()],
        coefficients,
        message: setup.retest
          ? "Reading available probes before the first pulse."
          : "Reading unused probes before the first pulse.",
        command: "",
        pulseAt: 0,
      };
      r = requireData(
        await table().insert({
          id: crypto.randomUUID(),
          project_id: m.projectId,
          device_id: m.deviceId,
          owner_id: user.id,
          status: order.length ? "running" : "review",
          worker_version: 2,
          setup,
          progress: order.length ? progress : { ...progress, message: "0 of " + setup.pots.length + " pots matched." },
        }).select().single(),
      ) as Run;
      return reply({ run: visible(r, m, user.id, access.role === "admin") });
    }
    if (!r || body.id !== r.id) {
      return reply({ error: "This run has ended." }, 409);
    }
    if (
      r.owner_id !== user.id &&
      !((action === "close" || action === "stop") && access.role === "admin")
    ) {
      return reply({
        error: "Only the operator who started this run can change it.",
      }, 403);
    }
    if (action === "claim_creation") {
      // At most one tab may submit the final launch, even when several see the same ready revision.
      const intent = r.progress.intent;
      if (!intent || intent.experimentId || intent.phase !== "pairing" || r.status !== "ready" ||
          r.progress.matches.length !== r.setup.pots.length || r.progress.missing.length ||
          r.progress.unconfirmed?.length) {
        return reply({error:"Check your experiments before creating another one."},409);
      }
      const claimed = requireData(await table().update({
        progress:{...r.progress,intent:{...intent,phase:"creating"}},revision:r.revision+1,
        updated_at:new Date().toISOString(),
      }).eq("project_id",m.projectId).eq("device_id",m.deviceId).eq("owner_id",user.id)
        .eq("id",r.id).eq("revision",r.revision).eq("status","ready").select("*").maybeSingle()) as Run|null;
      if (!claimed) return reply({error:"Another tab is finishing this experiment."},409);
      return reply({run:visible(claimed,m,user.id)});
    }
    if (action === "close" || action === "stop") {
      const watching = r.status === "running" && r.progress.phase === "monitor";
      const stopped = await db.rpc("stop_rhee_discovery", {
        run_id: r.id,
        keep_setup: action === "stop",
      });
      if (stopped.error) throw Error(stopped.error.message);
      if (watching && action === "stop") {
        // The shared stop message talks about pulses. Live readings never had one.
        const after = await current(m);
        if (after && after.id === r.id && after.status === "review") {
          await table().update({
            progress: {
              ...after.progress,
              watch: {...after.progress.watch, paused:true},
              message: "Live readings stopped. No valve was opened. Your setup is saved.",
            },
            revision: after.revision + 1,
          }).eq("id", after.id).eq("revision", after.revision);
        }
      }
    } else if (action === "series" && r.status === "review" && r.worker_version === 2) {
      await startSeries(r, m);
    } else if ((action === "retry" || action === "single") && r.field_continuation &&
      (r.progress.series || action === "retry" || r.field_continuation.field.some(f => f.pot === body.pot))) {
      throw Error("Use the remaining-pot sequence for this field-verified setup.");
    } else if (action === "monitor" && r.status === "review" && r.worker_version === 2) {
      // Follow every sensor that is not in an experiment. Nothing here can queue a valve command.
      const i = await inventory(m);
      checkController(i);
      const free = probes(i);
      const paired = new Set(i.pairs.map(sensorId));
      const unpaired = free.filter((p) => !paired.has(p.key));
      const scheduled = free.filter((p) => paired.has(p.key)).map((p) => p.key);
      if (!free.length) throw Error("Every sensor is in an experiment.");
      const minutes = Math.min(180, Math.max(5, Number(body.minutes) || 60));
      const now = Date.now();
      const watch: Watch = {
        startedAt: now,
        until: now + minutes * 60000,
        by: user.id,
        probes: unpaired,
        scheduled,
        cursor: 0,
        sweeps: 0,
        sweepStarted: now,
        syncedAt: now - 30 * 60000, // start the scheduled sensors with their last half hour
        samples: {},
        reads: {},
      };
      const begun = await table().update({
        status: "running",
        progress: {
          ...r.progress,
          phase: "monitor",
          watch,
          streak: 0,
          holds: 0,
          holdUntil: 0,
          message: "Reading " + free.length +
            " sensors that are not in an experiment. No valve opens.",
        },
        revision: r.revision + 1,
        updated_at: new Date().toISOString(),
        dispatch_after: new Date().toISOString(),
        lease_until: null,
        dispatch_token: null,
      }).eq("id", r.id).eq("revision", r.revision).eq("status", "review")
        .select("id").single();
      if (begun.error) throw Error(begun.error.message);
    } else if (action === "mark" && r.worker_version === 2) {
      // A timestamped operator observation ("poured water on pot 1"). Kept with the setup, which
      // the worker never rewrites, so a note is not lost to a reading in flight.
      const text = String(body.text ?? "").trim().slice(0, 140);
      if (!text) throw Error("Write what you observed.");
      const notes = [
        ...((r.setup as Setup & { observations?: unknown[] }).observations ?? []),
        { t: Date.now(), by: user.id, text },
      ].slice(-50);
      const noted = await table().update({
        setup: { ...r.setup, observations: notes },
      }).eq("id", r.id).select("id").single();
      if (noted.error) throw Error(noted.error.message);
    } else if (action === "coverage" && r.status === "review" && r.worker_version === 2) {
      // The operator rules a silent board out. Recorded with who and when; it is never inferred.
      const now = shownCoverage(r);
      const board = now?.boards.find((b) =>
        b.board === body.board && !b.responding && !b.accepted
      );
      if (!now || !board) {
        throw Error("That board is not waiting for a coverage decision.");
      }
      const decision: CoverageDecision = {
        board: board.board,
        by: user.id,
        at: Date.now(),
        silent: board.eligible,
      };
      const decided = await table().update({
        progress: {
          ...r.progress,
          decisions: [...(r.progress.decisions ?? []), decision],
          coverage: withDecision(now, decision),
          message: "Board " + board.board + " recorded as unused (" +
            board.eligible + " silent addresses). Retry to continue without it.",
        },
        revision: r.revision + 1,
        updated_at: new Date().toISOString(),
      }).eq("id", r.id).eq("revision", r.revision).eq("status", "review")
        .select("id").single();
      if (decided.error) throw Error(decided.error.message);
    } else if (action === "leave_out" && r.status === "review" && r.worker_version === 2 && r.progress.sequence) {
      // A sensor that stopped answering blocks every verdict. Only the operator can continue without it.
      const g = r.progress, short = new Set(shownCoverage(r)?.short ?? []);
      const keys: string[] = Array.isArray(body.keys) ? [...new Set<string>(body.keys)] : [];
      if (!keys.length || keys.some((k) => !short.has(k))) throw Error("Choose sensors that are missing readings.");
      if (keys.some((k) => g.matches.some((m) => m.sensorKey === k))) {
        throw Error("A matched sensor cannot be left out. Check its connection, then continue.");
      }
      const left = [...(g.leftOut ?? []), ...keys.map((key) => ({ key, by: user.id, at: Date.now() }))];
      const { coverage: _seen, ...kept } = g;
      const chosen = await table().update({
        progress: {
          ...kept,
          leftOut: left,
          message: "Continuing without " + keys.join(", ") + ". Choose the next pot to water.",
        },
        revision: r.revision + 1,
        updated_at: new Date().toISOString(),
      }).eq("id", r.id).eq("revision", r.revision).eq("status", "review").select("id").single();
      if (chosen.error) throw Error(chosen.error.message);
    } else if (action === "single" && r.status === "review" && r.worker_version === 2) {
      const i = await inventory(m);
      checkController(i);
      checkSelection(i, r.setup, r.progress.matches);
      // New trials use the fleet candidate set. Old records retain their original selection logic.
      const allowed = m.singleProbePattern;
      const eligible = r.progress.rule===2 ? runProbes(r.setup,i,r.progress).filter(p=>!reservedMatches(r!.progress).some(m=>m.sensorKey===p.key))
        : unpairedProbes(i).filter(probe=>!allowed || allowed.test(probe.key.slice(probe.key.lastIndexOf(":")+1)));
      requireData(await db.rpc("start_rhee_single_pot", {
        run_id: r.id, expected_revision: r.revision, target_pot: body.pot, eligible_probes: eligible,
      }));
    } else if (
      action === "retry" && r.status === "review" && r.worker_version === 2 &&
      r.progress.missing.length
    ) {
      const i = await inventory(m);
      checkController(i);
      checkSelection(i, r.setup, r.progress.matches);
      if (r.progress.rule === 2) {
        const hold = pulseHold(m, i.runtime, i.executor);
        if (hold) throw Error(hold);
      }
      if (r.progress.continueOnMiss && body.retryRevision !== r.revision) {
        return reply({ error: "This run changed. Review the remaining pots before retrying." }, 409);
      }
      const held = (r.progress.unconfirmed ?? []).map((u) => u.pot);
      const repulse: number[] = Array.isArray(body.repulse)
        ? body.repulse.filter((p: unknown) => held.includes(p as number))
        : [];
      // Skipping leaves a pot unresolved and unwatered. It is never matched by elimination.
      const skip: number[] = Array.isArray(body.skip)
        ? body.skip.filter((p: unknown) => r!.progress.missing.includes(p as number))
        : [];
      const fresh = (r.progress.unconfirmed ?? []).filter((u) => !u.carried && !repulse.includes(u.pot));
      if (fresh.length) {
        return reply({ error: "Test pot " + fresh[0].pot + " again first." }, 409);
      }
      const chosen = r.setup.pots.flatMap((p, index) =>
        r!.progress.missing.includes(p.pot) && !skip.includes(p.pot) && !r!.progress.pending?.[p.pot] &&
          (!held.includes(p.pot) || repulse.includes(p.pot))
          ? [index]
          : []
      );
      // The valve in doubt goes first. If it does not close cleanly again, nothing else is pulsed.
      const first = (index: number) => repulse.includes(r!.setup.pots[index].pot) ? 0 : 1;
      const remaining = [...chosen].sort((a, b) => first(a) - first(b) || a - b);
      const [potIndex, ...queue] = remaining;
      if (potIndex === undefined) {
        throw Error(
          held.length
            ? "Only pots with an unconfirmed pulse are left. Choose each one to pulse it again."
            : "No unresolved pots.",
        );
      }
      // Explicit retry starts a fresh baseline. Recheck probes that timed out
      // automatically, while preserving every exclusion made by an operator.
      const retryProgress = {
        ...r.progress,
        leftOut: r.progress.leftOut?.filter((p) => p.by !== "auto"),
      };
      const g = {
        ...retryProgress,
        verifySettling: undefined,
        ...(neverStops(r.progress) ? {adaptiveVersion:adaptivePolicy.version} : {}),
        phase: "baseline",
        potIndex,
        queue,
        probes: runProbes(r.setup, i, retryProgress),
        candidates: [],
        baseline: {},
        after: {},
        reads: {},
        baselineRetries: 0,
        pass: 0,
        cursor: 0,
        command: "",
        pulseAt: 0,
        // Pots left out of this retry stay unresolved instead of silently disappearing.
        missing: r.progress.missing.filter((p) =>
          skip.includes(p) || !!r!.progress.pending?.[p] || (held.includes(p) && !repulse.includes(p))
        ),
        repulse,
        tries: 0,
        streak: 0,
        holds: 0,
        holdUntil: 0,
        issues: [],
        message: "Reading a new baseline for the unresolved pots.",
      };
      delete g.localSweep;
      // A manual retry uses fresh isolated windows. Earlier greedy proposals
      // remain observable and review-only across that change of policy.
      if (g.greedy) {
        for (const m of g.matches) g.evidence![m.pot].isolated = true;
        delete g.greedy;
      }
      // Only the operator-selected source pots get another trial. A new
      // miss reinstates the guard before the next pot is evaluated.
      g.unanswered = g.unanswered?.filter(p => !remaining.some(index => r!.setup.pots[index].pot === p));
      for (const held of Object.values(g.pending ?? {})) delete held.checked;
      delete g.settling;
      delete g.openingWatch;
      delete g.quietUntil;
      // What rose for a pot that is tried again no longer counts against another pot.
      if (g.loose) {
        const again = new Set(remaining.map((index) => r!.setup.pots[index].pot));
        g.loose = Object.fromEntries(Object.entries(g.loose).filter(([, p]) => !again.has(p)));
      }
      delete g.deferred;
      delete g.fill;
      delete g.unsure;
      delete g.coverage;
      delete g.singlePot;
      delete g.outageAt;
      delete g.openedAt;
      delete g.acknowledgedAt;
      delete g.archive;
      const restarted = await table().update({
        status: "running",
        progress: g,
        revision: r.revision + 1,
        updated_at: new Date().toISOString(),
        dispatch_after: new Date().toISOString(),
      }).eq("id", r.id).eq("revision", r.revision).eq("status", "review")
        .select("id").single();
      if (restarted.error) throw Error(restarted.error.message);
    } else if (action === "apply" && r.status === "review") {
      // A finished run never holds the experiment back. It is made from the pots that matched;
      // the others stay on the record as flagged and can be paired in a later run.
      const g = r.progress, got = new Set(g.matches.map((m) => m.pot));
      const issue = calibrationIssue(r);
      if (issue) return reply({error:issue},409);
      // An old browser's automatic apply cannot install a new, review-only decision.
      if (reviewPots(g).length && body.reviewRevision !== r.revision) {
        return reply({error:"Review the proposed probe matches and confirm them before saving."}, 409);
      }
      const left = r.setup.pots.filter((p) => !got.has(p.pot));
      if (body.matched === true && g.continueOnMiss && got.size && left.length) {
        const kept = await table().update({
          setup: { ...r.setup, pots: r.setup.pots.filter((p) => got.has(p.pot)) },
          progress: {
            ...g,
            missing: [],
            pending: undefined,
            unconfirmed: [],
            flagged: left.map((p) => ({ pot: p.pot, reason: g.evidence?.[p.pot]?.reason ?? "Not tested" })),
          },
          revision: r.revision + 1,
          updated_at: new Date().toISOString(),
        }).eq("id", r.id).eq("revision", r.revision).eq("status", "review").select("*").maybeSingle();
        if (kept.error) throw Error(kept.error.message);
        if (!kept.data) return reply({ error: "This run changed. Open it again." }, 409);
        r = kept.data as Run;
      }
      await advance(r, "apply");
    } else {return reply({
        error: "This action is unavailable in the current phase.",
      }, 409);}
    return reply({
      run: visible(await current(m), m, user.id, access.role === "admin", true),
    });
  } catch (e) {
    return reply({ error: msg(e) }, 400);
  }
});
