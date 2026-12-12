import type { WalkerWateringStatus } from "../walkerExperimentClient";
import { AlertTriangle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SensorCanvasChart } from "../charts/SensorCanvasChart";
import { TimeRangeControl } from "../charts/TimeRangeControl";
import { filterSeriesByTime } from "../charts/chartGeometry";
import { latestPoint } from "../charts/chartSeries";
import { formatMeasurementTime } from "../measurementFreshness";
import { prepareSeries } from "../seriesStatistics";
import { scheduleVisiblePolling } from "../visiblePolling";
import { usePageClock } from "../pageClock";
import { fullTimeWindow } from "../portalConstants";
import { type HealthSelectedDetail, type HealthWateringEvent, type ChartPoint, type ChartSeries, type ExperimentGraphMode, type TimeBounds } from "../portalTypes";
import { colorForPotNumber } from "../potColors";
import { type PairingRow, type SensorReading, type ValveEvent } from "../types";
import { isWalkerAccessDenied, walkerConnection, type WalkerLiveSnapshot, walkerSensorsByBoard } from "../walkerObservation";
import { loadWalkerTraceSnapshot } from "../walkerTraceCache";
import { walkerPairings, walkerStudyModel, walkerStudyPlan, withWalkerLiveReadings, scopeWalkerSnapshot, type WalkerPortalExperiment } from "../walkerExperiments";
import { useExpandedGraph } from "../charts/useExpandedGraph";
import { overlayTimeBounds } from "../wateringOverlay";
import { ExperimentGraphToolbar } from "../product/ExperimentGraphToolbar";
import { SavedTraceViews } from "../product/SavedTraceViews";
import { ExperimentPotGroups } from "../product/ExperimentPotGroups";
import { pairingsForExperiment, valveEventsForExperiment, type PortalExperiment } from "../experimentRegistry";
import { loadExperimentValveEvents } from "../experimentValveHistory";
import { valveEventsToHealthWateringEvents } from "../wateringEvents";
import { navigatePortal, usePortalQueryValue } from "../portalRoute";
import { HealthSelectedDetailDrawer } from "../health/HealthPanels";
import { ResearchWateringActivity } from "../watering/WateringActivity";
import { DirectExperiment, type DirectChartState } from "../product/DirectExperiment";
import { experimentSidebarGroups, experimentSplitGroups, plantGroupForExperimentPairing, treatmentForExperimentPairing } from "../experimentPresentation";
import { loadWalkerExperiment, saveWalkerPlan } from "../walkerExperimentClient";
import { walkerProjectId } from "../walkerObservation";
import { SplitTraceGraphs } from "../product/SplitTraceGraphs";
import { loadExportReadings } from "../experimentExportClient";
import { walkerDeviceId } from "../walkerObservation";
import { useWalkerStudyArchive } from "./useWalkerStudyArchive";
import { WalkerExport } from "./WalkerExport";
import { WalkerPotInspector } from "./WalkerPotInspector";
import { holdLivePoints, walkerArchiveBucketMs, walkerArchivePoints, walkerArchiveWindow, walkerNotices, walkerStudyBounds, walkerSystemName, walkerTraceName, withStoredPoints } from "./walkerStudyData";

export const walkerLivePollMs = 60_000;

export function walkerChartSeries(snapshot: WalkerLiveSnapshot): ChartSeries[] {
  const boardZones = new Map(
    walkerSensorsByBoard(snapshot.sensors).map(([board], index) => [board, index + 1]),
  );
  const traceBySensor = new Map(
    snapshot.series.map((trace) => [trace.source_sensor_id, trace]),
  );

  return snapshot.sensors.map((sensor) => {
    const trace = traceBySensor.get(sensor.source_sensor_id);
    const potNumber = sensor.position_number ?? sensor.source_sensor_id;
    const points = (trace?.points ?? []).flatMap((point, index): ChartPoint[] => {
      const timestampMs = Date.parse(point.at);
      if (!Number.isFinite(timestampMs) || !Number.isFinite(point.average)) return [];
      const reading: SensorReading = {
        id: sensor.source_sensor_id * 1_000_000 + index,
        event_id: `walker-live-chart:${sensor.source_sensor_id}:${point.at}`,
        pairing_name: sensor.source_pairing_name,
        sensor_key: sensor.sensor_key,
        raw_value: point.raw ?? point.average,
        calibrated_value: point.average,
        temperature: null,
        electrical_conductivity: null,
        device_recorded_at: point.at,
        server_received_at: point.at,
      };
      return [{ timestampMs, value: point.average, reading }];
    });
    const prepared = prepareSeries(points);
    return {
      name: `walker-sensor-${sensor.source_sensor_id}`,
      kind: "pot",
      zone: boardZones.get(sensor.board_serial_id) ?? 0,
      potNumber,
      treatment: "unknown",
      plantGroup: "unknown",
      color: colorForPotNumber(potNumber),
      points: prepared.points,
      rawPointCount: prepared.points.length,
      // Each point is a server-side bucket average; the bucket is the expected spacing.
      expectedIntervalMs: snapshot.bucket_seconds > 0 ? snapshot.bucket_seconds * 1000 : null,
      invalidCount: prepared.invalidCount,
      duplicateCount: prepared.duplicateCount,
      conflictingDuplicateCount: prepared.conflictingDuplicateCount,
    };
  });
}

const noTargets: DirectChartState = { affected:new Set(), lines:[], freezeScale:false, extraTargetValues:[] };

const sensorIdOf = (name: string) => Number(name.slice("walker-sensor-".length));
const hasPoints = (snapshot: WalkerLiveSnapshot) => snapshot.series.some(item => item.points.length > 0);

/** The controller's record of this machine, as the portal loads it for every system. */
export type WalkerController = { experiments: readonly PortalExperiment[]; pairings: readonly PairingRow[]; inventoryUpdatedAt: string | null; canEdit: boolean; refresh: () => Promise<unknown> };

export function WalkerExperimentView({ userId, experiment, exporting, closeExport, watering, controller, onWateringChanged, canEdit, onEdit, onSaved }: { watering?: WalkerWateringStatus; controller?: WalkerController; onWateringChanged?: () => Promise<unknown>; canEdit:boolean; onEdit:()=>void; onSaved:(study:WalkerPortalExperiment)=>void; userId?: string; experiment?: WalkerPortalExperiment | null; exporting: boolean; closeExport: () => void }) {
  const [liveSnapshot, setSnapshot] = useState<WalkerLiveSnapshot | null>(null);
  // With the system silent and no study open, the page falls back to the last window it recorded.
  const [recordedSnapshot, setRecorded] = useState<WalkerLiveSnapshot | null>(null);
  const showingRecorded = Boolean(!experiment && liveSnapshot && !hasPoints(liveSnapshot) && recordedSnapshot && hasPoints(recordedSnapshot));
  const sourceSnapshot = showingRecorded ? recordedSnapshot : liveSnapshot;
  const [recentRows,setRecentRows]=useState<SensorReading[]>([]);
  const labels=useMemo(()=>JSON.stringify(liveSnapshot?.sensors.filter(s=>experiment?.sensor_ids.includes(s.source_sensor_id)).map(s=>s.source_pairing_name).sort()??[]),[liveSnapshot,experiment]);
  const activeRecording=!!experiment&&(experiment.status??"active")==="active"&&(experiment.recording_state??"recording")==="recording";
  useEffect(()=>{
    setRecentRows([]);const names:string[]=JSON.parse(labels);if(!activeRecording||!names.length)return;
    let busy=false,lastSuccess=0;const cancel=new AbortController();
    const load=async()=>{
      if(busy)return;busy=true;const now=Date.now(),floor=now-2*3600000;
      try{
        const {readings}=await loadExportReadings({walkerArchive:true,projectId:walkerProjectId,deviceId:walkerDeviceId,pairingNames:names,startMs:lastSuccess?Math.max(floor,lastSuccess-180000):floor,endMs:now,signal:cancel.signal});
        if(cancel.signal.aborted)return;
        lastSuccess=now;
        setRecentRows(old=>{
          const keep=new Map(old.filter(x=>Date.parse(x.device_recorded_at)>=floor).map(x=>[x.event_id,x]));
          for(const x of readings)keep.set(x.event_id,x);return [...keep.values()];
        });
      }catch{/* The normal snapshot refresh and its freshness labels remain available. */}finally{busy=false;}
    };
    void load();const stop=scheduleVisiblePolling(load,15000);return()=>{cancel.abort();stop();};
  },[activeRecording,labels]);
  const snapshot=useMemo(()=>sourceSnapshot&&experiment?scopeWalkerSnapshot(withWalkerLiveReadings(sourceSnapshot,recentRows),experiment):sourceSnapshot,[sourceSnapshot,experiment,recentRows]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSensorIds, setSelectedSensorIds] = useState<Set<number>>(new Set());
  const [selectedSeriesName, setSelectedSeriesName] = useState<string | null>(null);
  const [timeWindow, setTimeWindow] = useState(fullTimeWindow);
  const { graphExpanded, toggleExpandedGraph, dashboardMainRef } = useExpandedGraph();
  const [potsOpen, setPotsOpen] = useState<boolean | null>(null);
  const [mode, setMode] = useState<ExperimentGraphMode>("vwc");
  const [split, setSplit] = useState(false);
  // Ages keep advancing while requests fail, so a failed check never leaves a pot looking current.
  const nowMs = usePageClock();
  const previousMembers = useRef(new Set<number>());
  const mountedRef = useRef(true);
  const requestRef = useRef(0);
  const inspectedPot = usePortalQueryValue("pot");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    // Only the newest request may update the view; a late answer from an earlier one is dropped.
    const request = ++requestRef.current;
    try {
      const nextSnapshot = await loadWalkerTraceSnapshot(userId);
      if (!mountedRef.current || request !== requestRef.current) return;
      setSnapshot(nextSnapshot);
      setError(null);
    } catch (nextError) {
      if (!mountedRef.current || request !== requestRef.current) return;
      const accessDenied = isWalkerAccessDenied(
        nextError as { code?: string; message?: string },
      );
      setError(
        accessDenied
          ? "Walker access needed"
          : "Walker readings unavailable",
      );
    } finally {
      if (mountedRef.current && request === requestRef.current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    setLoading(true);
    setSnapshot(null);
    setTimeWindow(fullTimeWindow);
    void refresh();
    // Paused while the tab is hidden; one refresh on return if a poll was missed.
    return scheduleVisiblePolling(refresh, walkerLivePollMs);
  }, [refresh]);

  const liveEmpty = Boolean(!experiment && liveSnapshot && !hasPoints(liveSnapshot));
  useEffect(() => {
    if (!liveEmpty) return;
    let active = true;
    void loadWalkerTraceSnapshot(userId, true).then(data => { if (active) setRecorded(data); }).catch(() => {});
    return () => { active = false; };
  }, [liveEmpty, userId]);

  const sensors = useMemo(() => snapshot?.sensors ?? [], [snapshot]);
  const wateringActive = watering?.watering_state === "controller_managed";
  const inventory = useMemo(() => walkerPairings(sensors).map(pairing => {
    const active = wateringActive ? watering?.targets[pairing.name] : undefined;
    return active ? { ...pairing, wtc_percent_limit: active.vwc, valve_open_time_ms: active.open_ms } : pairing;
  }), [sensors, watering, wateringActive]);
  const [detail,setDetail]=useState<HealthSelectedDetail|null>(null);
  // Once the controller has a record of this experiment, its own log of every valve opening is the watering history,
  // read the same way as on every other machine. AutoPair's test pulses stay beside it.
  const standard = useMemo(() => watering?.experiment_id && controller
    ? controller.experiments.find(item => item.databaseId === watering.experiment_id) ?? null : null, [controller, watering?.experiment_id]);
  const standardPairings = useMemo(() => standard && controller ? pairingsForExperiment([...controller.pairings], standard) : [], [controller, standard]);
  const [valveLog, setValveLog] = useState<ValveEvent[]>([]);
  const recordKey = standard ? JSON.stringify([standard.databaseId, standard.startedAt, standard.endedAt, standard.pairingNames]) : "";
  useEffect(() => {
    if (!standard) { setValveLog([]); return; }
    const abort = new AbortController();
    const read = async () => {
      try {
        setValveLog(await loadExperimentValveEvents({ projectId: walkerProjectId, deviceId: walkerDeviceId, pairingNames: standard.pairingNames,
          startMs: standard.startedAt ? Date.parse(standard.startedAt) : null, endMs: standard.endedAt ? Date.parse(standard.endedAt) : Date.now(), signal: abort.signal }));
      } catch { /* Keep the last record through a brief reconnect. */ }
    };
    void read();
    const stop = scheduleVisiblePolling(read, 5 * 60_000);
    return () => { abort.abort(); stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recordKey names the experiment, its window and its pots.
  }, [recordKey]);
  const wateringEvents=useMemo<HealthWateringEvent[]>(()=>{
    const tested=(experiment?.walker_study_probe_matches??[]).flatMap(m=>{
      const p=inventory.find(p=>p.source_sensor_id===m.source_sensor_id);
      return p ? [{t:m.opened_at,physicalPot:m.pot_number,pairingName:p.name,sensor:p.sensor_key,valveOpenTimeMs:Date.parse(m.closed_at)-Date.parse(m.opened_at)}] : [];
    });
    if(!standard)return tested;
    const logged=valveEventsToHealthWateringEvents(valveEventsForExperiment(valveLog,standard),standardPairings).flatMap(event=>{
      const p=inventory.find(p=>p.name===event.pairing);
      return p && event.t ? [{id:event.id,t:event.t,physicalPot:p.pot_number,pairingName:p.name,sensor:p.sensor_key,valveOpenTimeMs:event.valveOpenTimeMs}] : [];
    });
    return [...tested,...logged];
  },[experiment,inventory,valveLog,standard,standardPairings]);
  const report = useMemo(() => {
    if (!experiment) return null;
    const model = walkerStudyModel(experiment, inventory);
    if (!watering?.experiment_id) return model;
    return {
      ...model, wateringState: watering.watering_state, referenceTargets: !wateringActive,
      assignments: model.assignments?.map(assignment => ({
        ...assignment,
        target_vwc_percent: watering.planned_targets?.[assignment.pairing_name] ?? assignment.target_vwc_percent,
      })),
    };
  }, [experiment, inventory, watering, wateringActive]);
  // While the controller waters this experiment its targets are the controller's, so they are read and changed
  // through the same experiment record and pot inventory as on every other machine.
  const controlled = useMemo(() => wateringActive && standard ? { experiment: standard, pairings: standardPairings } : null, [standard, standardPairings, wateringActive]);
  // The standard pot list reads an experiment; with no study open the whole system stands in for one.
  const shownExperiment = useMemo<PortalExperiment>(() => report ?? { id: "all-readings", name: walkerSystemName, shortDescription: "", mode: "observation",
    groupNames: [], pairingNames: inventory.map(pairing => pairing.name) }, [report, inventory]);
  const complete = Boolean(experiment && report?.assignments?.length === experiment.sensor_ids.length);
  const byTrace = useMemo(() => new Map(inventory.map(p => [walkerTraceName(p.source_sensor_id),p])), [inventory]);
  const allSensorIds = useMemo(
    () => sensors.map((sensor) => sensor.source_sensor_id),
    [sensors],
  );
  useEffect(() => {
    if (!snapshot) return;
    const before = previousMembers.current;
    previousMembers.current = new Set(allSensorIds);
    setSelectedSensorIds(selected => new Set(allSensorIds.filter(id => selected.has(id) || !before.has(id))));
  }, [allSensorIds, snapshot]);
  const liveSeries = useMemo(
    () => snapshot ? walkerChartSeries(snapshot).map(series => {
      const pairing = byTrace.get(series.name);
      return pairing ? {...series, treatment:treatmentForExperimentPairing(pairing,report), plantGroup:plantGroupForExperimentPairing(pairing,report)} : series;
    }) : [],
    [snapshot, byTrace, report],
  );

  // The live window is the last 72 hours. Anything older in the study comes from stored readings,
  // read once; the join is fixed when the page opens so it does not move with every check.
  const [joinMs, setJoinMs] = useState<number | null>(null);
  const liveStartMs = liveSnapshot ? Date.parse(liveSnapshot.range_start) : Number.NaN;
  useEffect(() => { if (joinMs == null && Number.isFinite(liveStartMs)) setJoinMs(liveStartMs); }, [joinMs, liveStartMs]);
  const archiveWindow = useMemo(() => experiment && joinMs != null ? walkerArchiveWindow(experiment, joinMs) : null, [experiment, joinMs]);
  const archive = useWalkerStudyArchive(experiment?.id ?? null, report?.pairingNames ?? [], inventory.length ? archiveWindow : null, userId);
  const bucketMs = snapshot && snapshot.bucket_seconds > 0 ? snapshot.bucket_seconds * 1000 : 15 * 60_000;
  const stored = useMemo(() => {
    if (!experiment || !archiveWindow || !archive.readings.length) return new Map<string, ChartPoint[]>();
    const sensorOf = new Map(inventory.map(pairing => [pairing.name, pairing.source_sensor_id]));
    const byName = walkerArchivePoints(archive.readings, experiment, archiveWindow, walkerArchiveBucketMs(archiveWindow, bucketMs), sensorOf);
    return new Map([...byName].flatMap(([name, points]) => sensorOf.has(name) ? [[walkerTraceName(sensorOf.get(name)!), points] as const] : []));
  }, [archive.readings, archiveWindow, bucketMs, experiment, inventory]);
  const [held, setHeld] = useState<Map<string, ChartPoint[]>>(() => new Map());
  useEffect(() => {
    if (archiveWindow) setHeld(previous => holdLivePoints(previous, liveSeries, archiveWindow.endMs));
  }, [archiveWindow, liveSeries]);
  const series = useMemo(
    () => archiveWindow ? withStoredPoints(liveSeries, stored, held, archiveWindow.endMs) : liveSeries,
    [archiveWindow, held, liveSeries, stored],
  );
  const seriesByPot = useMemo(() => new Map(series.flatMap(item => {
    const pairing = byTrace.get(item.name);
    return pairing ? [[pairing.name, item] as const] : [];
  })), [series, byTrace]);
  const visibleNames = useMemo(
    () => new Set(
      Array.from(selectedSensorIds, walkerTraceName),
    ),
    [selectedSensorIds],
  );
  const hiddenPots = useMemo(() => new Set(inventory.filter(pairing => !selectedSensorIds.has(pairing.source_sensor_id)).map(pairing => pairing.name)), [inventory, selectedSensorIds]);
  const visiblePairings = useMemo(() => inventory.filter(pairing => selectedSensorIds.has(pairing.source_sensor_id)), [inventory, selectedSensorIds]);
  // A study is drawn over its entire period, empty days included; with no study open, over the loaded window.
  const timeBounds = useMemo<TimeBounds | null>(() => {
    if (!snapshot) return null;
    const startMs = Date.parse(snapshot.range_start);
    const endMs = Date.parse(snapshot.range_end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
    return experiment ? walkerStudyBounds(experiment, endMs) : { startMs, endMs };
  }, [snapshot, experiment]);
  const visibleSeries = useMemo(
    () => filterSeriesByTime(series, timeBounds, timeWindow),
    [series, timeBounds, timeWindow],
  );
  // Pots are grouped by the study's own groups; with no study open, by sensor board.
  const groups = useMemo(() => {
    const byPot = (a: { pot_number: number; name: string }, b: { pot_number: number; name: string }) => a.pot_number - b.pot_number || a.name.localeCompare(b.name);
    if (!report) return walkerSensorsByBoard(sensors).map(([board, list]) => {
      const ids = new Set(list.map(sensor => sensor.source_sensor_id));
      return { id: board, label: board, pairings: inventory.filter(pairing => ids.has(pairing.source_sensor_id)).sort(byPot) };
    });
    const planned = experimentSplitGroups(inventory, report);
    if (!planned.length) return experimentSidebarGroups(inventory, report);
    return planned.map(group => ({ id: group.id, label: group.label, pairings: inventory.filter(pairing => group.pairingNames.includes(pairing.name)).sort(byPot) }));
  }, [sensors, inventory, report]);
  const targets = wateringActive
    ? new Map(Object.entries(watering?.targets ?? {}).map(([name, target]) => [name, target.vwc]))
    : new Map(report?.assignments?.map(a => [a.pairing_name,a.target_vwc_percent]));
  const describeTarget = (series:ChartSeries) => {
    const value = targets.get(byTrace.get(series.name)?.name ?? "");
    return value == null ? null : value + (wateringActive ? "% VWC target" : "% VWC reference");
  };

  // Three separate states: the machine, this study's pots, and (on each pot) whether its value is plausible.
  const notices = useMemo(() => !liveSnapshot ? [] : walkerNotices({
    connection: walkerConnection(liveSnapshot, nowMs), lastContactAt: liveSnapshot.publisher?.last_success_at,
    study: experiment ?? null, nowMs, formatTime: ms => formatMeasurementTime(ms) ?? "",
    pots: inventory.map(pairing => ({ name: pairing.name, latestMs: latestPoint(seriesByPot.get(pairing.name))?.timestampMs ?? null })),
  }), [liveSnapshot, nowMs, experiment, inventory, seriesByPot]);

  const panelOpen = potsOpen ?? (sensors.length > 0 && sensors.length <= 24 && window.matchMedia("(min-width: 761px)").matches);
  const domain = overlayTimeBounds(timeBounds, timeWindow);
  const panels = groups.map(group => ({id: group.id, label: group.label,
    targetLines: [...new Set(group.pairings.filter(p => selectedSensorIds.has(p.source_sensor_id)).map(p => targets.get(p.name)).filter((v):v is number => v != null))].map(value => ({value,label:value+(wateringActive ? "% target" : "% reference"),tone:"neutral" as const})),
    names: new Set(group.pairings.filter(p => selectedSensorIds.has(p.source_sensor_id)).map(p => walkerTraceName(p.source_sensor_id)))}));
  const sensorOfPot = (name: string) => inventory.find(pairing => pairing.name === name)?.source_sensor_id;
  function togglePot(name: string) {
    const id = sensorOfPot(name);
    if (id == null) return;
    setSelectedSensorIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setSelectedSeriesName(walkerTraceName(id));
  }
  function setGroupVisibility(pairings: { source_sensor_id: number }[], visible: boolean) {
    setSelectedSensorIds(current => {
      const next = new Set(current);
      for (const pairing of pairings) { if (visible) next.add(pairing.source_sensor_id); else next.delete(pairing.source_sensor_id); }
      return next;
    });
    setSelectedSeriesName(null);
  }
  const inspected = inspectedPot ? inventory.find(pairing => pairing.name === inspectedPot) ?? null : null;
  function renderChart(direct: DirectChartState) {
    const affected = new Set([...byTrace].filter(([,p]) => direct.affected.has(p.name)).map(([name]) => name));
    const shared = {series:visibleSeries, selectedName:selectedSeriesName, onSelectSeries:setSelectedSeriesName,
      loading:loading && !snapshot, xDomain:domain, wateringEvents:mode==="overlay"?wateringEvents:undefined, describeTarget, affectedNames:affected};
    return split && panels.length > 1 ? <SplitTraceGraphs panels={panels} {...shared} /> :
      <SensorCanvasChart {...shared} visibleNames={visibleNames} viewMode="traces" targetLines={direct.lines}
        targetLayer={direct.targetLayer} freezeScale={direct.freezeScale} extraTargetValues={direct.extraTargetValues} />;
  }
  function renderBody(direct: DirectChartState) {
    return <section ref={dashboardMainRef} className={`dashboard-main has-top-pots ${graphExpanded ? "is-expanded" : ""}`}>
        <section className={`chart-card ${mode === "watering" ? "is-watering" : ""}`}>
          <ExperimentGraphToolbar mode={mode} onMode={v=>{setMode(v); if(v!=="watering")setDetail(null);}} potsOpen={panelOpen} potCount={visibleNames.size}
            onPots={() => setPotsOpen(!panelOpen)} groupCount={groups.length} split={split}
            onSplit={() => setSplit(!split)} expanded={graphExpanded} onExpand={toggleExpandedGraph} />
          <aside id="experiment-pots" aria-label="Pots" hidden={!panelOpen} className={`control-panel px-pots-panel ${panelOpen ? "is-open" : ""}`}>
            <div className="px-pots-body">
              <section className="px-trace-controls"><div className="px-trace-actions">
                <button className="px-button is-small" onClick={() => setSelectedSensorIds(new Set(allSensorIds))}>Show all</button>
                <button className="px-button is-small" onClick={() => setSelectedSensorIds(new Set())}>Hide all</button>
                <SavedTraceViews scope={JSON.stringify([userId, "walker", experiment?.id ?? "all"])} experiment={{}} names={series.map(p => p.name)} visible={[...visibleNames]} bounds={timeBounds} window={timeWindow}
                  onApply={(names, window) => {setSelectedSensorIds(new Set(names.map(sensorIdOf))); setTimeWindow(window); setSelectedSeriesName(null);}} />
              </div></section>
              <ExperimentPotGroups groupedPairings={groups} hiddenPots={hiddenPots} selectedExperiment={shownExperiment} seriesByName={seriesByPot}
                clockNowMs={nowMs} affectedPots={direct.affected} selectedSeriesName={selectedSeriesName ? byTrace.get(selectedSeriesName)?.name ?? null : null}
                setGroupVisibility={setGroupVisibility} togglePot={togglePot} wateringFlag={false}
                detailRoute={pairing => ({ to: { view: "walker" }, extra: { study: experiment?.id ?? null, pot: pairing.name } })} />
              {experiment?.pending_pot_numbers?.map(pot=><p key={pot} className="px-muted">Pot {pot} · Awaiting probe ID</p>)}
            </div>
          </aside>
          <section className="chart-panel-main" aria-label={mode === "watering" ? "Watering activity chart" : mode === "overlay" ? "VWC and watering overlay chart" : "Walker VWC observation chart"}>
            {mode === "watering" ? <>
              <div className="chart-bottom-controls watering-time-controls">
                <TimeRangeControl bounds={timeBounds} value={timeWindow} onChange={setTimeWindow} />
              </div>

              <ResearchWateringActivity events={wateringEvents} experiment={report ?? undefined} windowOverride={domain ?? undefined} pairings={visiblePairings} onSelectDetail={setDetail} />
            </> : <>
              {report && canEdit && !report.assignments?.some(a => a.target_vwc_percent != null) &&
                <button className="px-button is-small" onClick={onEdit}>Set VWC reference</button>}
              {renderChart(direct)}
            </>}
          </section>
          {mode !== "watering" ? <div className="chart-bottom-controls">
            <TimeRangeControl bounds={timeBounds} value={timeWindow} onChange={setTimeWindow} />
          </div> : null}
        </section>
      </section>;
  }
  return <>
      {error ? (
        <div className="banner error" role="alert">
          <AlertTriangle size={18} />
          {snapshot ? `${error} · showing earlier readings` : error}
          <button type="button" className="header-action" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      ) : null}
      {notices.map((item, index) => (
        <p key={`${item.kind}-${index}`} className={`px-notice ${item.kind === "controller-offline" ? "is-bad" : ""}`} role="status">
          <span className="px-notice-mark" aria-hidden="true">!</span>
          <span>{item.sentence}</span>
        </p>
      ))}
      {showingRecorded && snapshot ? <p className="px-loaded-range" role="status">Last recorded · {formatMeasurementTime(snapshot.range_start)} to {formatMeasurementTime(snapshot.range_end)}</p> : null}
      {archiveWindow && archive.loading ? <p className="px-loaded-range" role="status">Loading full history… {archive.progress.toLocaleString()} readings</p> : null}
      {archiveWindow && archive.error ? <p className="px-notice is-bad" role="alert">Full history unavailable <button className="px-button is-small" onClick={archive.retry}>Retry</button></p> : null}
      {controlled && controller ? <DirectExperiment key="controlled" experiment={controlled.experiment} pairings={controlled.pairings} projectId={walkerProjectId}
        inventoryUpdatedAt={controller.inventoryUpdatedAt} canEdit={controller.canEdit && Boolean(watering?.can_operate)} demo={false}
        onRefresh={async () => { await controller.refresh(); await onWateringChanged?.(); }}>{renderBody}</DirectExperiment>
      : report && experiment ? <DirectExperiment key="reference" experiment={report} pairings={inventory} projectId={walkerProjectId}
        inventoryUpdatedAt={null} canEdit={canEdit && complete} demo={false}
        saveReference={async draft => {
          if (!complete) throw new Error("Refresh the complete sensor inventory before editing.");
          onSaved(await saveWalkerPlan(experiment.id, experiment.plan_version ?? 0, draft.name, walkerStudyPlan(draft,inventory)));
        }} onRefresh={async () => onSaved(await loadWalkerExperiment(experiment.id))}>{renderBody}</DirectExperiment> : renderBody(noTargets)}
      <HealthSelectedDetailDrawer detail={detail} onClose={()=>setDetail(null)}/>
      {inspected ? <WalkerPotInspector study={experiment ?? null} experiment={report} pairing={inspected} nowMs={nowMs}
        onClose={() => navigatePortal({ view: "walker" }, { extra: { study: experiment?.id ?? null } })} /> : null}
      {exporting && report && experiment && snapshot && <WalkerExport study={experiment} report={report} inventory={inventory} nowMs={nowMs}
        initialNames={visiblePairings.map(pairing => pairing.name)} initialWindow={domain ?? undefined} onClose={closeExport} />}
    </>;
}
