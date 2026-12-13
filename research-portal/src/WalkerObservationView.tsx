import { useEffect, useRef, useState } from "react";
import { scheduleVisiblePolling } from "./visiblePolling";
import { isWalkerAccessDenied, walkerConnection, type WalkerLiveStatus } from "./walkerObservation";
import { loadWalkerLiveStatus } from "./walkerObservationClient";
import { loadWalkerExperiments } from "./walkerExperimentClient";
import type { WalkerPortalExperiment } from "./walkerExperiments";
import { usePageClock } from "./pageClock";
import { AlertTriangle } from "lucide-react";
import { healthDateWithAge } from "./healthValues";
import { HealthLineChart } from "./health/HealthLineChart";
import { Card, Stat } from "./health/HealthParts";
import { MachineTile } from "./product/MachineHome";
import { countFinishedExperiments, loadFinishedExperiments, loadPortalExperimentCatalog } from "./experimentClient";
import { experimentIsCompleted } from "./experimentMeasurement";
import { DiscoveryTile } from "./RheeDiscovery";
import { walkerProjectId, walkerDeviceId } from "./walkerObservation";
import type { PortalExperiment } from "./experimentRegistry";
import type { ArchivedStudy } from "./product/MachineArchive";
import { MachineArchive } from "./product/MachineArchive";
import { PortalHomeButton } from "./product/PortalHomeButton";
import { loadWalkerTraceSnapshot, rememberWalkerExperiments } from "./walkerTraceCache";
import { useMachineCard } from "./machineIdentity";

const walkerStatusPollMs = 60_000;

export function useWalkerOverview() {
  const [status, setStatus] = useState<WalkerLiveStatus | null>(null);
  const [experiments, setExperiments] = useState<WalkerPortalExperiment[]>([]);
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState(true);
  const [failed, setFailed] = useState(false);
  const [catalogFailed, setCatalogFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let request = 0;
    const update = async () => {
      const current = ++request;
      const [nextStatus, nextCatalog] = await Promise.allSettled([loadWalkerLiveStatus(), loadWalkerExperiments()]);
      if (!active || current !== request) return;
      if (nextStatus.status === "fulfilled") { setStatus(nextStatus.value); setFailed(false); }
      else if (isWalkerAccessDenied(nextStatus.reason)) setVisible(false);
      else setFailed(true);
      if (nextCatalog.status === "fulfilled") { setExperiments(nextCatalog.value); setCatalogFailed(false); }
      else setCatalogFailed(true);
      setLoading(false);
    };
    void update();
    const stop = scheduleVisiblePolling(update, walkerStatusPollMs);
    return () => { active = false; stop(); };
  }, []);

  return { status, experiments, loading, visible, failed, catalogFailed };
}

export function WalkerMachineTile({ userId, controller = false, canEdit = false }: { userId?: string; controller?: boolean; canEdit?: boolean }) {
  const machineName = "Walker Pi";
  const { name: shownName, color, identity } = useMachineCard(walkerProjectId, machineName, canEdit);
  const { status, experiments, loading, visible, failed, catalogFailed } = useWalkerOverview();
  const connection = walkerConnection(status, usePageClock());
  const [controllerStudies,setControllerStudies]=useState<PortalExperiment[]>([]);
  useEffect(()=>{if(!controller)return;let active=true;
    const refresh=async()=>{try{const studies=await loadPortalExperimentCatalog(walkerProjectId);
      if(active)setControllerStudies(studies.filter(s=>!experimentIsCompleted(s)&&s.status!=="archived"));
    }catch{/* The recording catalog remains available if the controller catalog is offline. */}};
    void refresh();const stop=scheduleVisiblePolling(refresh,30000);return()=>{active=false;stop()};
  },[controller,userId]);
  const preparedUser = useRef<string | null>(null);
  useEffect(() => {
    if (loading || !visible) return;
    rememberWalkerExperiments(userId, experiments);
    if (preparedUser.current === userId) return;
    preparedUser.current = userId ?? null;
    void loadWalkerTraceSnapshot(userId).catch(() => { /* Opening traces retries a failed lookahead. */ });
    void import("./walker/WalkerExperimentPage").catch(() => {});
  }, [experiments, loading, userId, visible]);
  if (!visible) return null;
  const recordingIds = new Set(experiments.map(study => study.id));
  const finishedRecordings=experiments.filter(s=>s.status==="completed"||s.status==="archived").length;
  const archive=async():Promise<ArchivedStudy[]>=>{
    const recordings = await loadWalkerExperiments();
    const observed:ArchivedStudy[]=recordings.filter(s=>s.status==="completed"||s.status==="archived")
      .map(s=>({id:s.id,name:s.name,status:s.status as "completed"|"archived",endedAt:s.ended_at??null,potCount:s.sensor_ids.length,to:{view:"walker"},extra:{study:s.id}}));
    const standard:ArchivedStudy[]=controller?(await loadFinishedExperiments(walkerProjectId)).map(s=>({...s,to:{view:"experiment",experiment:s.slug,tab:"pots",pot:null},extra:{project:walkerProjectId}})):[];
    const recordingIds = new Set(recordings.map(study => study.id));
    return [...observed,...standard.filter(study => !recordingIds.has(study.id))].sort((a,b)=>(b.endedAt??"").localeCompare(a.endedAt??""));
  };
  return <MachineTile
    name={shownName} color={color} identity={identity} extra={controller?{project:walkerProjectId}:undefined}
    setup={controller?<DiscoveryTile projectId={walkerProjectId} deviceId={walkerDeviceId}/>:undefined}
    experiments={[...experiments.filter(study => (study.status ?? "active") === "active").map(study => ({ id: study.id, name: study.name, to: {view: "walker" as const},
      extra: {study: study.id}, meta: `${study.sensor_ids.length + (study.pending_pot_numbers?.length ?? 0)} ${study.sensor_ids.length + (study.pending_pot_numbers?.length ?? 0) === 1 ? "pot" : "pots"}` })),...controllerStudies.filter(study => !recordingIds.has(study.databaseId ?? study.id))]}
    detail={loading ? "Loading experiment…" : catalogFailed ? "Experiment unavailable" : "No active experiment"}
    status={failed ? "Status unavailable" : !status ? "Checking connection…" : connection.label}
    statusTone={failed || !status ? "unknown" : connection.tone}
    to={{ view: "walker" }}
    tracesTo={{view:"walker-traces"}} traceExtra={{ study: null }}
    onPrepare={() => { void loadWalkerTraceSnapshot(userId).catch(() => {}); }}
    healthTo={{ view: "walker-health" }}
    creation={{to:{view:"walker-new-experiment"}}}
    archive={<MachineArchive countKey={JSON.stringify([userId,controller,finishedRecordings,[...recordingIds]])} count={async()=>finishedRecordings+(controller?await countFinishedExperiments(walkerProjectId,[...recordingIds]):0)} name={shownName} reload={controller} load={archive}/>}
  />;
}

/** Walker's health on the same page as every other system: four tiles, then the temperature history. */
export function WalkerHealthView({ onBack }: { onBack: () => void }) {
  const { status, loading, visible, failed } = useWalkerOverview();
  const connection = walkerConnection(status, usePageClock());
  const online = connection.tone === "online";
  const current = status ? status.current_sensor_count ?? status.evidenced_sensor_count : null;
  const quiet = status && current != null ? Math.max(0, status.expected_sensor_count - current) : null;
  const unavailable = !visible || failed;
  return <section className="system-health-main sh-page" aria-label="Walker Pi system health">
    <PortalHomeButton onClick={onBack} />
    {unavailable || status?.publisher?.last_error ? <div className="banner error" role="alert">
      <AlertTriangle size={18} />{unavailable ? "Walker status is unavailable." : status!.publisher.last_error}
    </div> : null}
    <h1 className="px-title">Walker Pi system health</h1>
    <p className="px-subtitle">{loading ? "Checking Walker…" : !status ? "No health report received."
      : `${online ? "Online. " : connection.tone === "offline" ? "Offline. " : ""}Last report ${healthDateWithAge(status.publisher?.last_success_at)}.`}</p>
    <div className="sh-stats">
      <Stat label="Controller" value={status ? connection.label : "Not synced"}
        note={status?.publisher?.status ? `Publisher ${status.publisher.status}` : "Not synced"} tone={!status ? "unknown" : online ? "ok" : "warning"} />
      <Stat label="Sensors" value={!status || current == null ? "Not synced" : `${current} / ${status.expected_sensor_count}`}
        note={!online ? "at last report" : quiet == null ? "Not synced" : quiet > 0 ? `${quiet} not reporting` : "All reporting"}
        tone={!online || quiet == null ? "unknown" : quiet > 0 ? "warning" : "ok"} />
      <Stat label="Temperature" value="Not synced" note="Power not reported" tone="unknown" />
      <Stat label="Network" value="Not synced" note="Speed not reported" tone="unknown" />
    </div>
    <Card title="Temperature">
      <HealthLineChart label="Temperature" unit=" °C" digits={1} points={[]} />
    </Card>
  </section>;
}
