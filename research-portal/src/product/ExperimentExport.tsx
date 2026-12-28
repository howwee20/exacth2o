import { loadExportExperiment, loadExportReadings } from "../experimentExportClient";
import { useEffect, useMemo, useRef, useState } from "react";
import { downloadReportFile, experimentBriefHtml, experimentReadingsCsv, reportReadings, type ExperimentReportInput } from "../experimentReport";
import type { PortalExperiment } from "../experimentRegistry";
import { loadRecordSources } from "../recordClient";
import { calibrationRequestItems, gapItems, noteItems, planItems, settingsItems, wateringItems, type RecordItem } from "../recordModel";
import type { PairingRow, SensorReading } from "../types";
import { minuteInputEnd, usableWindow } from "./exportWindow";
import { recordedOnly } from "../recording";
import { countText } from "../countText";
export { minuteInputEnd } from "./exportWindow";

export function ExperimentExport({walkerArchive, readingFloors, supplementalReadings, experiment, pairings, readings, projectId, deviceId, nowMs, loadedWindowMs, initialNames, initialWindow, loadPlanRecord, controllerUnavailable, onClose}: {
  experiment: PortalExperiment; pairings: readonly PairingRow[]; readings: readonly SensorReading[]; projectId: string; deviceId: string;
  /** Walker's old recording pages only; see loadExportReadings. */
  walkerArchive?: boolean;
  readingFloors?: ReadonlyMap<string, number>;
  supplementalReadings?: readonly SensorReading[];
  loadPlanRecord?: () => Promise<RecordItem[]>;
  /** Set for a system that reports no controller watering state: the export says unavailable instead of "Off". */
  controllerUnavailable?: boolean;
  nowMs: number; loadedWindowMs: number; initialNames?: string[]; initialWindow?: {startMs:number;endMs:number}; onClose: () => void;
}) {
  // A graph that is still loading, or an experiment with no start on record, can hand over a window that is not a
  // real span of time. The export then starts from the experiment's own dates instead of failing.
  const opened = usableWindow(initialWindow);
  const recordedEnd = experiment.endedAt ? Date.parse(experiment.endedAt) : Number.NaN;
  const [selectedNames] = useState(initialNames);
  const [selectionOnly,setSelectionOnly] = useState(Boolean(initialNames));
  const [spanHours,setSpanHours] = useState(opened ? -1 : Math.min(72,loadedWindowMs / 3_600_000));
  const [customStart,setCustomStart] = useState(opened ? new Date(opened.startMs).toISOString().slice(0,16) : experiment.startedAt?.slice(0,16) ?? new Date((Number.isFinite(recordedEnd) ? recordedEnd : nowMs)-14*86400000).toISOString().slice(0,16));
  const [customEnd,setCustomEnd] = useState(minuteInputEnd(opened?.endMs ?? (Number.isFinite(recordedEnd) ? recordedEnd : nowMs)));
  const [progress,setProgress] = useState(0);
  const [firstReadingAt,setFirstReadingAt] = useState<number | null>(null);

  const selectedExperiment = useMemo(() => {
    if (!selectionOnly || !selectedNames) return experiment;
    return { ...experiment, pairingNames: experiment.pairingNames.filter(name => selectedNames.includes(name)),
      assignments: experiment.assignments?.filter(a => selectedNames.includes(a.pairing_name)) };
  }, [experiment, selectionOnly, selectedNames]);
  const [exportExperiment,setExportExperiment] = useState(experiment);
  const [exportReadings,setExportReadings] = useState<readonly SensorReading[]>(readings);
  const dialog = useRef<HTMLElement>(null);
  const closeCallback = useRef(onClose);
  useEffect(() => { closeCallback.current = onClose; }, [onClose]);
  const [anchor] = useState(nowMs);
  const [events, setEvents] = useState<RecordItem[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const frame = useRef<HTMLIFrameElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const endMs = spanHours === -1 ? Date.parse(customEnd+"Z") : Math.min(anchor, experiment.endedAt ? Date.parse(experiment.endedAt) : anchor);
  const queryStartMs = spanHours === -1 ? Date.parse(customStart+"Z") : spanHours === 0 ? (experiment.startedAt ? Date.parse(experiment.startedAt) : null) : Math.max(endMs-spanHours*3_600_000, experiment.startedAt ? Date.parse(experiment.startedAt) : -Infinity);
  const startMs = queryStartMs ?? firstReadingAt ?? endMs;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null; close.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeCallback.current();
      if (event.key !== "Tab") return;
      const controls=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select,a[href],iframe') ?? []);
      const first=controls[0],last=controls.at(-1);
      if(event.shiftKey && document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey && document.activeElement===last){event.preventDefault();first?.focus();}
    };
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("keydown", escape); previous?.focus(); };
  }, []);
  useEffect(() => {
    let active = true;
    const cancel = new AbortController();
    setLoading(true);setEvents([]);setProblems([]);setProgress(0);
    if ((queryStartMs !== null && !Number.isFinite(queryStartMs)) || !Number.isFinite(endMs) || (queryStartMs !== null && endMs <= queryStartMs)) {setProblems(["End must be after start"]);setExportReadings([]);setLoading(false);return;}
    void (async () => {
      const warnings:string[]=[];
      if (queryStartMs === null) warnings.push("No start date recorded · all stored readings included");
      let recordStart = queryStartMs ?? endMs;
      try {
        const scope = await loadExportExperiment(experiment,selectionOnly ? selectedNames : undefined);
        if (!active) return;
        setExportExperiment(scope);
        const measurements = await loadExportReadings({walkerArchive,projectId,deviceId,pairingNames:scope.pairingNames,startMs:queryStartMs,endMs,signal:cancel.signal,onProgress:(count)=>{if(active)setProgress(count);}});
        if (!active) return;
        // The export is the experiment's record: nothing from while its recording was paused or after it stopped.
        const extra=supplementalReadings?.filter(r=>scope.pairingNames.includes(r.pairing_name)&&Date.parse(r.device_recorded_at)>=(queryStartMs??-Infinity)&&Date.parse(r.device_recorded_at)<=endMs)??[];
        setExportReadings(recordedOnly([...measurements.readings,...extra], experiment).filter(r=>Date.parse(r.device_recorded_at)>=(readingFloors?.get(r.pairing_name) ?? -Infinity)));
        if (queryStartMs === null && measurements.readings.length) {
          recordStart = measurements.readings.reduce((at,row)=>Math.min(at,Date.parse(row.device_recorded_at)),endMs);
          setFirstReadingAt(recordStart);
        }
      } catch {
        if (!active) return;
        setExportReadings([]);warnings.push("Readings not loaded · reopen Export to retry");
      }
      if (loadPlanRecord) {
        try {
          const items = await loadPlanRecord();
          if (!active) return;
          setEvents(items.filter(item => item.happenedAt >= recordStart && item.happenedAt <= endMs));
        } catch { warnings.push("History not loaded"); }
      } else if (experiment.databaseId) {
        try {
          const data = await loadRecordSources({projectId,deviceId,experimentDatabaseId:experiment.databaseId,pairingNames:selectedExperiment.pairingNames,pairingAssignments:selectedExperiment.assignments,startMs:recordStart,endMs});
          if (!active) return;
          warnings.push(...data.problems);
          setEvents([...planItems(data.revisions,data.audits,data.assignments,data.controlPlans),...settingsItems(data.commands,data.historyPairingNames,experiment.databaseId),...calibrationRequestItems(data.calibrationRequests,data.historyPairingNames),...noteItems(data.notes),...gapItems(data.gaps,pairings),...wateringItems(data.daily)]);
        } catch {warnings.push("Record unavailable · readings only");}
      } else warnings.push("Record unavailable · readings only");
      if (active) {setProblems(warnings);setLoading(false);}
    })();
    return () => { active = false; cancel.abort(); };
  }, [walkerArchive, supplementalReadings, readingFloors, loadPlanRecord,selectedExperiment,selectionOnly,selectedNames,deviceId,endMs,experiment.databaseId,experiment.pairingNames,experiment.assignments,experiment,pairings,projectId,queryStartMs]);
  const input: ExperimentReportInput = useMemo(() => ({experiment:exportExperiment,currentExperiment:selectedExperiment,pairings,readings:exportReadings,events,problems,startMs,endMs,generatedAt:anchor,preserveRecordedLabels:true,controllerUnavailable,source:document.documentElement.dataset.portalMode === "demo" ? "example data" : ""}),[anchor,endMs,events,selectedExperiment,exportExperiment,pairings,problems,exportReadings,startMs,controllerUnavailable]);
  const prepared = useMemo(() => reportReadings(input), [input]);
  const html = useMemo(() => experimentBriefHtml(input, prepared), [input, prepared]);
  const filename = `exacth2o-${experiment.id.replace(/[^a-z0-9_-]/gi,"-")}-${new Date(anchor).toISOString().slice(0,10)}`;
  const count = prepared.length;
  return <div className="px-export-backdrop" role="presentation"><section ref={dialog} className="px-export-dialog" role="dialog" aria-modal="true" aria-labelledby="export-title">
    <header><div><h2 id="export-title">Export experiment</h2><p>{experiment.name} · {loading ? "Loading…" : countText(count, "reading")} · UTC</p></div><button ref={close} className="px-export-close" onClick={onClose}>Close</button></header>
    <div className="px-export-controls">
      <label><span>Pots</span><select aria-label="Export pots" value={selectionOnly?"selection":"all"} onChange={e=>setSelectionOnly(e.target.value==="selection")}><option value="selection">Selected ({countText(initialNames?.length ?? pairings.length, "pot")})</option><option value="all">All pots</option></select></label>
      <label><span>Range</span><select value={spanHours} onChange={(event) => setSpanHours(Number(event.target.value))}><option value={24}>Last 24 hours</option><option value={72}>Last 3 days</option><option value={168}>Last 7 days</option><option value={336}>Last 14 days</option><option value={0}>Entire experiment</option><option value={-1}>Custom</option></select></label>
      {spanHours===-1 ? <><label><span>Start (UTC)</span><input type="datetime-local" value={customStart} onChange={(e)=>setCustomStart(e.target.value)}/></label><label><span>End (UTC)</span><input type="datetime-local" value={customEnd} onChange={(e)=>setCustomEnd(e.target.value)}/></label></> : null}
      <div className="px-export-actions"><button className="px-button is-primary" disabled={loading} onClick={() => downloadReportFile(`${filename}-brief.html`,html,"text/html;charset=utf-8")}>Save brief</button><button className="px-button" disabled={loading||!count} onClick={() => downloadReportFile(`${filename}-readings.csv`,experimentReadingsCsv(input, prepared),"text/csv;charset=utf-8")}>Readings CSV</button><button className="px-button" disabled={loading} onClick={() => frame.current?.contentWindow?.print()}>Print / PDF</button></div>
    </div>
    {problems.map((problem)=><p className="px-notice" role="status" key={problem}>{problem}</p>)}
    <div className="px-export-preview" aria-busy={loading}>{loading ? <p className="px-notice" role="status">Preparing {countText(progress, "reading")}…</p> : <iframe ref={frame} title="Experiment brief preview" srcDoc={html} sandbox="allow-same-origin allow-modals" />}</div>
  </section></div>;
}

/**
 * The minute-precision end shown in the custom range, rounded up so the newest reading inside the
 * chart window (which rarely falls on a whole minute) is still exported.
 */
