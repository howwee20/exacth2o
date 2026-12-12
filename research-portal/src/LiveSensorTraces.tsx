import { AutoPairProgress } from "./AutoPairProgress";
import { autoPairColor } from "./autoPairColors";
import { fixed } from "./countText";
import { vwcText } from "./readingQuality";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { SensorCanvasChart } from "./charts/SensorCanvasChart";
import { TimeRangeControl } from "./charts/TimeRangeControl";
import { observedCadenceMs } from "./seriesStatistics";
import { timeFromPercent } from "./charts/chartGeometry";
import type { ChartSeries } from "./portalTypes";
import type { DiscoveryRun } from "./RheeDiscovery";
import { scheduleVisiblePolling } from "./visiblePolling";
import { functionErrorMessage } from "./portalFormat";
import { supabase } from "./supabase";
import { DisclosureMenu } from "./product/DisclosureMenu";
import { SplitTraceGraphs } from "./product/SplitTraceGraphs";
import { ExperimentGraphToolbar } from "./product/ExperimentGraphToolbar";
import { useExpandedGraph } from "./charts/useExpandedGraph";
import { SavedTraceViews } from "./product/SavedTraceViews";
import { ResearchWateringActivity } from "./watering/WateringActivity";
import { HealthSelectedDetailDrawer } from "./health/HealthPanels";
import type { HealthSelectedDetail, HealthWateringEvent } from "./portalTypes";
import type { PairingRow } from "./types";

type Samples = Record<string, [number, number, number][]>;
export type LiveWatch = {
  live: boolean; paused?: boolean; startedAt: number; until: number; sweeps: number; sweepMs?: number; cursor: number;
  probing: number; scheduled: number; reporting: number; keys?: string[]; coefficients?: number[];
  samples?: Samples; quiet?: Record<string,string>;
};
export type Observation = { t: number; by: string; text: string };
type Event = { id:string; pot:number; at:number; end?:number; source:string };
export type AutoPairGraph = { startAt?:number; asOf:number; keys:string[]; coefficients:number[]; samples:Samples; events:Event[] };
const clock = (ms:number) => new Date(ms).toLocaleTimeString([], {hour:"numeric",minute:"2-digit",second:"2-digit"});
const minutes = 60000;

type Graph = AutoPairGraph;
function sensorColor(key:string) {
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  const bits = (hash ^ (hash >>> 16)) >>> 0;
  return `hsl(${(bits % 36000) / 100}, ${58 + (bits >>> 8) % 22}%, ${32 + (bits >>> 16) % 15}%)`;
}
function eventLabel(e:Event) {
  return `Pot ${e.pot} · ${clock(e.at)} · ${e.source}${e.end ? " · "+((e.end-e.at)/1000).toFixed(1)+" s" : ""}`;
}

const boardOf = (key:string) => key.slice(0, key.lastIndexOf(":"));
const describeNothing = () => null;

/** Calibration traces on the experiment page layout: the same header, toolbar, pot list, chart and time bar. */
export function LiveSensorTraces({run,busy,onAction,onUse,menu,replayGraph,playbackControls,replayDecision}:{replayDecision?:(action:string,extra?:Record<string,unknown>)=>void;replayGraph?:Graph;playbackControls?:ReactNode;run:DiscoveryRun;busy:boolean;onAction?:(action:string,extra?:Record<string,unknown>)=>void;onUse?:()=>void;menu?:ReactNode}) {
  const [remoteGraph,setGraph] = useState<Graph|null>(null);
  const graph=replayGraph??remoteGraph;
  const replaying=!!replayGraph;
  const [error,setError] = useState("");
  const [raw,setRaw] = useState(false);
  const [change,setChange] = useState(true);
  const [selected,setSelected] = useState<string|null>(null);
  const [hidden,setHidden] = useState<Set<string>>(()=>new Set());
  const [mode,setMode] = useState<"vwc"|"watering"|"overlay">("overlay");
  const [split,setSplit] = useState(false);
  const [potsOpen,setPotsOpen] = useState(false);
  const [detail,setDetail] = useState<HealthSelectedDetail|null>(null);
  const [copied,setCopied] = useState(false);
  const { graphExpanded, dashboardMainRef, toggleExpandedGraph } = useExpandedGraph();
  const [note,setNote] = useState("");
  const [moment,setMoment] = useState("");
  const [window,setWindow] = useState({start:0,end:100});
  const attempted = useRef("");
  const decisionPending = !!run.sequence && run.status === "review" && (run.missing.length > 0 || run.matches.length === run.setup.pots.length);
  const pauseKey = "calibration-traces-paused:"+run.id;
  const canStart = !!onAction && run.owner && run.workerVersion === 2 && run.status === "review";
  const autoToken = run.id+":"+(run.watch?.startedAt ?? 0);
  useEffect(()=>{
    // A paused or fully matched AutoPair run waits for a decision. Starting live readings would hide it.
    if (replaying || decisionPending) return;
    if (run.setup.mode!=="calibration" || run.watch?.paused || !canStart || busy || !onAction || attempted.current === autoToken || sessionStorage.getItem(pauseKey)) return;
    // An expired monitor can renew while the graph is open. A failed or intentionally stopped
    // monitor stays stopped until the operator asks to resume.
    if (run.watch && run.message !== "" && !run.message.startsWith("Live readings ended after") && attempted.current) return;
    attempted.current=autoToken;
    onAction("monitor");
  },[autoToken,canStart,busy,onAction,pauseKey,run.message,run.watch,run.setup.mode,decisionPending,replaying]);

  useEffect(()=>{
    if (replaying) return;
    let active=true, pending=false;
    const refresh=async()=>{
      if(pending) return;
      pending=true;
      try {
        const {data,error}=await supabase.functions.invoke<Graph>("rhee-discovery",{body:{action:"graph",id:run.id,projectId:run.projectId,deviceId:run.deviceId}});
        if(error) throw Error(await functionErrorMessage(error));
        if(!data || !Array.isArray(data.keys)) throw Error("Sensor history unavailable.");
        if(active){setGraph(data);setError("");}
      } catch(e){if(active)setError(e instanceof Error ? e.message : "Could not refresh readings.");}
      finally{pending=false;}
    };
    void refresh();
    const stop=scheduleVisiblePolling(refresh,15000);
    return ()=>{active=false;stop();};
  },[run.id,run.projectId,run.deviceId,replaying]);
  const matched=useMemo(()=>{
    const groups=new Map([...run.setup.pots,...(run.setup.existing ?? [])].map(p=>[p.pot,p.group]));
    return new Map(run.matches.map(m=>[m.sensorKey,{pot:m.pot,group:groups.get(m.pot) ?? ""}]));
  },[run.matches,run.setup.pots,run.setup.existing]);
  // Baseline: the last readings before this run's first opening, so one noisy first reading cannot shift a trace.
  const firstOpening=useMemo(()=>Math.min(Infinity,...(graph?.events ?? []).map(e=>e.at)),[graph]);
  const series=useMemo<ChartSeries[]>(()=> (graph?.keys ?? []).map(name=>{
    const seen = new Map<number,number>();
    const recorded = new Map<number,number>();
    // Only the fresh graph inventory can admit a key. Status polls publish new reads between history refreshes.
    const since=(graph?.asOf ?? 0)-86400000;
    for(const [at,value,calibrated] of [...(graph?.samples[name] ?? []), ...(run.watch?.samples?.[name] ?? [])]){
      if(at >= since && Number.isFinite(value) && value>0) {seen.set(at,value); if(replaying && Number.isFinite(calibrated)) recorded.set(at,calibrated);}
    }
    // The last trial's readings follow the same 24-hour limit; a run reopened days later must not stretch the graph back to them.
    for(const s of [...(run.trace?.before[name]??[]),...(run.trace?.after[name]??[])]) {
      const at=s.c??s.t;
      if(at >= since && s.raw!==undefined && Number.isFinite(s.raw) && s.raw>0) seen.set(at,s.raw);
    }
    const levels=[...seen].sort(([a],[b])=>a-b).flatMap(([timestampMs,count])=>{
      const value=raw ? count : recorded.has(timestampMs) ? recorded.get(timestampMs)! : graph?.coefficients.length ? graph.coefficients.reduceRight((v,c)=>v*count+c,0) : NaN;
      if(!Number.isFinite(value))return [];
      return [{timestampMs,value}];
    });
    const before=levels.filter(p=>p.timestampMs<firstOpening).slice(-3).map(p=>p.value).sort((a,b)=>a-b);
    const base=before.length ? before[Math.floor(before.length/2)] : levels[0]?.value ?? 0;
    const points=change ? levels.map(p=>({...p,value:p.value-base})) : levels;
    const pot=matched.get(name);
    const treatment=/drought/i.test(pot?.group ?? "") ? "drought" : /control/i.test(pot?.group ?? "") ? "control" : "unknown";
    return {name,kind:"sensor",potNumber:pot?.pot ?? 0,zone:0,treatment,plantGroup:"unknown",color:pot ? autoPairColor(run.setup.pots,pot.pot) : name===run.preview?.[0]?.key && run.pot ? autoPairColor(run.setup.pots,run.pot) : sensorColor(name),
      points,rawPointCount:points.length,
      // Field trials can take several rapid readings from one probe. The newest intervals
      // describe its current sweep better than the median across those earlier trials.
      expectedIntervalMs:observedCadenceMs(points.slice(-9)),invalidCount:0,duplicateCount:0,conflictingDuplicateCount:0};
  }),[graph,run.watch?.samples,run.trace,raw,change,matched,firstOpening,run.setup.pots,run.preview,run.pot,replaying]);
  // Before the first match every sensor is equal. After it, the rest step back.
  const leader=run.preview?.[0]?.key;
  const quietNames=useMemo(()=>matched.size || leader ? new Set(series.filter(s=>!matched.has(s.name)&&s.name!==leader).map(s=>s.name)) : undefined,[series,matched,leader]);
  const reporting=series.filter(s=>s.points.length);
  const activeSensor=selected && reporting.some(s=>s.name===selected) && !hidden.has(selected) ? selected : null;
  const visible=useMemo(()=>new Set(series.filter(s=>!hidden.has(s.name)).map(s=>s.name)),[series,hidden]);
  const boards=useMemo(()=>{
    const groups=new Map<string,ChartSeries[]>();
    for(const item of series) groups.set(boardOf(item.name),[...(groups.get(boardOf(item.name)) ?? []),item]);
    return [...groups].sort(([a],[b])=>a.localeCompare(b));
  },[series]);
  const marks=useMemo(()=>[
    ...(graph?.events ?? []).map(e=>({id:e.id,at:e.at,end:e.end,label:eventLabel(e),note:false,pot:e.pot,color:autoPairColor(run.setup.pots,e.pot)})),
    ...(run.setup.observations ?? []).filter(n=>n.t>=(graph?.asOf ?? 0)-86400000).map(n=>({id:"note-"+n.t,at:n.t,label:clock(n.t)+" · "+n.text,note:true,pot:undefined,color:undefined})),
  ].sort((a,b)=>a.at-b.at),[graph,run.setup.observations,run.setup.pots]);
  const bounds=useMemo(()=>{
    if(!graph) return null;
    if(graph.startAt!==undefined)return {startMs:graph.startAt,endMs:Math.max(graph.asOf,graph.startAt+60000)};
    const earliest=Math.min(...series.map(s=>s.points[0]?.timestampMs ?? Infinity),...marks.map(e=>e.at),graph.asOf-minutes);
    const latest=Math.max(graph.asOf,...series.map(s=>s.points.at(-1)?.timestampMs ?? 0));
    return {startMs:Math.max(graph.asOf-86400000,earliest-minutes),endMs:latest};
  },[graph,series,marks]);
  const domain=useMemo(()=>bounds && ({startMs:timeFromPercent(bounds,window.start),endMs:timeFromPercent(bounds,window.end)}),[bounds,window]);
  const measurement=useMemo(()=>({axis:change ? raw ? "Change in raw counts" : "Change in VWC (points)" : raw ? "Raw counts" : "VWC (%)", fromZero:change,unit:raw?"counts":change?"VWC points":"% VWC"}),[change,raw]);
  const selectedMark=marks.find(m=>m.id===moment);
  function zoomToEvent(id:string, at:number) {
    setMoment(id);
    if(!bounds) return;
    const span=bounds.endMs-bounds.startMs;
    setWindow({start:Math.max(0,100*(at-4*minutes-bounds.startMs)/span), end:Math.min(100,100*(at+12*minutes-bounds.startMs)/span)});
  }
  const canStop=!!onAction && (run.owner || run.canClose) && !!run.watch?.live;
  const view=mode;
  // The standard watering view reads pots and openings; the run's pots stand in for pairings until they exist.
  const wateringEvents=useMemo<HealthWateringEvent[]>(()=> (graph?.events ?? []).map(e=>({id:e.id,t:new Date(e.at).toISOString(),physicalPot:e.pot,pairing:"Pot "+e.pot,
    ...(e.end ? {valveOpenTimeMs:e.end-e.at} : {}),source:e.source})),[graph]);
  const wateringPots=useMemo<PairingRow[]>(()=>[...new Set([...run.setup.pots,...(run.setup.existing ?? [])].map(p=>p.pot).concat((graph?.events ?? []).map(e=>e.pot)))].sort((a,b)=>a-b)
    .map(pot=>({id:pot,name:"Pot "+pot,zone:Math.ceil(pot/25),pot_number:pot,source_sensor_id:0,sensor_key:"",source_valve_id:0,valve_key:"",wtc_percent_limit:0,valve_open_time_ms:0,measurement_interval_ms:0})),
    [run.setup.pots,run.setup.existing,graph]);
  const notes=marks.filter(m=>m.note);
  const shown=reporting.filter(s=>visible.has(s.name)).length;
  const panels=boards.map(([board,group])=>({id:board,label:board,targetLines:[],names:new Set(group.filter(s=>visible.has(s.name)).map(s=>s.name))}));
  const setGroup=(names:string[],show:boolean)=>setHidden(current=>{
    const next=new Set(current);
    for(const name of names){ if(show) next.delete(name); else next.add(name); }
    return next;
  });
  function exportReadings() {
    const rows=["sensor,time,"+(raw?"raw_counts":"vwc_percent")+(change?"_change":"")];
    for(const item of series) if(visible.has(item.name)) for(const point of item.points) rows.push(`${item.name},${new Date(point.timestampMs).toISOString()},${point.value}`);
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([rows.join("\n")+"\n"],{type:"text/csv;charset=utf-8"}));
    link.download=run.setup.name.replace(/[^\w-]+/g,"-")+"-readings.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  }
  const timeline=view==="overlay" ? marks : undefined;
  function showPot(pot:number) {
    const opening=marks.filter(m=>m.pot===pot).at(-1);
    const key=run.matches.find(m=>m.pot===pot)?.sensorKey;
    setSelected(key ?? null);
    if(opening) zoomToEvent(opening.id,opening.at);
  }
  return <section className="dt-trace-screen" aria-label="Calibration traces">
    <div className="px-exp-head"><div className="px-exp-head-row">
      <h1 className="px-title" id="experiment-builder-title">{run.setup.name}</h1>
      <div className="px-toolbar">
        <button type="button" className="px-button is-small" disabled={!shown} onClick={exportReadings}>Export</button>
        <DisclosureMenu className="px-menu px-more-actions">
          <summary>More</summary><div className="px-menu-panel" onClick={(event) => { if ((event.target as HTMLElement).closest("a,button")) event.currentTarget.closest("details")?.removeAttribute("open"); }}>
            <button type="button" onClick={()=>setRaw(!raw)}>{raw?"VWC %":"Raw counts"}</button>
            <button type="button" onClick={()=>setChange(!change)}>{change?"Level":"Change from baseline"}</button>
            {canStop && <button type="button" disabled={busy} onClick={()=>{sessionStorage.setItem(pauseKey,"1");onAction!("stop");}}>Stop live readings</button>}
            {!canStop && canStart && <button type="button" disabled={busy} onClick={()=>{sessionStorage.removeItem(pauseKey);attempted.current=autoToken;onAction!("monitor");}}>Resume live readings</button>}
            {menu}
            <button type="button" onClick={()=>{void navigator.clipboard?.writeText(location.href).then(()=>setCopied(true)).catch(()=>{});}}>{copied?"Link copied":"Copy link"}</button>
          </div>
        </DisclosureMenu>
      </div>
    </div></div>
    {playbackControls}
    {error && <div className="banner error" role="alert">{error}</div>}
    <div className="px-pots-tab"><div className="px-pot-chart" aria-label="Pot traces">
      <section ref={dashboardMainRef} className={`dashboard-main has-top-pots ${graphExpanded ? "is-expanded" : ""}`}>
        <section className={`chart-card ${view==="watering" ? "is-watering" : ""}`}>
          <ExperimentGraphToolbar mode={view} onMode={setMode} potsOpen={potsOpen} potCount={visible.size}
            onPots={() => setPotsOpen(!potsOpen)} groupCount={panels.length} split={split} onSplit={() => setSplit(!split)}
            expanded={graphExpanded} onExpand={toggleExpandedGraph} />
          <aside id="experiment-pots" aria-label="Pots" hidden={!potsOpen} className={`control-panel px-pots-panel ${potsOpen ? "is-open" : ""}`}>
            <div className="px-pots-body">
              <section className="px-trace-controls"><div className="px-trace-actions">
                <button type="button" className="px-button is-small" onClick={()=>setHidden(new Set())}>Show all</button>
                <button type="button" className="px-button is-small" onClick={()=>setHidden(new Set(series.map(s=>s.name)))}>Hide all</button>
                <SavedTraceViews scope={JSON.stringify(["calibration",run.projectId ?? "",run.id])} experiment={{}} names={series.map(s=>s.name)} visible={[...visible]} bounds={bounds} window={window}
                  onApply={(names,next)=>{const keep=new Set(names);setHidden(new Set(series.filter(s=>!keep.has(s.name)).map(s=>s.name)));setWindow(next);setSelected(null);}} />
              </div></section>
              {boards.map(([board,group])=>{
                const allVisible=group.every(s=>visible.has(s.name));
                return <section className="pot-group" key={board}>
                  <div className="pot-group-head"><h3>{board}</h3>
                    <button type="button" className={`group-toggle ${allVisible ? "is-on" : ""}`} aria-label={`${allVisible ? "Hide" : "Show"} all sensors on ${board}`}
                      onClick={()=>setGroup(group.map(s=>s.name),!allVisible)}><span /></button></div>
                  <div>{group.map(s=>{
                    const on=visible.has(s.name), latest=s.points.at(-1);
                    const reading=latest ? (raw?fixed(latest.value,1):vwcText(latest.value,2)+"%") : "—";
                    return <button key={s.name} type="button" className={`pot-toggle ${on ? "is-on" : ""} ${activeSensor===s.name ? "is-selected-pot" : ""}`} aria-pressed={on}
                      aria-label={`${s.name}, ${latest ? reading+" "+(raw?"counts":"VWC") : "no reading"}`} title={latest ? clock(latest.timestampMs) : "No reading"}
                      onClick={()=>{setGroup([s.name],!on);setSelected(on?null:s.name);}}>
                      <span className="color-dot" style={{background:s.color}} />
                      <span className="pot-reading"><b>{s.name.slice(board.length+1)}</b><strong>{reading}</strong></span>
                    </button>;
                  })}</div>
                </section>;
              })}
            </div>
          </aside>
          <AutoPairProgress run={run} sensors={series.length} sampled={reporting.length} busy={busy} onAction={replaying?replayDecision:onAction} onPot={showPot} onUse={onUse} />
          <section className="chart-panel-main" aria-label={view==="watering" ? "Watering activity" : "Sensor chart"}>
            {view==="watering" ? <>
              {bounds && <div className="chart-bottom-controls watering-time-controls"><TimeRangeControl bounds={bounds} value={window} onChange={setWindow} initialHours={6}/></div>}
              <ResearchWateringActivity events={wateringEvents} pairings={wateringPots} onSelectDetail={setDetail} windowOverride={domain ?? undefined}
                onZoom={zoom=>{ if(bounds){ const span=Math.max(1,bounds.endMs-bounds.startMs); setWindow({start:(zoom.startMs-bounds.startMs)/span*100,end:(zoom.endMs-bounds.startMs)/span*100}); } }} />
              <div className="dt-watering">
                {onAction && run.owner && run.watch?.live && <form className="dt-mark" onSubmit={e=>{e.preventDefault();if(note.trim()){onAction("mark",{text:note.trim()});setNote("");}}}>
                  <input aria-label="Note" placeholder="Note" value={note} maxLength={140} onChange={e=>setNote(e.target.value)}/><button className="px-button is-small" disabled={busy||!note.trim()}>Add note</button>
                </form>}
                {notes.length>0 && <ul className="dt-event-log">{notes.slice().reverse().map(m=><li key={m.id}>
                  <button type="button" onClick={()=>{zoomToEvent(m.id,m.at);setMode("overlay");}}>{m.label}</button>
                </li>)}</ul>}
              </div>
            </>
            : split && panels.length>1 ? <SplitTraceGraphs panels={panels} series={series} selectedName={activeSensor} onSelectSeries={setSelected} loading={!graph&&!error}
                xDomain={domain} describeTarget={describeNothing} measurement={measurement} timeline={timeline} onSelectMoment={setMoment} />
            : <SensorCanvasChart series={series} visibleNames={visible} selectedName={activeSensor} onSelectSeries={setSelected}
                viewMode="traces" xDomain={domain} loading={!graph&&!error} measurement={measurement} timeline={timeline} quietNames={quietNames} onSelectMoment={setMoment}/>}
          </section>
          {bounds && view!=="watering" && <div className="chart-bottom-controls">
            {selectedMark && <p className="dt-moment" role="status">{selectedMark.label}</p>}
            <TimeRangeControl bounds={bounds} value={window} onChange={setWindow} initialHours={6}/></div>}
        </section>
      </section>
    </div></div>
    <HealthSelectedDetailDrawer detail={detail} onClose={()=>setDetail(null)} />
  </section>;
}
