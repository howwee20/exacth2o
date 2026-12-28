import { navigatePortal, usePortalQueryValue } from "./portalRoute";
import { DiscoveryPanel, DiscoveryRecord, discoveryRequest, savedDiscovery, useAutopairReadiness, useSystemMachine, type DiscoveryRun, type DiscoveryChoice, type DiscoveryScope } from "./RheeDiscovery";
import {completeMatches,readCreation,rememberCreation} from "./autoPairCreation";
import {AutoPairSetupTraces} from "./AutoPairSetupTraces";
import { DEFAULT_VWC_WATERING_PULSE_SECONDS } from "../../supabase/functions/_shared/watering-rule.mjs";
import {noConfirmedOutlets} from "../../supabase/functions/_shared/machines.mjs";
import {normalizedValveKey} from "../../supabase/functions/_shared/installation-field-map.mjs";
import { RecordedPairings } from "./autocalibrate/RecordedPairings";
import { SavedPairingReviews } from "./autocalibrate/SavedPairingReviews";
import { controllerLibrary } from "./benchCalibration/model";
import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ErrorInfo,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Check,
  Loader2,
  Play,
  X,
} from "lucide-react";
import {
  ExperimentRequestError,
  launchExperiment,
  preflightExperiment,
} from "./experimentClient";
import {
  experimentDraftFromPortalExperiment,
  manualExperimentDraft,
  type ExperimentBuilderMode,
  type ExperimentControlPlan,
  type ExperimentDraft,
  type ExperimentDraftAssignment,
} from "./experimentSpec";
import {
  activeExperimentPotOccupancy,
  experimentPotHolds,
  pairingsForExperiment,
  type PortalExperiment,
} from "./experimentRegistry";
import {
  normalizeExperimentDraft,
  validateExperimentDraft,
} from "./experimentValidation";
import type { PairingRow } from "./types";
import type { DeviceConfigState } from "./portalTypes";
import { ExperimentSoilCalibration } from "./settings/ExperimentSoilCalibration";
import { assignmentForMode, commonAssignmentValue } from "./experimentSetup";
import { autocalRunStore, useAutocalRun } from "./autocalibrate/runStore";
import { potRanges } from "./product/directExperimentModel";
import { potCount, type FieldMapRow } from "./autocalibrate/fieldMap";
import { keepTypeSwitchDraft, takeTypeSwitchDraft } from "./experimentTypeSwitch";
import { MoistureAlerts, type AlertEditor } from "./alerts/MoistureAlerts";
import { ExperimentPotPicker, useExperimentFieldPots } from "./ExperimentPotPicker";
import { listedPots } from "../../supabase/functions/_shared/pot-availability.mjs";
import { walkerProjectId } from "./walkerObservation";
import { loadWalkerPotReservations } from "./walkerExperimentClient";
import { walkerReservationStudies, type WalkerPotReservation } from "./walkerExperiments";
import {
  assignmentInGroup,
  groupTones,
  groupsFromAssignments,
  nextGroup,
  type ExperimentGroup,
} from "./experimentGroups";

// The whole experiment is set up on one screen. Autocalibration is a separate tool the screen can open and return
// from, and the last panel only shows while the new experiment opens or if its controller changes did not apply.
type BuilderStep = "setup" | "calibrate" | "complete";
const noPortalExperiments: readonly PortalExperiment[] = [];
const noPendingPots: ReadonlySet<number> = new Set();

// A new experiment is one of two kinds. Observation stays available only for an experiment that already is one.
const modeOptions: ReadonlyArray<readonly [ExperimentBuilderMode, string, string]> = [
  ["controlled", "Control", "Measure and water to a target"],
  ["calibration", "Calibration", "Measure a calibration trial"],
];
const observationOption = ["observation", "Observation", "Measure with watering off"] as const;

type ExperimentBuilderProps = {
  projectId: string;
  deviceId?: string | null;
  pairings: PairingRow[];
  inventoryUpdatedAt: string | null;
  config: DeviceConfigState | null;
  experiment?: PortalExperiment | null;
  template?: PortalExperiment | null;
  experiments?: readonly PortalExperiment[];
  /** The saved studies could not be read, so which pots are in use is not known. */
  experimentsUnavailable?: boolean;
  /** Reads the saved studies again. The pot picker waits for it: a tab left open never offers a pot from an old list. */
  refreshExperiments?: () => Promise<unknown>;
  presentation?: "modal" | "inline";
  systemName?: string;
  /** The signed-in address that pot alerts go to. Without one the form has no alerts. */
  alertEmail?: string | null;
  /** The public demo: the form works on sample pots and nothing is saved. */
  sample?: boolean;
  recording?: { save: (draft: ExperimentDraft) => Promise<string>; reservations?: WalkerPotReservation[];
    autoPairHref?: string; readinessReason?: string | null;
    /** Where this system's watered experiments are set up. Control opens it; without it Control stays off. */
    controlHref?: string; initialMode?: "calibration" | "observation" };
  /** On the watered form of such a system: where Calibration and Observation are set up. */
  recordingTypeHref?: (mode: "calibration" | "observation") => string;
  renderBenchCalibration?: (draft: ExperimentDraft, choose: (name: string) => void) => ReactNode;
  refreshInventory?: () => Promise<void>;
  onClose: () => void;
  onCreated: (slug: string) => void;
};

class ExperimentBuilderErrorBoundary extends Component<{
  children: ReactNode;
  onClose: () => void;
}, {
  failed: boolean;
}> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Experiment editor failed to render", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="experiment-builder-backdrop" role="presentation">
        <section
          className="experiment-builder experiment-builder-recovery"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="experiment-builder-recovery-title"
        >
          <AlertTriangle size={24} aria-hidden="true" />
          <h2 id="experiment-builder-recovery-title">This experiment could not be opened</h2>
          <p>Experiment unchanged · close and reload to retry</p>
          <button type="button" className="is-primary" onClick={this.props.onClose}>
            Close editor
          </button>
        </section>
      </div>
    );
  }
}

export function ExperimentBuilder(props: ExperimentBuilderProps) {
  return (
    <ExperimentBuilderErrorBoundary onClose={props.onClose}>
      <ExperimentBuilderContent {...props} />
    </ExperimentBuilderErrorBoundary>
  );
}

function optionalValue(value: string) {
  return value.trim() || null;
}

function ExperimentBuilderContent({
  projectId,
  deviceId,
  pairings,
  inventoryUpdatedAt,
  config,
  experiment = null,
  template = null,
  experiments = noPortalExperiments,
  experimentsUnavailable = false,
  refreshExperiments,
  presentation = "modal",
  systemName,
  recording,
  recordingTypeHref,
  alertEmail,
  sample,
  renderBenchCalibration,
  onClose,
  onCreated,
  refreshInventory,
}: ExperimentBuilderProps) {
  const alerts = useRef<AlertEditor>(null);
  const retryAlertSave = useRef<(() => Promise<void>) | null>(null);
  const editing = Boolean(experiment);
  const recordingOnly = Boolean(recording);
  const autoPairSession = useAutocalRun();
  const calibrationRunning = !recordingOnly && Boolean(autoPairSession.live);
  const [step, setStep] = useState<BuilderStep>("setup");
  const templateAssignments = useMemo(() => template ? experimentDraftFromPortalExperiment(template, pairings).assignments : [], [template, pairings]);
  const [carried] = useState(() => experiment || template ? null : takeTypeSwitchDraft(projectId));
  const [draft, setDraft] = useState<ExperimentDraft>(() =>
    experiment
      ? experimentDraftFromPortalExperiment(experiment, pairings)
      : template
      ? { ...experimentDraftFromPortalExperiment(template, pairings), name: `${template.name} copy`, start_date: null, assignments: [], questions: [] }
      : { ...manualExperimentDraft(pairings), ...(recordingOnly ? { mode: recording?.initialMode ?? "observation" as const } : {}),
          ...(carried ? { name: carried.name, description: carried.description, start_date: carried.start_date } : {}) }
  );
  const [benchOpened, setBenchOpened] = useState(draft.mode === "calibration");
  const [offerObservation] = useState(draft.mode === "observation");
  // Pots are assigned to treatment groups. An experiment being edited brings its own groups and a copied one brings
  // the groups of the original; a new one starts with Control and Drought.
  const [initialGrouping] = useState(() => carried?.groups.length ? { groups: carried.groups, groupByPot: {} }
    : groupsFromAssignments(experiment ? draft.assignments : templateAssignments, recordingOnly));
  const [groups, setGroups] = useState<ExperimentGroup[]>(initialGrouping.groups);
  const [groupByPot, setGroupByPot] = useState<Record<string, string>>(experiment ? initialGrouping.groupByPot : {});
  const [activeGroupId, setActiveGroupId] = useState(initialGrouping.groups[0].id);
  const [draftInventoryUpdatedAt, setDraftInventoryUpdatedAt] = useState<string | null>(
    inventoryUpdatedAt,
  );
  // The controller changes the server worked out for this setup. While they are set, the screen is asking for the
  // final confirmation and the form above is locked.
  const [controlPlan, setControlPlan] = useState<ExperimentControlPlan | null>(null);
  const [reviewedConfigHash, setReviewedConfigHash] = useState<string | null>(null);
  const [launchStatus, setLaunchStatus] = useState<"active" | "activating" | "activation_failed" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdSlug, setCreatedSlug] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const [showOccupied, setShowOccupied] = useState(false);
  const [pendingGroups,setPendingGroups]=useState<Record<number,string>>({});
  const unpairedPots=useMemo(()=>new Set(Object.keys(pendingGroups).map(Number)),[pendingGroups]);
  const [discovery,setDiscovery]=useState<DiscoveryRun|null>(null);
  const [discoveryBusy,setDiscoveryBusy]=useState(false);
  const [retest,setRetest]=useState(false);
  const [discoveryChoice,setDiscoveryChoice]=useState("");
  // Only a new experiment started in this form may automatically save and open.
  const ownStart = useRef<string|null>(null);
  const advancing = useRef(new Set<string>());
  const starting = useRef(false);
  const recovered = useRef<string|null>(null);
  const routeRun = usePortalQueryValue("discovery");
  const [editMap, setEditMap] = useState(false);
  const [editRun, setEditRun] = useState<string|null>(null);
  const requestedRun = editing ? editRun : routeRun;
  const [potRange,setPotRange]=useState("");
  const [usingRun,setUsingRun]=useState<string|null>(null);
  const installedCurves=useMemo(()=>[...controllerLibrary(config?.calibrations??[]).keys()],[config?.calibrations]);
  // Each system has its own record: whether calibration is on, its valve map and its usual curve.
  const machine = useSystemMachine(projectId, deviceId, Boolean(deviceId) && !recordingOnly);
  // Read while the pot map is shown, never for a saved record. AutoPair's Start waits until the server would accept a pulse.
  // Creating an experiment waits on one thing only: a controller that is not connected.
  const autopairReadiness = useAutopairReadiness(projectId, deviceId, Boolean(deviceId) && !recordingOnly && (!editing || editMap) && (!requestedRun || unpairedPots.size > 0 || draft.assignments.length > 0));
  const autopairReady = autopairReadiness?.ready === true;
  const controllerOffline = autopairReadiness?.connected === false;
  // The same list between polls is the same value, so the pot map is not rebuilt every 30 s.
  const darkKey = autopairReadiness?.darkAdapters?.join(",") ?? "";
  const darkAdapters = useMemo(() => darkKey ? darkKey.split(",") : [], [darkKey]);
  const scope = useMemo<DiscoveryScope>(()=>({projectId,deviceId}),[projectId,deviceId]);
  const usualCurve=(machine?.defaultCurve??"").toLowerCase();
  const selectedCurve = draft.bench_calibration_name
    ? installedCurves.find(name => name === draft.bench_calibration_name) ?? ""
    : discoveryChoice || installedCurves.find(name => name.toLowerCase() === usualCurve) || installedCurves[0] || "";
  const [attemptedReview, setAttemptedReview] = useState(false);
  // Which pots are in use is read again when this screen opens, and again after the server refuses a pot.
  const checkWalkerControllerHolds = projectId === walkerProjectId && !recordingOnly;
  const [controllerReservations, setControllerReservations] = useState<WalkerPotReservation[] | null>(null);
  const [occupancyChecked, setOccupancyChecked] = useState(!refreshExperiments && !checkWalkerControllerHolds);
  const readExperiments = useRef(refreshExperiments);
  readExperiments.current = refreshExperiments;
  const recheckOccupancy = useCallback(async () => {
    try {
      await Promise.all([readExperiments.current?.(), checkWalkerControllerHolds
        ? loadWalkerPotReservations().then(setControllerReservations, () => setControllerReservations(null))
        : undefined]);
    } finally { setOccupancyChecked(true); }
  }, [checkWalkerControllerHolds]);
  useEffect(() => { void recheckOccupancy(); }, [recheckOccupancy]);
  const occupancyKnown = occupancyChecked && !experimentsUnavailable && (!checkWalkerControllerHolds || controllerReservations !== null);

  useEffect(() => {
    if (presentation !== "modal") return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLInputElement>("input, textarea")?.focus();
    return () => { previous?.focus(); };
  }, [presentation]);

  useEffect(() => {
    if (!controlPlan) return;
    confirmRef.current?.scrollIntoView({ block: "nearest" });
    confirmRef.current?.focus();
  }, [controlPlan]);

  const sortedPairings = useMemo(
    () => pairings.slice().sort((left, right) =>
      left.pot_number - right.pot_number || left.name.localeCompare(right.name)
    ),
    [pairings],
  );
  const pairingByName = useMemo(
    () => new Map(pairings.map((pairing) => [pairing.name, pairing])),
    [pairings],
  );
  const validationIssues = useMemo(
    () => validateExperimentDraft(draft, pairings, recordingOnly),
    [draft, pairings, recordingOnly],
  );
  const selectedNames = useMemo(
    () => new Set(draft.assignments.map((assignment) => assignment.pairing_name)),
    [draft.assignments],
  );
  // One availability rule for both pickers: the pot map of a new study and the pot list of an edited one.
  const editedExperimentId = experiment?.databaseId ?? experiment?.id;
  const fieldMap = (editing && !editMap) || recordingOnly ? null : (machine?.calibration ? machine.map : null);
  const walkerHolds = useMemo(
    () => walkerReservationStudies(recording?.reservations ?? controllerReservations ?? [], fieldMap ? [] : pairings),
    [recording?.reservations, controllerReservations, fieldMap, pairings],
  );
  const holds = useMemo(() => experimentPotHolds(experiments, editedExperimentId, walkerHolds), [editedExperimentId, experiments, walkerHolds]);
  const occupiedByName = useMemo(
    () => activeExperimentPotOccupancy(experiments, editedExperimentId, pairings, holds),
    [editedExperimentId, experiments, pairings, holds],
  );
  const fieldPots = useExperimentFieldPots(fieldMap, pairings, holds, darkAdapters);
  useEffect(()=>{
    if(!fieldMap)return;
    let mounted=true;
    void discoveryRequest("status",{detail:Boolean(requestedRun)},scope).then(run=>{if(mounted)setDiscovery(run)}).catch(e=>{if(mounted)setError(e.message)});
    return ()=>{mounted=false};
  },[fieldMap,requestedRun,scope]);
  const openRun=(id:string|null)=>editing ? setEditRun(id) : navigatePortal({view:"new-experiment"},{replace:true,extra:{discovery:id}});
  // A link to a finished Autopair run opens its record, read only. The open run keeps its own screen.
  const [savedRun,setSavedRun]=useState<DiscoveryRun|null>(null);
  useEffect(()=>{
    if(!requestedRun||!deviceId||recordingOnly||editing){setSavedRun(null);return;}
    let mounted=true;
    // Only a run that is not the open one is asked for as a record.
    void discoveryRequest("status",{},scope).then(open=>open?.id===requestedRun?null:savedDiscovery(requestedRun,scope))
      .then(run=>{if(mounted)setSavedRun(run)}).catch(()=>{if(mounted)setSavedRun(null)});
    return ()=>{mounted=false};
  },[requestedRun,deviceId,recordingOnly,editing,scope]);
  // A parent refresh can replace the navigation callback more often than the poll interval.
  const openCreated = useRef(onCreated);
  useEffect(() => { openCreated.current = onCreated; }, [onCreated]);
  const savedRecord=savedRun&&savedRun.id===requestedRun&&discovery?.id!==requestedRun?savedRun:null;
  useEffect(()=>{
    if(!discovery || usingRun || discoveryBusy || (requestedRun!==discovery.id && !["running","applying"].includes(discovery.status)))return;
    let mounted=true;
    const timer=window.setTimeout(()=>{
      void discoveryRequest("status",{detail:Boolean(requestedRun),followId:requestedRun===discovery.id?discovery.id:undefined},scope).then(run=>{
        if (!mounted) return;
        if (run?.completedSlug && run.owner && run.id === requestedRun) {
          if (deviceId) rememberCreation(projectId,deviceId,run.id,null);
          openCreated.current(run.completedSlug);
          return;
        }
        setDiscovery(run);
        if(run?.intent?.phase!=="creating")setError(null);
      })
        .catch(e=>{if(mounted){setError(e.message);setDiscovery({...discovery})}});
    },4000);
    return ()=>{mounted=false;window.clearTimeout(timer)};
  },[discovery,usingRun,discoveryBusy,requestedRun,scope,projectId,deviceId]);
  const testPaired = !editing && (retest || unpairedPots.size === 0);
  const nativeSetup=machine?.calibration || machine?.reason===noConfirmedOutlets;
  const selectedProbes=draft.assignments.flatMap(a=>{
    const p=pairingByName.get(a.pairing_name), pot=fieldPots?.potNumbers.get(a.pairing_name) ?? (!fieldPots?p?.pot_number:undefined);
    return p&&pot?[{pot,key:p.sensor_key}]:[];
  });
  // An edit may keep protected or occupied pots. Never include them in a new pulse.
  const selectedNumbers=editing ? [...unpairedPots] : [...unpairedPots,...selectedProbes.map(p=>p.pot)];
  const startAllowed=Boolean(autopairReady && selectedCurve && machine?.calibration && machine.singleProbe && fieldPots && occupancyKnown && !calibrationRunning && !discovery &&
    selectedNumbers.length && selectedNumbers.length===unpairedPots.size+(editing ? 0 : draft.assignments.length) &&
    selectedNumbers.every(n=>fieldPots.available.has(n)));
  const holdReason=autopairReadiness?.reasons.join(" ");
  const needPairing = unpairedPots.size > 0;
  const wantsWater = draft.mode === "controlled" && draft.assignments.some(a=>a.watering_enabled && a.target_vwc_percent != null);
  const directStart = wantsWater && !controllerOffline && !discovery && !calibrationRunning;
  const pairBlock = discovery ? `AutoPair is open for ${discovery.setup.name}.` :
    machine?.reason || (calibrationRunning ? "Finish the open AutoPair run first." :
    !selectedCurve ? "Choose an installed soil curve." :
    !machine?.singleProbe ? "Probe reader unavailable." :
    !occupancyKnown ? "Checking pots in use…" :
    holdReason || (!autopairReadiness ? "Checking controller…" :
    !startAllowed ? "Check the selected pots." : ""));
  const pairLabel = editing ? "AutoPair new pots" : "AutoPair, then create";
  const pairButton = editing ? pairLabel : "AutoPair";
  const matchesEdit = Boolean(editing && discovery?.owner && discovery.intent?.experimentId === experiment?.databaseId && discovery.intent?.revision === experiment?.currentRevisionId);
  const fieldSelectionBlocked = (fieldPots !== null && (unpairedPots.size > 0 || draft.assignments.some(
    assignment => !(editing && experiment?.pairingNames?.includes(assignment.pairing_name)) && !fieldPots.assignable.has(assignment.pairing_name),
  ))) || draft.assignments.some((assignment) => occupiedByName.has(assignment.pairing_name));
  // The pot list shows each physical pot once. Older pairing names on the same valve are that pot, under the
  // name this study already uses; they are not second choices.
  const ownNames = useMemo(() => [...selectedNames, ...(experiment?.pairingNames ?? [])], [experiment?.pairingNames, selectedNames]);
  const listedPairings = useMemo(() => listedPots(sortedPairings, holds, { keep: ownNames }), [holds, ownNames, sortedPairings]);
  const availablePairingCount = listedPairings.filter((pot) => pot.free).length;
  const lockedPairingCount = listedPairings.length - availablePairingCount;
  // A pot this draft still holds stays listed after another study takes it, so it can be removed.
  const visiblePairings = listedPairings.filter((pot) => showOccupied || pot.free || selectedNames.has(pot.pairing.name));
  const heldSelection = draft.assignments.filter((assignment) => occupiedByName.has(assignment.pairing_name));
  const freePairings = listedPairings.filter((pot) => pot.free).map((pot) => pot.pairing);
  const allSelected = freePairings.length > 0 && freePairings.every((pairing) => selectedNames.has(pairing.name));
  // Two different pots can carry the same pot number; those are told apart by name.
  const repeatedNumbers = useMemo(() => {
    const seen = new Set<number>(); const repeated = new Set<number>();
    for (const { pairing } of listedPairings) (seen.has(pairing.pot_number) ? repeated : seen).add(pairing.pot_number);
    return repeated;
  }, [listedPairings]);
  // A recording-only system picks pots for a new study on the same map as every other system:
  // numbers only, a pot in use drawn locked, a pot without a sensor counted as needing AutoPair.
  const recordingPots = useMemo(() => {
    if (!recordingOnly || editing || repeatedNumbers.size) return null;
    const byPot = new Map(listedPairings.map((item) => [item.pairing.pot_number, item]));
    const last = Math.max(0, ...byPot.keys());
    const fieldMap: FieldMapRow[] = Array.from({ length: last }, (_, index) => ({
      pot: index + 1, output: null, relayAddress: null, channel: null, status: byPot.has(index + 1) ? "verified" : "unresolved",
    }));
    const available = new Map<number, PairingRow | null>(), occupancy = new Map<number, string>();
    const assignable = new Set<string>(), potNumbers = new Map<string, number>(), unpaired = new Set<number>();
    for (const [pot, { pairing, free, reason }] of byPot) {
      potNumbers.set(pairing.name, pot);
      if (!free) { occupancy.set(pot, reason ?? "In use"); continue; }
      available.set(pot, pairing); assignable.add(pairing.name);
      if (!pairing.sensor_key) unpaired.add(pot);
    }
    return { byPot, model: { fieldMap, available, occupancy, assignable, potNumbers, unpaired, locked: new Set<number>(), unconfirmed: new Set<number>(), sensorDown: new Set<number>() } };
  }, [recordingOnly, editing, repeatedNumbers, listedPairings]);
  // A system without valves keeps Control in its usual place, switched off, and records observations instead.
  const shownModes = recordingOnly || offerObservation || recordingTypeHref ? [...modeOptions, observationOption] : modeOptions;
  const noValves = "No valves on this system";
  const modeLabel = [...modeOptions, observationOption].find(([mode]) => mode === draft.mode)?.[1] ?? "Control";
  const confirming = Boolean(controlPlan);
  /** "Pots 15–20, 41" for pots the inventory knows; their names as written otherwise. */
  const potsLabel = (names: readonly string[]) => {
    const numbers = names.map((name) => fieldPots?.potNumbers.get(name) ?? pairingByName.get(name)?.pot_number);
    return numbers.every((value): value is number => typeof value === "number")
      ? potRanges(numbers)
      : names.join(", ");
  };
  const assignmentLabel = (name: string) => {
    const physicalPot = fieldPots?.potNumbers.get(name);
    if (physicalPot != null) return `Pot ${physicalPot}`;
    const pairing = pairingByName.get(name);
    return pairing && !repeatedNumbers.has(pairing.pot_number) ? `Pot ${pairing.pot_number}` : name;
  };

  const activeGroup = groups.find((group) => group.id === activeGroupId) ?? groups[0];
  const valveSeconds = (name: string) => {
    const openMs = pairingByName.get(name)?.valve_open_time_ms ?? 0;
    return openMs > 0 ? Math.max(1, openMs / 1_000) : DEFAULT_VWC_WATERING_PULSE_SECONDS;
  };
  /** The pot's assignment once it belongs to the group: its own settings if it has any, the inventory's otherwise. */
  const inGroup = (pairing: PairingRow, group: ExperimentGroup, mode: ExperimentDraft["mode"], current?: ExperimentDraftAssignment) =>
    assignmentInGroup(current ?? assignmentForMode(pairing, mode, group.base), group, mode, valveSeconds(pairing.name), recordingOnly);

  const clearReview = () => {
    setControlPlan(null);
    setReviewedConfigHash(null);
  };

  const updateDraft = <Key extends keyof ExperimentDraft>(
    key: Key,
    value: ExperimentDraft[Key],
  ) => {
    setDraft((current) => ({ ...current, [key]: value }));
    clearReview();
  };

  const updateMode = (mode: ExperimentDraft["mode"]) => {
    if (mode === "calibration") setBenchOpened(true);
    setDraft((current) => ({
      ...current,
      mode,
      assignments: current.assignments.map((assignment) => {
        const group = groups.find((item) => item.id === groupByPot[assignment.pairing_name]);
        return group ? assignmentInGroup(assignment, group, mode, valveSeconds(assignment.pairing_name), recordingOnly) : assignment;
      }),
    }));
    clearReview();
  };

  // A type this form does not set up opens the system's other form, with the name and groups already typed.
  const chooseMode = (mode: ExperimentDraft["mode"]) => {
    const href = editing ? undefined
      : recordingOnly ? (mode === "controlled" ? recording?.controlHref : undefined)
      : mode === "controlled" ? undefined : recordingTypeHref?.(mode);
    if (!href) { updateMode(mode); return; }
    keepTypeSwitchDraft(projectId, { name: draft.name, description: draft.description, start_date: draft.start_date, groups });
    window.location.assign(href);
  };

  // A click puts a free pot in the active group, moves a pot from another group into it, or takes it back out.
  const togglePairing = (pairing: PairingRow) => {
    if (fieldPots && !fieldPots.assignable.has(pairing.name)) return;
    const occupancy = occupiedByName.get(pairing.name);
    if (occupancy?.length && !selectedNames.has(pairing.name)) {
      setError(`Pot ${pairing.pot_number} is in use by ${occupancy.map((item) => item.experimentName).join(", ")}.`);
      return;
    }
    clearReview();
    setError(null);
    // A pot another study has since taken can only leave this draft.
    const leaving = selectedNames.has(pairing.name) && (Boolean(occupancy?.length) || groupByPot[pairing.name] === activeGroup.id);
    setGroupByPot((current) => {
      const next = { ...current };
      if (leaving) delete next[pairing.name]; else next[pairing.name] = activeGroup.id;
      return next;
    });
    setDraft((current) => {
      const existing = current.assignments.find((assignment) => assignment.pairing_name === pairing.name);
      return {
        ...current,
        assignments: leaving
          ? current.assignments.filter((assignment) => assignment.pairing_name !== pairing.name)
          : existing
          ? current.assignments.map((assignment) => assignment === existing ? inGroup(pairing, activeGroup, current.mode, existing) : assignment)
          : [...current.assignments, inGroup(pairing, activeGroup, current.mode)],
      };
    });
  };

  const togglePhysicalPot = (pot: number) => {
    const pairing=fieldPots?.available.get(pot);
    if(pairing){togglePairing(pairing);return;}
    if(pairing!==null)return;
    clearReview();
    setPendingGroups(current=>{
      const next={...current};
      if(next[pot]===activeGroup.id)delete next[pot];else next[pot]=activeGroup.id;
      return next;
    });
  };

  const removePairing = (name: string) => {
    setGroupByPot(current => {
      const next = { ...current };
      delete next[name];
      return next;
    });
    updateDraft("assignments", draft.assignments.filter(assignment => assignment.pairing_name !== name));
  };

  const updateGroup = (id: string, patch: Partial<Pick<ExperimentGroup, "name" | "target">>) => {
    const group = groups.find((item) => item.id === id);
    if (!group) return;
    const next = { ...group, ...patch };
    setGroups(groups.map((item) => item.id === id ? next : item));
    setDraft((current) => ({
      ...current,
      assignments: current.assignments.map((assignment) => groupByPot[assignment.pairing_name] === id
        ? assignmentInGroup(assignment, next, current.mode, valveSeconds(assignment.pairing_name), recordingOnly)
        : assignment),
    }));
    clearReview();
  };

  const addGroup = () => {
    const group = nextGroup(groups);
    setGroups([...groups, group]);
    setActiveGroupId(group.id);
  };

  /** Removing a group frees its pots. */
  const removeGroup = (id: string) => {
    const remaining = groups.filter((group) => group.id !== id);
    if (!remaining.length) return;
    setGroups(remaining);
    setPendingGroups(current=>Object.fromEntries(Object.entries(current).filter(([,groupId])=>groupId!==id)));
    if (activeGroupId === id) setActiveGroupId(remaining[0].id);
    setGroupByPot(Object.fromEntries(Object.entries(groupByPot).filter(([, groupId]) => groupId !== id)));
    updateDraft("assignments", draft.assignments.filter((assignment) => groupByPot[assignment.pairing_name] !== id));
  };

  const updateAssignment = (
    pairingName: string,
    key: keyof ExperimentDraftAssignment,
    value: string | number | boolean | null,
  ) => {
    clearReview();
    setDraft((current) => ({
      ...current,
      assignments: current.assignments.map((assignment) =>
        assignment.pairing_name === pairingName
          ? { ...assignment, [key]: value }
          : assignment
      ),
    }));
  };

  /** Every free pot that is not in a group yet joins the active one. */
  const selectAll = () => {
    const joining = freePairings.filter((pairing) => !selectedNames.has(pairing.name));
    setGroupByPot({ ...groupByPot, ...Object.fromEntries(joining.map((pairing) => [pairing.name, activeGroup.id])) });
    updateDraft("assignments", [...draft.assignments, ...joining.map((pairing) => inGroup(pairing, activeGroup, draft.mode))]);
  };

  // Without a valve map the same range entry works on the pot list: "1–12" or "1, 4, 7" joins the active group.
  const firstListPot = recordingOnly ? sortedPairings[0]?.pot_number ?? 1 : 1;
  const lastListPot = sortedPairings.at(-1)?.pot_number ?? 0;
  const listRangeExample = firstListPot > 1
    ? `${firstListPot}–${lastListPot} or ${firstListPot}, ${firstListPot + 1}, ${firstListPot + 2}`
    : "1–12 or 1, 4, 7";
  const addListRange = () => {
    if (!occupancyKnown) return;
    const highest = fieldPots ? potCount(fieldPots.fieldMap) : lastListPot;
    const requested = new Set<number>();
    for (const token of potRange.trim().split(/\s*,\s*/)) {
      const match = /^(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?$/.exec(token);
      const first = Number(match?.[1]), last = Number(match?.[2] ?? match?.[1]);
      if (!match || first < firstListPot || first > last || last > highest) {
        setError(`Enter pots from ${firstListPot} to ${highest}, for example ${listRangeExample}.`);
        return;
      }
      for (let n = first; n <= last; n++) requested.add(n);
    }
    const free = new Map<number, PairingRow>();
    for (const pairing of sortedPairings) {
      const pot = fieldPots?.potNumbers.get(pairing.name) ?? pairing.pot_number;
      if (occupiedByName.has(pairing.name) || free.has(pot)) continue;
      if (fieldPots && fieldPots.available.get(pot)?.name !== pairing.name) continue;
      free.set(pot, pairing);
    }
    const blocked = [...requested].filter((n) => !free.has(n));
    if (blocked.length) { setError(`Unavailable pots: ${blocked.join(", ")}. Edit the range to continue.`); return; }
    const joining = [...requested].map((n) => free.get(n)!);
    const names = new Set(joining.map((pairing) => pairing.name));
    setGroupByPot({ ...groupByPot, ...Object.fromEntries(joining.map((pairing) => [pairing.name, activeGroup.id])) });
    updateDraft("assignments", [
      ...draft.assignments.filter((assignment) => !names.has(assignment.pairing_name)),
      ...joining.map((pairing) => inGroup(pairing, activeGroup, draft.mode, draft.assignments.find((assignment) => assignment.pairing_name === pairing.name))),
    ]);
    setPotRange(""); setError(null);
  };

  const clearSelection = () => {
    setGroupByPot({});
    updateDraft("assignments", []);
  };

  const updateAll = (key: keyof ExperimentDraftAssignment, value: string | number | boolean | null) => {
    updateDraft("assignments", draft.assignments.map((assignment) => ({ ...assignment, [key]: value })));
  };

  // Preflight checks the live inventory. A paired Control may launch directly if the checked scope is unchanged.
  const reviewExperiment = async (launch = false) => {
    if (busy || !occupancyKnown || fieldSelectionBlocked || (!recordingOnly && autocalRunStore.running)) return;
    setAttemptedReview(true);
    const alertIssue = alerts.current?.validate();
    if (alertIssue) { setError(alertIssue); return; }
    const normalized = normalizeExperimentDraft(draft);
    const issues = validateExperimentDraft(normalized, pairings, recordingOnly);
    if (issues.length) {
      setError(issues.map((issue) => issue.message).join(" "));
      return;
    }
    if (recording) {
      setError(null);
      setControlPlan({ requires_controller_stop: false, final_controller_state: "running", change_count: 0, pairing_count: normalized.assignments.length, changes: [], commands: [] });
      return;
    }
    if (sample) { setError("Example portal · not saved"); return; }
    if (!inventoryUpdatedAt) {
      setError("Current pot inventory is unavailable.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const result = await preflightExperiment({
        projectId,
        draft: normalized,
        inventoryUpdatedAt,
        experimentId: experiment?.databaseId,
        expectedRevisionId: experiment?.currentRevisionId,
      });
      const checked = normalizeExperimentDraft(result.draft);
      if (launch && !editing && !recordingOnly && !usingRun && !checked.questions.length &&
          checked.mode === normalized.mode && checked.assignments.length === normalized.assignments.length &&
          checked.assignments.every(a=>normalized.assignments.some(b=>b.pairing_name===a.pairing_name &&
            b.watering_enabled===a.watering_enabled && b.target_vwc_percent===a.target_vwc_percent)) &&
          result.plan.changes.every(change=>change.pairing_names.every(name=>selectedNames.has(name)))) {
        await startExperiment({draft:checked, hash:result.config_hash, updated:result.inventory_updated_at});
        return;
      }
      setDraft(checked);
      setControlPlan(result.plan);
      setReviewedConfigHash(result.config_hash);
      setDraftInventoryUpdatedAt(result.inventory_updated_at);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Could not check the experiment.");
      void recheckOccupancy();
    } finally {
      setBusy(false);
    }
  };

  // Both paths must use the current preflight hash and the checked draft together.
  const startExperiment = async (checked?:{draft:ExperimentDraft;hash:string;updated:string}) => {
    if (busy || !occupancyKnown || fieldSelectionBlocked || (!recordingOnly && autocalRunStore.running)) return;
    if (!checked && (!controlPlan || (!recording && (!reviewedConfigHash || !draftInventoryUpdatedAt)))) {
      setError("Check the experiment first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (recording) {
        const id = await recording.save(normalizeExperimentDraft(draft));
        onCreated(id);
        return;
      }
      const hash = checked?.hash ?? reviewedConfigHash;
      const updated = checked?.updated ?? draftInventoryUpdatedAt;
      if (!hash || !updated) throw new Error("Review this setup again.");
      if (usingRun && discovery?.intent && !editing) {
        const claimed = await discoveryRequest("claim_creation",{id:usingRun},scope);
        if (!claimed?.owner || claimed.id !== usingRun || claimed.intent?.phase !== "creating") {
          throw new Error("Creation could not be confirmed. Check your experiments.");
        }
      }
      const result = await launchExperiment({
        projectId,
        draft: checked?.draft ?? normalizeExperimentDraft(draft),
        inventoryUpdatedAt: updated,
        source: "manual",
        model: null,
        promptFingerprint: null,
        reviewedConfigHash: hash,
        experimentId: experiment?.databaseId,
        expectedRevisionId: experiment?.currentRevisionId,
      });
      if(usingRun&&deviceId){
        const intent=readCreation(projectId,deviceId,usingRun);
        if(intent)rememberCreation(projectId,deviceId,usingRun,{...intent,phase:"created",slug:result.experiment_slug});
      }
      setCreatedSlug(result.experiment_slug);
      setLaunchStatus(result.status);
      // The experiment exists. A failed email preference must not hold the whole machine in AutoPair.
      if(usingRun){
        await discoveryRequest("close",{id:usingRun},scope).catch(()=>{});
        if(deviceId)rememberCreation(projectId,deviceId,usingRun,null);
      }
      const alertEditor = alerts.current;
      if (alertEditor) {
        const save = () => alertEditor.save(result.experiment_id);
        try { await save(); }
        catch (e) {
          retryAlertSave.current = save;
          setError(`Experiment saved. Alert settings need a retry. ${e instanceof Error ? e.message : ""}`);
          setStep("complete"); return;
        }
      }
      setStep("complete");
      onCreated(result.experiment_slug);
    } catch (nextError) {
      if (nextError instanceof ExperimentRequestError && nextError.savedExperimentSlug) {
        setCreatedSlug(nextError.savedExperimentSlug);
        setLaunchStatus("activation_failed");
        setStep("complete");
      }
      setError(
        nextError instanceof Error
          ? nextError.message
          : editing
          ? "Could not save the experiment."
          : "Could not create the experiment.",
      );
      void recheckOccupancy();
    } finally {
      setBusy(false);
    }
  };

  const discoveryAction=async(action:string,extra:Record<string,unknown>={})=>{
    if(discoveryBusy || (action==="start" && (!startAllowed || starting.current)))return;
    if(action==="start")starting.current=true;
    setDiscoveryBusy(true);setError(null);
    try {
      if(action==="start"){
        const choice=(pot:number, id:string):DiscoveryChoice=>{
          const group=groups.find(g=>g.id===id);
          if(!group?.name.trim())throw Error("Name each selected group before starting.");
          return {pot,group:group.name.trim(),target:group.target};
        };
        const unpaired=[...unpairedPots].map(pot=>choice(pot,pendingGroups[pot]));
        const paired=editing ? [] : draft.assignments.map(a=>choice(fieldPots!.potNumbers.get(a.pairing_name)!,groupByPot[a.pairing_name]));
        const testing=testPaired?[...unpaired,...paired]:unpaired;
        const pots=testing.sort((a,b)=>a.pot-b.pot), existing=testPaired?[]:paired;
        const intent = {draft, alerts:alerts.current?.snapshot(), ...(editing ? {experimentId:experiment?.databaseId, revision:experiment?.currentRevisionId} : {})};
        const started=await discoveryRequest("start",{version:2,handsOff:!editing && !testPaired,intent,setup:{name:draft.name.trim(),mode:draft.mode,curve:selectedCurve,pots,existing,...(testPaired?{retest:true}:{})}},scope);
        if(!started?.id || !started.owner)throw Error("The controller did not confirm this run.");
        rememberCreation(projectId,deviceId!,started.id,{draft,alerts:alerts.current?.snapshot(),phase:"pairing"});
        ownStart.current=started.id;setDiscovery(started);openRun(started.id);
      }else if(discovery) {
        const next=await discoveryRequest(action,{id:discovery.id,...extra,
          ...(action==="retry" ? {retryRevision:discovery.retryRevision} : {})},scope);setDiscovery(next);
      }
    }catch(e){setError(e instanceof Error?e.message:"Could not update Autopair.");}
    finally{if(action==="start")starting.current=false;setDiscoveryBusy(false);}
  };
  const restoreSetup=async()=>{
    if(!discovery || !fieldPots || discoveryBusy)return;
    const saved=discovery.setup;
    const restored:ExperimentGroup[]=[];
    const pending:Record<number,string>={},assigned:Record<string,string>={};
    const assignments:ExperimentDraftAssignment[]=[];
    for(const c of [...saved.pots,...(saved.existing??[])]){
      let group=restored.find(g=>g.name===c.group&&g.target===c.target);
      if(!group){group={...nextGroup(restored),name:c.group,target:c.target};restored.push(group)}
      const pair=fieldPots.available.get(c.pot);
      if(pair){assigned[pair.name]=group.id;assignments.push(inGroup(pair,group,saved.mode));}
      else if(pair===null){pending[c.pot]=group.id;}
      else {setError(`Pot ${c.pot} is no longer available. Review its current assignment.`);return;}
    }
    setDiscoveryBusy(true);
    try{
      await discoveryRequest("close",{id:discovery.id},scope);
      setDiscovery(null);openRun(null);setPendingGroups(pending);setGroupByPot(assigned);setGroups(restored);setActiveGroupId(restored[0].id);
      setDraft(d=>({...d,name:saved.name,mode:saved.mode,assignments,bench_calibration_name:saved.curve}));setDiscoveryChoice(saved.curve);
      setBenchOpened(saved.mode==="calibration");clearReview();setError(null);
    }catch(e){setError(e instanceof Error?e.message:"Could not restore setup.")}finally{setDiscoveryBusy(false)}
  };
  const addPotRange=()=>{
    if(!fieldPots)return;
    const requested=new Set<number>();
    for(const token of potRange.trim().split(/\s*,\s*/)){
      const match=/^(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?$/.exec(token);
      const first=Number(match?.[1]),last=Number(match?.[2]??match?.[1]);
      const highest=potCount(fieldPots.fieldMap);
      if(!match || first<1 || first>last || last>highest){setError(`Enter pots from 1 to ${highest}, for example ${highest>=12?"1–12 or 1, 4, 7":"1–2 or 1, 3"}.`);return;}
      for(let n=first;n<=last;n++)requested.add(n);
    }
    const blocked=[...requested].filter(n=>!fieldPots.available.has(n));
    if(blocked.length){setError(`Unavailable pots: ${blocked.join(', ')}. Edit the range to continue.`);return;}
    for(const n of requested){const pair=fieldPots.available.get(n);if((pair?groupByPot[pair.name]:pendingGroups[n])!==activeGroup.id)togglePhysicalPot(n);}
    setPotRange("");setError(null);clearReview();
  };
  // Opens the experiment form with the matched pots. False while the pot list is still catching up with the controller.
  const useMatches=()=>{
    if(!discovery||!fieldPots||discovery.status!=="ready"||!completeMatches(discovery))return false;
    const choices=[...discovery.setup.pots,...(discovery.setup.existing??[])];
    const sourceDraft=discovery.intent?.draft ?? (discovery.id===recovered.current && deviceId?readCreation(projectId,deviceId,discovery.id)?.draft:null)??draft;
    const assignments:ExperimentDraftAssignment[]=editing ? [...sourceDraft.assignments] : [];
    for(const c of choices){
      const pairing=fieldPots.available.get(c.pot);
      const match=discovery.matches.find(m=>m.pot===c.pot);
      if(!pairing || (match && (pairing.name!==match.name || pairing.sensor_key!==match.sensorKey || normalizedValveKey(pairing.valve_key)!==normalizedValveKey(match.valveKey))))return false;
      assignments.push(sourceDraft.assignments.find(a=>a.pairing_name===pairing.name) ?? assignmentInGroup(assignmentForMode(pairing,discovery.setup.mode),{id:c.group,name:c.group,target:c.target,tone:0},discovery.setup.mode,valveSeconds(pairing.name)));
    }
    const grouped=groupsFromAssignments(assignments);
    setGroups(grouped.groups);setGroupByPot(grouped.groupByPot);setActiveGroupId(grouped.groups[0].id);setPendingGroups({});
    setDraft({...sourceDraft,name:discovery.setup.name,mode:discovery.setup.mode,bench_calibration_name:discovery.setup.curve,assignments});
    if(editing)setEditMap(false);
    setBenchOpened(discovery.setup.mode==="calibration");setUsingRun(discovery.id);setStep("setup");setError(null);
    return true;
  };
  const useMatchesRef=useRef(useMatches);
  useMatchesRef.current=useMatches;
  // One click is enough: the pot list is refreshed until it shows every saved match.
  const continueWithMatches=async()=>{
    setDiscoveryBusy(true);setError(null);
    try{
      for(let tries=0;!useMatchesRef.current();tries++){
        if(tries>=15)throw Error("The saved pairings are not in the pot list yet. Try again in a minute.");
        await refreshInventory?.();
        await new Promise(resolve=>window.setTimeout(resolve,tries?2000:100));
      }
    }catch(e){setError(e instanceof Error?e.message:"Could not load the saved pairings.")}finally{setDiscoveryBusy(false)}
  };
  // Recover the owner's draft and selected alert bounds on another device.
  useEffect(()=>{
    if(!deviceId||!discovery?.owner||discovery.id!==requestedRun||ownStart.current||recovered.current===discovery.id)return;
    if (discovery.intent?.experimentId && !matchesEdit) return;
    if (editing && !matchesEdit) return;
    const local=readCreation(projectId,deviceId,discovery.id);
    const saved=discovery.intent ? {...local,...discovery.intent} : local;
    if(!saved)return;
    recovered.current=discovery.id;
    if(local?.phase==="created"&&local.slug){onCreated(local.slug);return;}
    if(saved.phase==="creating"){setError("Creation was submitted. Check the experiment list before trying again.");return;}
    setDraft(saved.draft);
    if(saved.alerts)alerts.current?.restore(saved.alerts);
    if(saved.phase==="applying")advancing.current.add(discovery.id+":apply");
    ownStart.current=discovery.id;
  },[discovery,requestedRun,projectId,deviceId,onCreated,editing,matchesEdit]);
  // A hold, an old record, a partial match or a different operator never advances the experiment.
  const advance = useRef<()=>void>(()=>{});
  advance.current=()=>{
    if(!occupancyKnown||!fieldPots||!discovery || requestedRun!==discovery.id || discovery.id!==ownStart.current || !discovery.owner ||
       discoveryBusy || busy || error || step==="complete" || !completeMatches(discovery))return;
    const once=(phase:string,fn:()=>Promise<void>)=>{
      const key=discovery.id+":"+phase;
      if(advancing.current.has(key))return;
      advancing.current.add(key);
      const saved=deviceId?readCreation(projectId,deviceId,discovery.id):null;
      if(saved&&deviceId&&(phase==="apply"||phase==="create"))rememberCreation(projectId,deviceId,discovery.id,{...saved,phase:phase==="apply"?"applying":"creating"});
      void fn();
    };
    if(discovery.status==="review" && !discovery.handsOff && !discovery.handoffError && !discovery.reviewPots?.length)once("apply",()=>discoveryAction("apply"));
    if(discovery.status!=="ready")return;
    if(!usingRun)once("matches",continueWithMatches);
    else if(editing)return;
    else if(!controlPlan)once("preflight",reviewExperiment);
    else once("create",startExperiment);
  };
  useEffect(()=>{advance.current();},[discovery,requestedRun,discoveryBusy,busy,error,usingRun,controlPlan,step,occupancyKnown,fieldPots]);
  const enterAutoPair=()=>{
    const invalid=alerts.current?.validate();
    if(invalid){setError(invalid);return;}
    setError(null);setStep("calibrate");
    if(startAllowed)void discoveryAction("start");
  };
  const finishing=Boolean(!editing&&discovery&&usingRun===discovery.id&&ownStart.current===usingRun&&!error&&step!=="complete");
  const showingRun=Boolean(discovery&&requestedRun===discovery.id&&(!usingRun||finishing));
  const showSetup=!savedRecord&&!showingRun&&step==="setup";
  return (
    <div
      className={presentation === "inline"
        ? "experiment-builder-inline"
        : "experiment-builder-backdrop"}
      role="presentation"
    >
      <section
        className={`experiment-builder is-simple ${presentation === "inline" ? "is-inline" : ""}`}
        role={presentation === "inline" ? "region" : "dialog"}
        aria-modal={presentation === "modal" ? "true" : undefined}
        aria-label={showingRun || step==="calibrate" ? "Experiment AutoPair" : undefined}
        aria-labelledby={showingRun || step==="calibrate" ? undefined : "experiment-builder-title"}
        ref={dialogRef}
        onKeyDown={(event) => {
          if (presentation !== "modal") return;
          if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose(); }
          if (event.key !== "Tab") return;
          const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]'
          ) ?? []).filter((element) => element.getClientRects().length > 0);
          const first = focusable[0]; const last = focusable[focusable.length - 1];
          if (event.shiftKey && (document.activeElement === first || document.activeElement === confirmRef.current)) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}
      >
        {savedRecord || showingRun || step==="calibrate" ? null : <header className="experiment-builder-header">
          <div>
            <h2 id="experiment-builder-title">
              {discovery && requestedRun===discovery.id && !usingRun ? discovery.setup.name : editing ? `Edit ${experiment?.name ?? "experiment"}` : template ? "Duplicate experiment" : "New experiment"}
            </h2>
            {systemName ? <p>{systemName}</p> : null}
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close">
            <X size={18} />
          </button>
        </header>}

        {savedRecord ? <div className="experiment-builder-review"><DiscoveryRecord run={savedRecord} onClose={()=>openRun(null)} /></div>
        : discovery&&showingRun ? <div className="experiment-builder-review"><DiscoveryPanel run={discovery} busy={discoveryBusy||finishing} onAction={(action,extra)=>void discoveryAction(action,extra)} onEdit={discovery.intent?.experimentId || editing ? undefined : ()=>void restoreSetup()} onUse={(discovery.intent?.experimentId && !matchesEdit) || discovery.intent?.phase==="creating" || (discovery.id===ownStart.current&&!error)?undefined:()=>void continueWithMatches()} />{discovery.intent?.experimentId && !matchesEdit && <p role="status">Open {discovery.setup.name} → Edit → AutoPair to finish.</p>}{finishing&&<p role="status">Opening experiment…</p>}{error&&<p role="alert">{error}</p>}</div> : null}
        {step!=="complete" && <div className="experiment-builder-setup" hidden={!showSetup}>
            <div className="experiment-builder-review">
              <fieldset className="experiment-builder-editable" disabled={busy || confirming}>
                {template ? <p className="settings-muted">Copied from {template.name} · choose pots</p> : null}
                <div className="xb-top">
                  <label className="xb-name">
                    Experiment name
                    <input
                      autoFocus
                      placeholder="e.g. Maize drought trial"
                      aria-required="true"
                      value={draft.name}
                      maxLength={120}
                      onChange={(event) => updateDraft("name", event.target.value)}
                    />
                  </label>
                  <fieldset className="xb-type">
                    <legend>Experiment type</legend>
                    <div className="xb-segment">
                      {shownModes.map(([mode, label, description]) => (
                        <button
                          type="button"
                          className={draft.mode === mode ? "is-selected" : ""}
                          key={mode}
                          aria-pressed={draft.mode === mode}
                          disabled={recordingOnly && mode === "controlled" && !recording?.controlHref}
                          title={recordingOnly && mode === "controlled" && !recording?.controlHref ? noValves : description}
                          onClick={() => chooseMode(mode)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                </div>

                {recordingOnly && <p className="settings-muted">Recording only · targets are reference lines</p>}
                {experiment && !recordingOnly && <ExperimentSoilCalibration
                  experiment={experiment} projectId={projectId} deviceId={deviceId ?? undefined}
                  config={config} pairings={pairingsForExperiment(pairings, experiment)}
                />}

                {benchOpened && renderBenchCalibration && <div hidden={draft.mode !== "calibration"}>{renderBenchCalibration(draft, name => {setDiscoveryChoice(""); updateDraft("bench_calibration_name", name);})}</div>}

                {editing && !recordingOnly && machine?.calibration && draft.mode!=="observation" && !editMap && !usingRun &&
                  <section className="xb-section"><button type="button" className="is-secondary" onClick={()=>setEditMap(true)}>Add unpaired pots</button></section>}
                {unpairedPots.size>0 && <section className="xb-section"><label>Soil curve <select value={selectedCurve} onChange={e=>{setDiscoveryChoice(e.target.value);updateDraft("bench_calibration_name",e.target.value)}}><option value="">Choose an installed curve</option>{installedCurves.map(name=><option key={name}>{name}</option>)}</select></label>
                  {!editing && draft.assignments.length>0 && <label className="xb-check"><input type="checkbox" checked={retest} onChange={event=>setRetest(event.target.checked)} />Test paired pots too ({draft.assignments.length})</label>}</section>}
                <section className="xb-section">
                  <div className="xb-heading">
                    <h3>Groups</h3>
                    <span>Pick a group, then click its pots.</span>
                    <div className="xb-heading-tools">
                      <button type="button" className="xb-link" onClick={addGroup}>Add group</button>
                    </div>
                  </div>
                  <div className="xb-groups" role="radiogroup" aria-label="Group to put pots in">
                    {groups.map((group) => {
                      const active = group.id === activeGroup.id;
                      const count = Object.values(pendingGroups).filter(id=>id===group.id).length + draft.assignments.filter((assignment) => groupByPot[assignment.pairing_name] === group.id).length;
                      const name = group.name.trim() || "Unnamed group";
                      return (
                        <div
                          className={active ? "xb-group is-active" : "xb-group"}
                          style={{ "--tone": groupTones[group.tone] } as CSSProperties}
                          key={group.id}
                          onClick={() => setActiveGroupId(group.id)}
                          onFocus={() => setActiveGroupId(group.id)}
                        >
                          <input type="radio" name="experiment-group" aria-label={name} checked={active} onChange={() => setActiveGroupId(group.id)} />
                          <input
                            className="xb-group-name"
                            aria-label={`${name} name`}
                            placeholder="Group name"
                            maxLength={80}
                            value={group.name}
                            onChange={(event) => updateGroup(group.id, { name: event.target.value })}
                          />
                          <label className="xb-group-target">
                            <input
                              type="number"
                              aria-label={`${name} target (% VWC)`}
                              min={0}
                              max={80}
                              step={0.1}
                              placeholder="Off"
                              disabled={draft.mode === "observation" && !recordingOnly}
                              value={draft.mode === "observation" && !recordingOnly ? "" : group.target ?? ""}
                              onChange={(event) => updateGroup(group.id, { target: event.target.value === "" ? null : Number(event.target.value) })}
                            />
                            % VWC
                          </label>
                          <span className="xb-group-count">{count} {count === 1 ? "pot" : "pots"}</span>
                          {groups.length > 1 ? <button type="button" className="xb-group-remove" aria-label={`Remove ${name}`} onClick={(event) => { event.stopPropagation(); removeGroup(group.id); }}>
                            <X size={15} aria-hidden="true" />
                          </button> : null}
                        </div>
                      );
                    })}
                  </div>
                </section>

                {fieldPots && <div className="xb-range"><label>Pots for {activeGroup.name||'selected group'}<input type="text" aria-label="Pot numbers or range" placeholder="1–12 or 1, 4, 7" value={potRange} onChange={e=>setPotRange(e.target.value)}/></label><button type="button" className="is-secondary" disabled={!occupancyKnown||!potRange.trim()} onClick={addPotRange}>Add to group</button></div>}
                {!fieldPots && !editing && <div className="xb-range"><label>Pots for {activeGroup.name||'selected group'}<input type="text" aria-label="Pot numbers or range" placeholder={listRangeExample} value={potRange} onChange={e=>setPotRange(e.target.value)}/></label><button type="button" className="is-secondary" disabled={!occupancyKnown||!potRange.trim()} onClick={() => addListRange()}>Add to group</button></div>}
                {!occupancyKnown ? <section className="xb-section">
                  <div className="xb-heading"><h3>Pots</h3></div>
                  {occupancyChecked
                    ? <p className="experiment-builder-error" role="alert">Pots in use unavailable <button type="button" className="xb-link" onClick={() => { setOccupancyChecked(false); void recheckOccupancy(); }}>Retry</button></p>
                    : <p className="settings-muted" role="status">Checking pots in use…</p>}
                </section> : fieldPots ? <ExperimentPotPicker
                  model={fieldPots}
                  selected={selectedNames}
                  unpairedPots={unpairedPots}
                  onToggle={togglePhysicalPot}
                  onRemovePairing={removePairing}
                  onRemovePending={pot=>setPendingGroups(current=>{const next={...current};delete next[pot];return next})}
                  groupFor={(name, pot) => groups.find(group => group.id === (name ? groupByPot[name] : pot != null ? pendingGroups[pot] : undefined))}
                /> : recordingPots ? <ExperimentPotPicker
                  model={recordingPots.model}
                  selected={selectedNames}
                  unpairedPots={noPendingPots}
                  onToggle={(pot) => { const item = recordingPots.byPot.get(pot); if (item) togglePairing(item.pairing); }}
                  onRemovePairing={removePairing}
                  groupFor={(name) => groups.find((group) => group.id === (name ? groupByPot[name] : undefined))}
                /> : <section className="xb-section">
                  <div className="xb-heading">
                    <h3>Pots</h3>
                    <span aria-live="polite">{draft.assignments.length} selected · {availablePairingCount} available</span>
                    <div className="xb-heading-tools">
                      {freePairings.length && !allSelected ? <button type="button" className="xb-link" onClick={selectAll}>Select all</button> : null}
                      {draft.assignments.length ? <button type="button" className="xb-link" onClick={clearSelection}>Clear selection</button> : null}
                      {lockedPairingCount ? <label className="xb-check"><input type="checkbox" checked={showOccupied} onChange={(event) => setShowOccupied(event.target.checked)} />Show pots in use ({lockedPairingCount})</label> : null}
                    </div>
                  </div>
                  {!visiblePairings.length ? <p className="settings-muted">All pots are in use.</p> : null}
                  <div className="xb-pots">
                    {visiblePairings.map(({ pairing, free, reason }) => {
                      const selected = selectedNames.has(pairing.name);
                      const occupied = !free;
                      const awaitingProbe = recordingOnly && !pairing.sensor_key;
                      const repeated = repeatedNumbers.has(pairing.pot_number);
                      const group = selected ? groups.find((item) => item.id === groupByPot[pairing.name]) : undefined;
                      const groupName = group ? group.name.trim() || "Unnamed group" : "";
                      return (
                        <button
                          type="button"
                          style={group ? { "--tone": groupTones[group.tone] } as CSSProperties : undefined}
                          className={[
                            selected ? "is-selected" : "",
                            occupied ? "is-occupied" : "",
                          ].filter(Boolean).join(" ")}
                          key={pairing.name}
                          onClick={() => togglePairing(pairing)}
                          disabled={occupied && !selected}
                          aria-pressed={selected}
                          aria-label={occupied
                            ? `Pot ${pairing.pot_number}, ${reason}${selected ? ", selected" : ""}`
                            : `Pot ${pairing.pot_number}${repeated ? ` (${pairing.name})` : ""}${
                              selected ? `, ${groupName}` : ""
                            }${awaitingProbe ? ", awaiting probe ID" : ""}`}
                          title={occupied
                            ? reason ?? undefined
                            : `${repeated ? pairing.name : `Pot ${pairing.pot_number}`}${selected ? ` · ${groupName}` : ""}${awaitingProbe ? " · Awaiting probe ID" : ""}`}
                        >
                          {pairing.pot_number}{awaitingProbe ? " *" : ""}
                        </button>
                      );
                    })}
                  </div>
                  {recordingOnly && visiblePairings.some(({pairing}) => !pairing.sensor_key) &&
                    <p className="settings-muted">* Awaiting probe ID. You can include these pots in your plan.</p>}
                </section>}

                <div className="xb-extras">
                {recordingOnly && <section className="xb-extra moisture-alerts" aria-label="Email alerts">
                  <fieldset disabled><div className="xb-extra-row"><label className="xb-check"><input type="checkbox" disabled />Email alerts</label><span>Not set up</span></div></fieldset>
                </section>}
                {alertEmail && deviceId && !recordingOnly && <MoistureAlerts ref={alerts} projectId={projectId} deviceId={deviceId} email={alertEmail}
                  experimentId={experiment?.databaseId} targets={draft.assignments.flatMap(a => a.target_vwc_percent == null || a.target_vwc_percent < 0 || a.target_vwc_percent > 100 ? [] : [a.target_vwc_percent])} />}
                <details className="experiment-builder-details xb-extra">
                  <summary>Options</summary>
                  <div className="xb-more">
                    <label>
                      Description
                      <input
                        value={draft.description}
                        maxLength={300}
                        onChange={(event) => updateDraft("description", event.target.value)}
                      />
                    </label>
                    <label>
                      Start date
                      <input
                        disabled={recordingOnly}
                        type="date"
                        value={draft.start_date?.slice(0, 10) ?? ""}
                        onChange={(event) => updateDraft("start_date", event.target.value || null)}
                      />
                    </label>
                    <label>Crop<input disabled={!draft.assignments.length} value={commonAssignmentValue(draft.assignments, "crop") ?? ""} onChange={(event) => updateAll("crop", optionalValue(event.target.value))} /></label>
                    {!recordingOnly && ([
                      ["valve_open_seconds", "Pulse (s)", 1, 120, 0.5],
                      ["measurement_interval_minutes", "Check every (min)", 0.5, 60, 0.5],
                    ] as const).map(([key, label, min, max, increment]) => <label key={key}>{label}<input type="number" min={min} max={max} step={increment} disabled={!draft.assignments.length || (key === "valve_open_seconds" && draft.mode === "observation")} value={commonAssignmentValue(draft.assignments, key) ?? ""} onChange={(event) => updateAll(key, event.target.value === "" ? null : Number(event.target.value))} /></label>)}
                  </div>
                  {draft.assignments.length ? <details className="experiment-builder-details"><summary>Individual pots ({draft.assignments.length})</summary>
                  {draft.assignments.map((assignment) => (
                    <div className="experiment-builder-assignment" key={assignment.pairing_name}>
                      <strong>{assignmentLabel(assignment.pairing_name)}{assignment.treatment ? ` · ${assignment.treatment}` : ""}</strong>
                      {([ ["crop", "Crop"], ["block", "Block"] ] as const).map(([key, label]) => (
                        <input
                          key={key}
                          aria-label={`${assignment.pairing_name} ${key}`}
                          placeholder={label}
                          value={assignment[key] ?? ""}
                          onChange={(event) => updateAssignment(assignment.pairing_name, key, optionalValue(event.target.value))}
                        />
                      ))}
                      {!recordingOnly && ([
                        ["valve_open_seconds", "Pulse sec", 1, 120, 0.5],
                        ["measurement_interval_minutes", "Measure min", 0.5, 60, 0.5],
                      ] as const).map(([key, label, min, max, increment]) => (
                        <label key={key}>
                          {label}
                          <input
                            type="number"
                            min={min}
                            max={max}
                            step={increment}
                            disabled={key === "valve_open_seconds" && draft.mode === "observation"}
                            value={assignment[key] ?? ""}
                            onChange={(event) => updateAssignment(assignment.pairing_name, key, event.target.value === "" ? null : Number(event.target.value))}
                          />
                        </label>
                      ))}
                    </div>
                  ))}
                  </details> : null}
                </details>

                <RecordedPairings pairings={pairings} names={selectedNames} unpaired={unpairedPots} potNumbers={fieldPots?.potNumbers} />
                {recording?.autoPairHref && <section className="xb-extra" aria-label="Autopair"><div className="xb-extra-row">
                  <div>Autopair{recording.readinessReason && <span role="status"> · {recording.readinessReason}</span>}</div>
                  <a className="xb-link" href={recording.autoPairHref}>Open</a>
                </div></section>}
                {!recordingOnly && !editing && deviceId && fieldMap && <SavedPairingReviews project={projectId} device={deviceId} run={discovery}
                  refresh={async () => setDiscovery(await discoveryRequest("status",{},scope))} open={openRun} />}
                </div>

              </fieldset>
              {error ? <p className="experiment-builder-error" role="alert">{error}</p> : null}
              {heldSelection.length && !error ? <p className="experiment-builder-error" role="alert">{heldSelection.map((assignment) =>
                `${assignmentLabel(assignment.pairing_name)} is in use by ${occupiedByName.get(assignment.pairing_name)!.map((item) => item.experimentName).join(", ")}`).join(" · ")}</p>
                : fieldSelectionBlocked && !unpairedPots.size && !heldSelection.length ? <p className="settings-muted" role="status">Remove unavailable and unpaired pots</p> : null}
              {calibrationRunning ? <p className="settings-muted" role="status">Autopair running · finish or stop it first</p> : null}
              {attemptedReview && !error && validationIssues.length ? (
                <p className="experiment-builder-error" role="alert">
                  {validationIssues.map((issue) => issue.message).join(" ")}
                </p>
              ) : null}
            </div>

            {!controlPlan && (!editing || (editMap && (needPairing || matchesEdit))) && !recordingOnly && nativeSetup && machine && !usingRun && (selectedNumbers.length>0 || matchesEdit) ? <footer className="experiment-builder-actions">
              {showSetup && needPairing && <p role="status">{pairBlock || `${potRanges(testPaired ? selectedNumbers : [...unpairedPots])} · ${machine.pulseSeconds} s per tested outlet · ${selectedCurve}`}</p>}
              {showSetup && !needPairing && !editing && !directStart && ((wantsWater && controllerOffline && holdReason) || (discovery && pairBlock)) ? <p role="status">{(wantsWater && controllerOffline && holdReason) || pairBlock}</p> : null}
              {discovery && (!editing || matchesEdit) ?
                <button type="button" className={needPairing || editing ? "is-primary" : "is-secondary"} disabled={busy || discoveryBusy}
                  onClick={()=>openRun(discovery.id)}>{discovery.status==="review"?"Review AutoPair":"Resume AutoPair"}</button> :
                needPairing && startAllowed ?
                  <button type="button" className="is-primary" disabled={busy || discoveryBusy || !draft.name.trim()} aria-label={pairLabel} title={pairLabel} onClick={enterAutoPair}>{pairButton}</button> :
                  <button type="button" className="is-secondary" disabled={busy || discoveryBusy} onClick={()=>setStep("calibrate")}>View AutoPair</button>}
              {!needPairing && !editing && <button type="button" className="is-primary" disabled={busy||fieldSelectionBlocked||!draft.name.trim()||calibrationRunning}
                onClick={()=>void reviewExperiment(directStart)}>{directStart ? "Create and start watering" : "Create experiment"}</button>}
            </footer> : controlPlan ? (
              <footer className="experiment-builder-actions is-confirming">
                <div className="xb-confirm" ref={confirmRef} tabIndex={-1} role="group" aria-label={editing ? "Ready to save" : "Ready to start"}>
                  <h3>{editing ? "Ready to save" : "Ready to start"}</h3>
                  {!editing && nativeSetup && wantsWater && controllerOffline && <p role="status">{holdReason}</p>}
                  <p>
                    {draft.assignments.length} {draft.assignments.length === 1 ? "pot" : "pots"} · {modeLabel}{draft.start_date ? ` · Record starts ${draft.start_date.slice(0, 10)}` : " · Starts today"}
                    {" · "}
                    {recordingOnly ? "Recording only · targets are reference lines" : controlPlan.change_count
                      ? `${controlPlan.change_count} pot setting${controlPlan.change_count === 1 ? "" : "s"} will change`
                      : "Current controller settings already match"}
                  </p>
                  {controlPlan.changes.length ? <ul>
                    {controlPlan.changes.map((change) => (
                      <li key={JSON.stringify([
                        change.pairing_names,
                        change.watering_enabled,
                        change.target_vwc_percent,
                        change.valve_open_seconds,
                        change.measurement_interval_minutes,
                      ])}>
                        <strong>{potsLabel(change.pairing_names)}</strong>
                        <span>
                          {change.watering_enabled
                            ? `${change.target_vwc_percent}% · ${change.valve_open_seconds}s`
                            : "Watering off"}
                          {" · "}
                          every {change.measurement_interval_minutes} min
                        </span>
                      </li>
                    ))}
                  </ul> : null}
                  {controlPlan.requires_controller_stop ? (
                    <p className="xb-confirm-note">
                      <AlertTriangle size={15} aria-hidden="true" />
                      Controller pauses to apply · stays stopped if a step fails
                    </p>
                  ) : null}
                </div>
                <div className="xb-confirm-buttons">
                  <button type="button" className="is-secondary" disabled={busy} onClick={() => { setError(null); clearReview(); }}>
                    Edit setup
                  </button>
                  <button
                    type="button"
                    className="is-primary"
                    onClick={() => void startExperiment()}
                    disabled={busy || !occupancyKnown || fieldSelectionBlocked || calibrationRunning || validationIssues.length > 0 || (!editing && nativeSetup && wantsWater && controllerOffline)}
                  >
                    {busy
                      ? <Loader2 className="chart-loading-spinner" size={16} />
                      : <Play size={16} />}
                    {editing ? "Confirm and save" : "Confirm and create"}
                  </button>
                </div>
              </footer>
            ) : (
              <footer className="experiment-builder-actions">
                <button type="button" className="is-secondary" disabled={busy} onClick={() => { setError(null); onClose(); }}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="is-primary"
                  onClick={() => void reviewExperiment()}
                  disabled={busy || !occupancyKnown || fieldSelectionBlocked || calibrationRunning || !draft.name.trim() || !draft.assignments.length}
                >
                  {busy ? <Loader2 className="chart-loading-spinner" size={16} /> : null}
                  {editing ? "Save changes" : "Create experiment"}
                </button>
              </footer>
            )}
          </div>}
        {step==="calibrate" && !showingRun && !usingRun && !savedRecord && deviceId && <div className="experiment-builder-review">
          <AutoPairSetupTraces project={projectId} device={deviceId} name={draft.name} pots={selectedNumbers} paired={editing ? [] : selectedProbes}
            status={error || (discoveryBusy ? "Starting AutoPair…" : pairBlock || `${potRanges(testPaired ? selectedNumbers : [...unpairedPots])} · ${machine?.pulseSeconds} s per tested outlet · ${selectedCurve}`)}>
            <footer className="experiment-builder-actions">
              <button type="button" className="is-secondary" disabled={discoveryBusy} onClick={()=>{setError(null);setStep("setup")}}>Back to experiment setup</button>
              {discovery?<button type="button" onClick={()=>openRun(discovery.id)}>Open {discovery.setup.name}</button>:
                <button type="button" className="is-primary" disabled={!startAllowed||discoveryBusy} aria-label={pairLabel} title={pairLabel} onClick={enterAutoPair}>{pairButton}</button>}
            </footer>
          </AutoPairSetupTraces>
        </div>}

        {step === "complete" ? (
          <div className="experiment-builder-complete">
            <span>{launchStatus === "activation_failed" ? <AlertTriangle size={22} /> : <Check size={22} />}</span>
            <h3>
              {launchStatus === "activation_failed" ? "Experiment saved; changes paused" : launchStatus === "activating"
                ? editing ? "Changes are applying" : "Experiment starting"
                : editing ? "Experiment updated" : "Experiment created"}
            </h3>
            <p>
              {launchStatus === "activation_failed"
                ? "Review the saved experiment before retrying"
                : `Opening ${draft.name}…`}
            </p>
            {error ? <p className="experiment-builder-error" role="alert">{error}</p> : null}
            {retryAlertSave.current && <button type="button" className="is-secondary" disabled={busy} onClick={async () => {
              setBusy(true);
              try { await retryAlertSave.current?.(); retryAlertSave.current=null; if(createdSlug) onCreated(createdSlug); }
              catch(e) { setError(e instanceof Error ? e.message : "Could not save alerts."); }
              finally { setBusy(false); }
            }}>Retry alert settings</button>}
            <button
              type="button"
              className="is-primary"
              onClick={() => createdSlug && onCreated(createdSlug)}
            >
              View experiment
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
