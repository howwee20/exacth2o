import { countText } from "../countText";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Download, Play } from "lucide-react";
import { configForSelection, hardLimits } from "../commissioning/orchestrator";
import { buildAutocalibrationAerialModel } from "../aerialLayout";
import { loadLatestBenchLayout, loadPotBindings, type PotBinding } from "../benchClient";
import type { BenchLayoutDocument } from "../benchLayout";
import { operatorRoles } from "../commissioning/preflight";
import { needsPreparation, snapshotPots } from "../commissioning/topologyPlan";
import type { CommissioningResult } from "../commissioning/types";
import { createCommissioningStore, type CommissioningSessionRow } from "../commissioningRecords";
import { createSupabasePorts } from "../commissioningSupabasePorts";
import type { PortalExperiment } from "../experimentRegistry";
import type { PortalRole } from "../portalAccess";
import type { QueueSettingsPlan } from "../portalTypes";
import { ManualWaterPanel, type ManualWaterTarget } from "../product/ManualWaterPanel";
import { SettingsEmptyState, StatusChip } from "../SettingsChrome";
import type { SettingsPlan } from "../settingsSpec";
import type { PairingRow } from "../types";
import { CheckStep, PrepareStep } from "./PrepareAndCheck";
import { PhysicalPotMap } from "./PhysicalPotMap";
import { fieldSelectionBlockReason, physicalPairings, potCount, type FieldMapRow } from "./fieldMap";
import { useAutopairReadiness, useSystemMachineState } from "../RheeDiscovery";
import { formatWhen, potName } from "./present";
import { RestoreStep } from "./RestorePots";
import { downloadJson, ReviewStep } from "./ReviewResults";
import { RunProgress } from "./RunProgress";
import { autocalRunStore, useAutocalRun } from "./runStore";
import { QuickRunSetup } from "./QuickRunSetup";
import { SimpleResults } from "./SimpleResults";
import { SelectPots } from "./SelectPots";
import { autopairBlockReason, buildSelectedPots, confirmedReferences, potAvailability, pruneSelection, readingLookbackMs } from "./selection";
import { experimentPotHolds } from "../experimentRegistry";
import {
  emptyRecord,
  parseRecord,
  parseSnapshot,
  replaceBatch,
  sessionStage,
  withEvent,
  type BatchKind,
  type SessionStatus,
  type TrackedBatch,
  type WorkspaceStage,
} from "./sessionRecord";
import { carryForwardOriginals, heldBackFromEarlier } from "./sessionReview";
import { parseValveKey, type SessionPatch, type WorkspaceContext } from "./workspaceContext";
import "./autocalibrate.css";

export type AutocalibrateWorkspaceProps = {
  projectId: string;
  deviceId: string | null;
  operator: string | null;
  portalRole: PortalRole;
  scope: "installation" | "experiment";
  experiment: PortalExperiment;
  experiments: readonly PortalExperiment[];
  /** Every pairing the controller reports: the aerial view always shows the whole installation. */
  pairings: readonly PairingRow[];
  configHash: string | null;
  controllerState: string | null;
  controllerOnline: boolean;
  controlBusy: boolean;
  onQueueSettingsPlan: QueueSettingsPlan;
  fieldMap?: readonly FieldMapRow[];
  headingLevel?: 1 | 2;
  /** Experiment setup: test exactly the experiment's pots. No pot picker, map, steps or history; one confirmation. */
  direct?: boolean;
  /** The session ended (restored or cancelled). `completed` says whether its valve test ran to the end. */
  onClosed?: (outcome: { status: string; completed: boolean }) => void;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const steps: Array<{ stage: WorkspaceStage; label: string }> = [
  { stage: "select", label: "Choose pots" },
  { stage: "prepare", label: "Prepare" },
  { stage: "check", label: "Check and start" },
  { stage: "run", label: "Run" },
  { stage: "review", label: "Review and apply" },
  { stage: "restore", label: "Restore" },
];
const needsEvidence = new Set(["interrupted", "failed", "analyzed", "applying", "applied", "verified", "rolled_back", "restoring", "running", "prepared"]);

/**
 * The autocalibration workspace. Works on
 * a direct link: it loads the bench layout, pot records, readings and any open session
 * itself, and every step continues from the server's record of the session.
 */
export function AutocalibrateWorkspace(props: AutocalibrateWorkspaceProps) {
  if (!operatorRoles.has(props.portalRole)) {
    return (
      <SettingsEmptyState title="Operator access required">
        Autopair opens real valves, so it needs project researcher or administrator access.
      </SettingsEmptyState>
    );
  }
  if (!props.deviceId) {
    return <SettingsEmptyState title="Autopair is unavailable">No controller is linked to this project, so there is nothing to calibrate.</SettingsEmptyState>;
  }
  return <Workspace {...props} deviceId={props.deviceId} />;
}

function Workspace(props: AutocalibrateWorkspaceProps & { deviceId: string }) {
  const Title = props.headingLevel === 1 ? 'h1' : 'h2';
  const { projectId, deviceId, pairings: controllerPairings, configHash, operator } = props;
  // The system's own map, read from its record. Until it has been read nothing can be started.
  const system = useSystemMachineState(projectId, deviceId, !props.fieldMap);
  const fieldMap = props.fieldMap ?? (system.machine?.map ?? null);
  const mapPending = !props.fieldMap && !system.loaded;
  // No valve opens while the machine is locked or a board is dark: the reasons the server refuses with.
  const readiness = useAutopairReadiness(projectId, deviceId);
  const readinessProblem = readiness == null ? "Checking the controller…" : readiness.ready ? null : readiness.reasons.join(" ");
  const pairings = useMemo(() => physicalPairings(controllerPairings, fieldMap), [controllerPairings, fieldMap]);
  const store = useMemo(() => createCommissioningStore({ projectId, deviceId }), [projectId, deviceId]);
  const readingsPorts = useMemo(() => createSupabasePorts({ projectId, deviceId }), [projectId, deviceId]);
  const runs = useAutocalRun();

  const [session, setSession] = useState<CommissioningSessionRow | null>(null);
  const [recent, setRecent] = useState<CommissioningSessionRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [layout, setLayout] = useState<{ layout: BenchLayoutDocument; version: number } | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [bindings, setBindings] = useState<PotBinding[]>([]);
  const [lastReadingAt, setLastReadingAt] = useState<Map<string, number> | null>(null);
  const [readingsCheckedAt, setReadingsCheckedAt] = useState<number | null>(null);
  const [checkingReadings, setCheckingReadings] = useState(false);
  const [result, setResult] = useState<{ key: string; value: CommissioningResult | null } | null>(null);
  const [resultLoading, setResultLoading] = useState(false);
  const [resultError, setResultError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [references, setReferences] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [inspected, setInspected] = useState<string | null>(null);
  const [manual, setManual] = useState<ManualWaterTarget>(null);
  const [restoreView, setRestoreView] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const sessionRef = useRef<CommissioningSessionRow | null>(null);
  sessionRef.current = session;
  const direct = props.direct === true && props.scope === "experiment";
  // The direct confirmation applies only to the session created by that click.
  const confirmedRunId = useRef<string | null>(null);
  const closedRef = useRef<{ onClosed: AutocalibrateWorkspaceProps["onClosed"]; completed: boolean }>({ onClosed: props.onClosed, completed: false });

  const load = useCallback(async () => {
    try {
      const [active, list] = await Promise.all([store.active(), store.recent(10)]);
      sessionRef.current = active;
      setSession(active);
      setRecent(list);
      setLoadError(null);
    } catch (error) {
      setLoadError(messageOf(error));
    } finally {
      setLoaded(true);
    }
  }, [store]);

  const loadBench = useCallback(async () => {
    const [nextBindings, nextLayout] = await Promise.allSettled([loadPotBindings(projectId, deviceId), loadLatestBenchLayout(projectId, deviceId)]);
    setBindings(nextBindings.status === "fulfilled" ? nextBindings.value : []);
    if (nextLayout.status === "fulfilled") {
      setLayout(nextLayout.value.latest ? { layout: nextLayout.value.latest.layout, version: nextLayout.value.latest.version } : null);
      setLayoutError(null);
    } else {
      setLayout(null);
      setLayoutError(messageOf(nextLayout.reason));
    }
  }, [projectId, deviceId]);

  const refresh = useCallback(async () => {
    await Promise.all([load(), loadBench()]);
  }, [load, loadBench]);

  const sensorKeys = useMemo(() => Array.from(new Set(pairings.map((pairing) => pairing.sensor_key).filter(Boolean))).sort(), [pairings]);
  const sensorKeyList = sensorKeys.join("|");
  const checkReadings = useCallback(async () => {
    if (!sensorKeys.length) return;
    setCheckingReadings(true);
    try {
      const rows = await readingsPorts.readReadings(sensorKeys, Date.now() - readingLookbackMs(pairings));
      setLastReadingAt((previous) => {
        const next = new Map(previous ?? []);
        for (const row of rows) if ((next.get(row.sensorKey) ?? 0) < row.atMs) next.set(row.sensorKey, row.atMs);
        return next;
      });
      setReadingsCheckedAt(Date.now());
    } catch (error) {
      setNotice(`Recent readings could not be checked: ${messageOf(error)}`);
    } finally {
      setCheckingReadings(false);
    }
  }, [readingsPorts, sensorKeyList]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void load();
    void loadBench();
  }, [load, loadBench]);
  useEffect(() => {
    void checkReadings();
    const timer = window.setInterval(() => void checkReadings(), 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [checkReadings]);
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const live = runs.live && runs.live.projectId === projectId && runs.live.deviceId === deviceId ? runs.live : null;
  const finishedHere = runs.finished && runs.finished.projectId === projectId && runs.finished.deviceId === deviceId ? runs.finished : null;
  const runningHere = Boolean(live && session && live.runId === session.run_id);
  const derived = sessionStage(session, { runningHere, nowMs });
  let stage: WorkspaceStage = derived.stage;
  if (runningHere) stage = "run";
  else if (restoreView && session?.active && stage !== "run") stage = "restore";

  // A run that starts or ends in this tab changes the session on the server.
  useEffect(() => {
    void load();
  }, [live?.runId, finishedHere?.runId, finishedHere?.saved, load]);
  // Another screen's run: follow it.
  useEffect(() => {
    if (!session?.active || runningHere) return undefined;
    const timer = window.setInterval(() => void load(), derived.remoteRun ? 8000 : 30_000);
    return () => window.clearInterval(timer);
  }, [session?.active, runningHere, derived.remoteRun, load]);

  // The evidence matrix, loaded when a step needs it.
  const resultKey = session && session.active && needsEvidence.has(session.status) && !derived.remoteRun ? `${session.run_id}:${session.status}` : null;
  const loadResult = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    const key = `${current.run_id}:${current.status}`;
    setResultLoading(true);
    setResultError(null);
    try {
      setResult({ key, value: await store.loadResult(current.run_id) });
    } catch (error) {
      setResultError(messageOf(error));
    } finally {
      setResultLoading(false);
    }
  }, [store]);
  useEffect(() => {
    if (resultKey && result?.key !== resultKey) void loadResult();
  }, [resultKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const runResult = finishedHere && session && finishedHere.runId === session.run_id && finishedHere.mode === "real"
    ? finishedHere.result
    : resultKey && result?.key === resultKey ? result.value : null;

  const byName = useMemo(() => new Map(pairings.map((pairing) => [pairing.name, pairing])), [pairings]);
  const potForSensor = useMemo(() => new Map(pairings.map((pairing) => [pairing.sensor_key, Number.isFinite(pairing.pot_number) ? pairing.pot_number : null])), [pairings]);
  const model = useMemo(() => buildAutocalibrationAerialModel(pairings, layout, potCount(fieldMap, pairings)), [pairings, layout, fieldMap]);
  const heldBack = useMemo(() => heldBackFromEarlier(recent, pairings), [recent, pairings]);
  // Readings checked more than ten minutes ago say nothing about the sensors now: a failed
  // or old check shows as "not checked", never as silent sensors.
  const readingsCurrent = readingsCheckedAt != null && nowMs - readingsCheckedAt < 10 * 60_000 ? lastReadingAt : null;
  // AutoPair opens valves and can re-pair a pot, so it never takes a pot a running study holds:
  // the same availability rule as study setup, with no study exempt. The server refuses it again.
  const holds = useMemo(() => experimentPotHolds(props.experiments), [props.experiments]);
  const availability = useMemo(() => {
    const result = potAvailability({ pairings, lastReadingAt: readingsCurrent, nowMs, heldBack });
    for (const pairing of pairings) {
      const reason = autopairBlockReason(pairing, pairings, holds, fieldMap);
      if (reason) result.set(pairing.name, {...result.get(pairing.name)!, available: false, reason});
    }
    return result;
  }, [pairings, readingsCurrent, nowMs, heldBack, fieldMap, holds]);
  const confirmedNames = useMemo(() => confirmedReferences(pairings, bindings), [pairings, bindings]);

  // Experiment settings start with that experiment's pots selected.
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current || !loaded || session || !readingsCurrent) return;
    initialized.current = true;
    if (props.scope === "experiment") {
      setSelected(new Set(props.experiment.pairingNames.filter((name) => availability.get(name)?.available === true)));
    }
  }, [loaded, session, readingsCurrent, availability, props.scope, props.experiment.pairingNames]);

  // A configuration change invalidates the selection: pots that vanished are dropped.
  const lastHash = useRef(configHash);
  useEffect(() => {
    if (lastHash.current && configHash && lastHash.current !== configHash && !sessionRef.current) {
      const { selection, removed } = pruneSelection(selected, pairings, availability);
      setSelected(selection);
      setReferences((current) => new Set([...current].filter((name) => selection.has(name))));
      if (removed.length) setNotice(`The controller's configuration changed: ${removed.length} pot(s) that can no longer take part were removed from the selection. Review it before continuing.`);
    }
    lastHash.current = configHash;
  }, [configHash]); // eslint-disable-line react-hooks/exhaustive-deps

  // Saves are serialized and always apply to the latest record.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const update = useCallback((change: (record: ReturnType<typeof parseRecord>) => SessionPatch) => {
    const run = async () => {
      const current = sessionRef.current;
      if (!current) return null;
      try {
        const patch = change(parseRecord(current));
        const row = await store.update(current.run_id, {
          ...(patch.status ? { status: patch.status } : {}),
          ...(patch.active != null ? { active: patch.active } : {}),
          ...(patch.record ? { record: patch.record as unknown as Record<string, unknown> } : {}),
        });
        sessionRef.current = row.active ? row : null;
        setSession(row.active ? row : null);
        setActionError(null);
        if (!row.active) {
          setRestoreView(false);
          void load();
          closedRef.current.onClosed?.({ status: row.status, completed: closedRef.current.completed });
        }
        return row;
      } catch (error) {
        setActionError(`Could not save the session: ${messageOf(error)}`);
        return null;
      }
    };
    const next = saving.current.then(run, run);
    saving.current = next.catch(() => undefined);
    return next;
  }, [store, load]);

  const queuePlan = useCallback(async (kind: BatchKind, plan: SettingsPlan, extra: Partial<TrackedBatch> = {}, status?: SessionStatus) => {
    if (!configHash) throw new Error("The controller configuration copy is unavailable, so settings cannot be changed right now.");
    const selection = sessionRef.current ? parseRecord(sessionRef.current).selection : [];
    const scopeError = mapPending ? 'The valve map is still loading.' : fieldSelectionBlockReason(selection.map(pot => ({valve_key: pot.valveKey})), fieldMap);
    if (scopeError) throw new Error(scopeError);
    const queued = await props.onQueueSettingsPlan(plan, configHash);
    if (!queued) return null;
    const batch: TrackedBatch = {
      kind, batchId: queued.batchId, commandIds: queued.commandIds, queuedAt: new Date().toISOString(), summary: plan.summary,
      commands: "queued", error: null, readback: "pending", verifiedAt: null, ...extra,
    };
    await update((record) => ({ record: withEvent(replaceBatch(record, batch), operator, `Queued: ${plan.summary}.`), ...(status ? { status } : {}) }));
    return batch;
  }, [configHash, operator, props.onQueueSettingsPlan, update, fieldMap, mapPending]); // eslint-disable-line react-hooks/exhaustive-deps

  const createSession = async (names: ReadonlySet<string> = selected, confirmedStart = false) => {
    setPreparing(true);
    setActionError(null);
    try {
      const pots = buildSelectedPots(pairings, names, names === selected ? references : new Set());
      if (pots.length < 2 || pots.some(pot => availability.get(pot.pairingName)?.available !== true)) throw new Error("Choose at least two ready pots.");
      const scopeError = mapPending ? 'The valve map is still loading.' : fieldSelectionBlockReason(pots.map(pot => ({valve_key: pot.valveKey})), fieldMap);
      if (scopeError) throw new Error(scopeError);
      const potNames = pots.map((pot) => pot.pairingName);
      const { snapshot, carried } = carryForwardOriginals(snapshotPots(pairings, potNames), recent);
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
      const runId = `hw-${stamp}-${crypto.randomUUID().slice(0, 8)}`;
      const needed = pairings.filter((pairing) => names.has(pairing.name) && needsPreparation(pairing)).length;
      const record = withEvent(
        emptyRecord({
          experimentId: props.scope === "installation" ? "installation" : props.experiment.id,
          experimentName: props.scope === "installation" ? "Installation" : props.experiment.name,
          selection: pots,
          carriedForward: carried,
        }),
        operator,
        `Session opened for ${pots.length} pots. Their settings were recorded before anything changed.`,
      );
      const row = await store.create({
        run_id: runId,
        pot_count: pots.length,
        operator_label: operator,
        original_snapshot: snapshot,
        record: record as unknown as Record<string, unknown>,
        config_hash_at_start: configHash,
        status: needed ? "preparing" : "prepared",
      });
      if (confirmedStart) confirmedRunId.current = row.run_id;
      sessionRef.current = row;
      setSession(row);
      setResult(null);
      setNotice(null);
    } catch (error) {
      setActionError(messageOf(error));
      void load();
    } finally {
      setPreparing(false);
    }
  };

  const selectedUnavailable = [...selected].filter((name) => availability.get(name)?.available === false);
  const blockedReason = selectedUnavailable.length
    ? `${selectedUnavailable.length} selected pot(s) cannot take part right now: ${selectedUnavailable.slice(0, 4).map((name) => potName(byName.get(name)?.pot_number, name)).join(", ")}${selectedUnavailable.length > 4 ? "…" : ""}. Deselect them or fix the reason shown on each.`
    : !configHash ? "The controller configuration copy is unavailable, so the pots cannot be prepared right now." : readinessProblem;

  const snapshot = session ? parseSnapshot(session) : [];
  const record = session ? parseRecord(session) : null;
  // Direct mode: the experiment's pots that can be tested now, and the ones that cannot.
  const wanted = props.experiment.pairingNames;
  const directReady = wanted.filter((name) => availability.get(name)?.available === true);
  const directSkipped = wanted.filter((name) => availability.get(name)?.available !== true);
  const directChecking = !loaded || !readingsCurrent;
  const directProblem = directChecking ? null
    : directReady.length < hardLimits.minPots ? `Needs at least ${hardLimits.minPots} ready pots. ${directReady.length} of ${wanted.length} are ready.`
    : !configHash ? "The controller configuration copy is unavailable, so the pots cannot be prepared right now." : readinessProblem;
  const differentDirectSession = direct && record?.selection.some(pot => !wanted.includes(pot.pairingName));
  const ranAllSelectedPots = !direct || (record?.selection.length === wanted.length &&
    record.selection.every(pot => wanted.includes(pot.pairingName)));
  closedRef.current = {
    onClosed: props.onClosed,
    completed: Boolean(ranAllSelectedPots && runResult && ["completed", "completed_with_findings"].includes(runResult.outcome)),
  };

  const fieldBlockReason = record ? fieldSelectionBlockReason(record.selection.map(pot => ({valve_key: pot.valveKey})), fieldMap) : null;
  const ctx: WorkspaceContext | null = session && record ? {
    projectId, deviceId, operator, role: props.portalRole, store, pairings, byName, potForSensor, model, bindings,
    configHash, controllerState: props.controllerState, controllerOnline: props.controllerOnline, controlBusy: props.controlBusy,
    session, record, snapshot, fieldMap, fieldBlockReason, result: runResult, resultLoading, resultError, loadResult, refresh, update, queuePlan,
    inspect: setInspected,
    showRestore: () => setRestoreView(true),
    openOutput: (valveKey) => {
      if (fieldSelectionBlockReason([{valve_key: valveKey}], fieldMap)) return;
      const parsed = parseValveKey(valveKey);
      if (parsed) setManual({ mode: "solenoid", relayAddress: parsed.relayAddress, channel: parsed.channel });
    },
  } : null;

  const shownSteps = advanced ? steps : [steps[0], {stage: "run" as const, label: "Run"}, {stage: "review" as const, label: "Results"}];
  const shownStage = ["prepare", "check"].includes(stage) ? "run" : stage === "restore" ? "review" : stage;
  const stepIndex = Math.max(0, shownSteps.findIndex(item => item.stage === (advanced ? stage : shownStage)));
  const lastClosed = recent.find((row) => !row.active && row.ended_at && nowMs - Date.parse(row.ended_at) < 6 * 3600_000) ?? null;
  const unsaved = finishedHere && !finishedHere.saved ? finishedHere : null;

  return (
    <div className="commission ac-workspace">
      <header className="ac-head">
        <div>
          <Title className="ac-title">Autopair</Title>
          {!direct ? <p className="settings-muted">
            Select pots, then run. Each clear valve-to-sensor match is recorded as it is measured.
          </p> : null}
        </div>
        {session ? <StatusChip tone="info">Session {session.run_id.slice(-8)} · {countText(session.pot_count, "pot")}</StatusChip> : null}
      </header>
      <ol className="ac-stepper" aria-label="Autopair steps" style={direct && !advanced ? { display: "none" } : undefined}>
        {shownSteps.map((item, index) => {
          const state = !session && stage !== "closed" ? (index === 0 ? "current" : "upcoming") : index < stepIndex ? "done" : index === stepIndex ? "current" : "upcoming";
          return (
            <li key={item.stage} data-state={state} aria-current={state === "current" ? "step" : undefined}>
              <span className="ac-step-dot" aria-hidden="true">{state === "done" ? <Check size={12} /> : index + 1}</span>
              <span>{item.label}</span>
            </li>
          );
        })}
      </ol>

      {!props.controllerOnline ? <p className="ac-notice">The controller is offline or has not reported recently. Selection and review work; changes and runs wait until it reports again.</p> : null}
      {loadError ? <p className="settings-error-line" role="alert">Could not read Autopair sessions: {loadError} <button type="button" className="ac-link" onClick={() => void load()}>Try again</button></p> : null}
      {layoutError && !fieldMap ? <p className="settings-muted">Bench layout unavailable: {layoutError}</p> : null}
      {actionError ? <p className="settings-error-line" role="alert">{actionError}</p> : null}
      {unsaved ? (
        <div className="ac-interruption" role="alert">
          <strong>The last run's result is not saved on the server yet</strong>
          <p>{unsaved.saveError}</p>
          <div className="ac-actions">
            {!unsaved.lostLease ? <button type="button" className="settings-secondary-button" onClick={() => void autocalRunStore.retrySave()}>Save again</button> : null}
            <button type="button" className="settings-secondary-button" onClick={() => downloadJson(`exacth2o-autocalibration-${unsaved.runId}-unsaved.json`, { record: unsaved.record, result: unsaved.result })}>
              <Download size={14} aria-hidden="true" /> Download it
            </button>
          </div>
        </div>
      ) : null}

      {ctx && stage !== 'run' && stage !== 'review' && (!direct || advanced) ? <PhysicalPotMap map={fieldMap} pairings={pairings} availability={availability} selected={new Set(record?.selection.map(pot => pot.pairingName))} focusName={inspected} /> : null}
      {fieldBlockReason ? <p className="settings-error-line" role="alert">{fieldBlockReason} This saved run cannot continue.</p> : null}
      {!loaded ? <p className="settings-muted">Loading…</p> : !pairings.length && !fieldMap ? (
        <SettingsEmptyState title="No pairings reported">The controller has not reported any pairings, so there is nothing to calibrate yet.</SettingsEmptyState>
      ) : differentDirectSession ? (
        <SettingsEmptyState title="Another Autopair session is open">Open Autopair from controller settings to review that session.</SettingsEmptyState>
      ) : !ctx && direct ? (
        <section className="settings-card ac-step" aria-labelledby="ac-direct-title">
          <h3 id="ac-direct-title">Autopair {directReady.length} {directReady.length === 1 ? "pot" : "pots"}?</h3>
          {directChecking ? <p role="status">Checking the selected pots…</p> : <>
            <p>Opens {countText(directReady.length, "real valve")}, one at a time, for {configForSelection(Math.max(1, directReady.length)).pulseSeconds} seconds each. Automatic watering pauses during the test.</p>
            <p className="settings-muted">Keep this tab open and stay at the bench.</p>
          </>}
          {!directChecking && directSkipped.length ? <p className="ac-notice">Skipped, not ready: {directSkipped.map((name) => {
            const reason = availability.get(name)?.reason;
            return `${potName(byName.get(name)?.pot_number, name)}${reason ? ` (${reason})` : ""}`;
          }).join("; ")}</p> : null}
          {directProblem ? <p className="settings-error-line" role="alert">{directProblem}</p> : null}
          {notice ? <p className="ac-notice" role="status">{notice}</p> : null}
          <div className="ac-actions">
            <button type="button" className="settings-danger-button" disabled={directChecking || Boolean(directProblem) || preparing || autocalRunStore.running} onClick={() => void createSession(new Set(directReady), true)}>
              <Play size={14} aria-hidden="true" />{preparing ? "Starting…" : "Yes, run"}
            </button>
            <button type="button" className="ac-link" onClick={() => void checkReadings()} disabled={checkingReadings}>{checkingReadings ? "Checking sensors…" : "Refresh sensors"}</button>
          </div>
        </section>
      ) : !ctx ? (
        <>
          {lastClosed ? <ClosedSummary row={lastClosed} byName={byName} /> : null}
          <SelectPots
            pairings={pairings}
            model={model}
            fieldMap={fieldMap}
            availability={availability}
            selected={selected}
            onSelected={setSelected}
            references={references}
            onReferences={setReferences}
            experiments={props.experiments}
            confirmedReferenceNames={confirmedNames}
            readingsCheckedAt={readingsCheckedAt}
            checkingReadings={checkingReadings}
            onCheckReadings={() => void checkReadings()}
            onInspect={setInspected}
            onPrepare={() => void createSession()}
            advanced={advanced}
            onAdvanced={() => setAdvanced(value => !value)}
            preparing={preparing}
            canPrepare={!blockedReason && !autocalRunStore.running}
            blockedReason={blockedReason}
            error={null}
            notice={notice}
          />
          {recent.length ? <SessionHistory rows={recent} store={store} /> : null}
        </>
      ) : !advanced && (stage === "prepare" || stage === "check") ? <QuickRunSetup key={ctx.session.run_id} ctx={ctx} onAdvanced={direct ? undefined : () => setAdvanced(true)}
          confirmedStart={direct ? () => {
            if (confirmedRunId.current !== ctx.session.run_id) return false;
            confirmedRunId.current = null;
            return true;
          } : undefined} />
        : stage === "prepare" ? <PrepareStep ctx={ctx} />
        : stage === "check" ? <CheckStep ctx={ctx} staleRun={derived.staleRun} />
          : stage === "run" ? <RunProgress ctx={ctx} live={runningHere ? live : null} />
            : stage === "review" ? advanced ? <ReviewStep ctx={ctx} /> : <SimpleResults ctx={ctx} onReview={() => setAdvanced(true)} />
              : stage === "restore" ? <RestoreStep ctx={ctx} compact={!advanced} onBack={restoreView && session?.status !== "restoring" ? () => setRestoreView(false) : null} />
                : null}

      <ManualWaterPanel open={manual != null} onClose={() => setManual(null)} projectId={projectId} deviceId={deviceId} controllerName="Controller" initial={manual}
        blocked={props.controllerOnline ? null : "Controller offline"} />
    </div>
  );
}

function ClosedSummary({ row, byName }: { row: CommissioningSessionRow; byName: ReadonlyMap<string, PairingRow> }) {
  const record = parseRecord(row);
  return (
    <section className="settings-card ac-step is-closed">
      <div className="settings-card-head">
        <h3>Last session · {formatWhen(row.ended_at)}</h3>
        <StatusChip tone={row.status === "restored" ? (record.heldBack.length ? "warning" : "ok") : "info"}>{row.status === "restored" ? "Restored" : row.status.replace(/_/g, " ")}</StatusChip>
      </div>
      <p className="settings-muted">
        {row.pot_count} pots. {record.heldBack.length
          ? `${record.heldBack.length} stayed sensing-only: ${record.heldBack.slice(0, 8).map((item) => potName(byName.get(item.pairingName)?.pot_number, item.pairingName)).join(", ")}${record.heldBack.length > 8 ? "…" : ""}. Their original settings are carried into the next session.`
          : "Every pot is back on its recorded settings."}
      </p>
    </section>
  );
}

function SessionHistory({ rows, store }: { rows: CommissioningSessionRow[]; store: ReturnType<typeof createCommissioningStore> }) {
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <details className="settings-card ac-history">
      <summary>Earlier sessions ({rows.length})</summary>
      <ul className="commission-records">
        {rows.map((row) => (
          <li key={row.id}>
            <div>
              <strong>{formatWhen(row.started_at)}</strong>
              <span className="commission-subtle">{row.run_id} · {row.pot_count} pots · {row.operator_label ?? "operator"}</span>
            </div>
            <StatusChip tone={row.active ? "info" : row.status === "restored" ? "ok" : "unknown"}>{row.active ? `Open: ${row.status}` : row.status.replace(/_/g, " ")}</StatusChip>
            <button type="button" className="settings-secondary-button" disabled={busy === row.run_id} onClick={async () => {
              setBusy(row.run_id);
              try {
                const result = await store.loadResult(row.run_id);
                downloadJson(`exacth2o-autocalibration-${row.run_id}.json`, { session: { ...row, run_token: undefined }, record: parseRecord(row), originalSettings: parseSnapshot(row), result });
              } finally {
                setBusy(null);
              }
            }}>
              <Download size={14} aria-hidden="true" /> Record
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
