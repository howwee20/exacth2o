import { useEffect, useMemo, useRef, useState } from "react";
import { SensorCanvasChart } from "./charts/SensorCanvasChart";
import { TimeRangeControl } from "./charts/TimeRangeControl";
import { observedCadenceMs } from "./seriesStatistics";
import { timeFromPercent } from "./charts/chartGeometry";
import type { ChartSeries } from "./portalTypes";
import type { DiscoveryRun } from "./RheeDiscovery";
import { scheduleVisiblePolling } from "./visiblePolling";
import { functionErrorMessage } from "./portalFormat";
import { supabase } from "./supabase";

type Samples = Record<string, [number, number, number][]>;
export type LiveWatch = {
  live: boolean; paused?: boolean; startedAt: number; until: number; sweeps: number; sweepMs?: number; cursor: number;
  probing: number; scheduled: number; reporting: number; keys?: string[]; coefficients?: number[];
  samples?: Samples; quiet?: Record<string,string>;
};
export type Observation = { t: number; by: string; text: string };
type Event = { id:string; pot:number; at:number; end?:number; source:string };
type Graph = { asOf:number; keys:string[]; coefficients:number[]; samples:Samples; events:Event[] };
const clock = (ms:number) => new Date(ms).toLocaleTimeString([], {hour:"numeric",minute:"2-digit",second:"2-digit"});
const ranges = [{label:"24h history",hours:null},{label:"6h",hours:6},{label:"1h",hours:1},{label:"15m",hours:0.25}];
const minutes = 60000;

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

export function LiveSensorTraces({run,busy,onAction}:{run:DiscoveryRun;busy:boolean;onAction?:(action:string,extra?:Record<string,unknown>)=>void}) {
  const [graph,setGraph] = useState<Graph|null>(null);
  const [error,setError] = useState("");
  const [raw,setRaw] = useState(false);
  const [change,setChange] = useState(false);
  const [selected,setSelected] = useState<string|null>(null);
  const [solo,setSolo] = useState(false);
  const [note,setNote] = useState("");
  const [moment,setMoment] = useState("");
  const [window,setWindow] = useState({start:0,end:100});
  const attempted = useRef("");
  const pauseKey = "calibration-traces-paused:"+run.id;
  const canStart = !!onAction && run.owner && run.workerVersion === 2 && run.status === "review";
  const autoToken = run.id+":"+(run.watch?.startedAt ?? 0);
  useEffect(()=>{
    if (run.setup.mode!=="calibration" || run.watch?.paused || !canStart || busy || !onAction || attempted.current === autoToken || sessionStorage.getItem(pauseKey)) return;
    // An expired monitor can renew while the graph is open. A failed or intentionally stopped
    // monitor stays stopped until the operator asks to resume.
    if (run.watch && run.message !== "" && !run.message.startsWith("Live readings ended after") && attempted.current) return;
    attempted.current=autoToken;
    onAction("monitor");
  },[autoToken,canStart,busy,onAction,pauseKey,run.message,run.watch,run.setup.mode]);

  useEffect(()=>{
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
  },[run.id,run.projectId,run.deviceId]);
  const series=useMemo<ChartSeries[]>(()=> (graph?.keys ?? []).map(name=>{
    const seen = new Map<number,number>();
    // Only the fresh graph inventory can admit a key. Status polls publish new reads between history refreshes.
    for(const [at,value] of [...(graph?.samples[name] ?? []), ...(run.watch?.samples?.[name] ?? [])]){
      if(at >= (graph?.asOf ?? 0)-86400000 && Number.isFinite(value) && value>0) seen.set(at,value);
    }
    let first:number|undefined;
    const points=[...seen].sort(([a],[b])=>a-b).flatMap(([timestampMs,count])=>{
      const value=raw ? count : graph?.coefficients.length ? graph.coefficients.reduceRight((v,c)=>v*count+c,0) : NaN;
      if(!Number.isFinite(value))return [];
      first ??= value;
      return [{timestampMs,value:change ? value-first : value}];
    });
    return {name,kind:"sensor",potNumber:0,zone:0,treatment:"unknown",plantGroup:"unknown",color:sensorColor(name),
      points,rawPointCount:points.length,
      // Field trials can take several rapid readings from one probe. The newest intervals
      // describe its current sweep better than the median across those earlier trials.
      expectedIntervalMs:observedCadenceMs(points.slice(-9)),invalidCount:0,duplicateCount:0,conflictingDuplicateCount:0};
  }),[graph,run.watch?.samples,raw,change]);
  const reporting=series.filter(s=>s.points.length);
  const activeSensor=selected && reporting.some(s=>s.name===selected) ? selected : null;
  const visible=useMemo(()=>new Set(series.filter(s=>!solo || !activeSensor || s.name===activeSensor).map(s=>s.name)),[series,solo,activeSensor]);
  const marks=useMemo(()=>[
    ...(graph?.events ?? []).map(e=>({id:e.id,at:e.at,end:e.end,label:eventLabel(e),note:false})),
    ...(run.setup.observations ?? []).filter(n=>n.t>=(graph?.asOf ?? 0)-86400000).map(n=>({id:"note-"+n.t,at:n.t,label:clock(n.t)+" · "+n.text,note:true})),
  ].sort((a,b)=>a.at-b.at),[graph,run.setup.observations]);
  const bounds=useMemo(()=>{
    if(!graph) return null;
    const earliest=Math.min(...series.map(s=>s.points[0]?.timestampMs ?? Infinity),...marks.map(e=>e.at),graph.asOf-minutes);
    const latest=Math.max(graph.asOf,...series.map(s=>s.points.at(-1)?.timestampMs ?? 0));
    return {startMs:Math.max(graph.asOf-86400000,earliest-minutes),endMs:latest};
  },[graph,series,marks]);
  const domain=useMemo(()=>bounds && ({startMs:timeFromPercent(bounds,window.start),endMs:timeFromPercent(bounds,window.end)}),[bounds,window]);
  const measurement=useMemo(()=>({axis:(change?"Change in ":"")+(raw?"raw counts":"VWC (%)"),unit:raw?"counts":change?"VWC points":"% VWC"}),[change,raw]);
  const live=run.watch?.live || (run.status==="running" && ["baseline","observe","soak","pulse","receipt"].includes(run.phase));
  const last=Math.max(0,...reporting.map(s=>s.points.at(-1)!.timestampMs));
  const selectedMark=marks.find(m=>m.id===moment);
  const latestWater=graph?.events.at(-1);
  function zoomToEvent(id:string, at:number) {
    setMoment(id);
    if(!bounds) return;
    const span=bounds.endMs-bounds.startMs;
    setWindow({start:Math.max(0,100*(at-4*minutes-bounds.startMs)/span), end:Math.min(100,100*(at+12*minutes-bounds.startMs)/span)});
  }
  const recent=reporting.filter(s=>(s.points.at(-1)?.timestampMs ?? 0)>=(graph?.asOf ?? 0)-15*minutes).length;
  return <section className="dt-trace-screen" aria-label="Calibration traces">
    <div className="dt-heading"><div><h3>Traces</h3><p>Sensors outside active experiments</p></div>
      <span className={live&&!error?"dt-live":"dt-live-ended"}>{error?"Refresh delayed":live?"Live":"Readings paused"}</span></div>
    {graph && <p className="dt-status">{recent} of {series.length} read in the last 15 min{last ? " · Latest "+clock(last) : ""}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="dt-live-controls"><div className="dt-units" aria-label="Measurement">
      <button type="button" aria-pressed={!raw} onClick={()=>setRaw(false)}>VWC %</button><button type="button" aria-pressed={raw} onClick={()=>setRaw(true)}>Raw counts</button>
    </div><div className="dt-units" aria-label="Display">
      <button type="button" aria-pressed={!change} onClick={()=>setChange(false)}>Level</button><button type="button" aria-pressed={change} onClick={()=>setChange(true)}>Change since first reading</button>
    </div></div>
    <div className="chart-card"><SensorCanvasChart series={series} visibleNames={visible} selectedName={activeSensor} onSelectSeries={setSelected}
      viewMode="traces" xDomain={domain} loading={!graph&&!error} measurement={measurement} minHeight={280} timeline={marks} onSelectMoment={setMoment}/>
      {bounds && <div className="chart-bottom-controls"><TimeRangeControl bounds={bounds} value={window} onChange={setWindow} presets={ranges} initialHours={1}/></div>}
    </div>
    <div className="dt-trace-key"><span><i/> Watering</span>{marks.some(m=>m.note)&&<span><i className="is-note"/> Field note</span>}
      {selectedMark ? <strong role="status">{selectedMark.label}</strong> : latestWater &&
        <button type="button" onClick={()=>zoomToEvent(latestWater.id,latestWater.at)}>Last watering · Pot {latestWater.pot} · {clock(latestWater.at)}</button>}</div>
    <label className="dt-picker">Sensor <select aria-label="Sensor" value={activeSensor ?? ""} onChange={e=>{setSelected(e.target.value||null);setSolo(!!e.target.value);}}>
      <option value="">All sensors</option>{reporting.map(s=><option key={s.name}>{s.name}</option>)}</select></label>
    {activeSensor && <button type="button" onClick={()=>{setSelected(null);setSolo(false);}}>Show all sensors</button>}
    <details><summary>Sensor legend · {reporting.length} with readings</summary><div className="dt-sensor-legend">{series.map(s=>
      <button key={s.name} type="button" disabled={!s.points.length} aria-pressed={activeSensor===s.name} onClick={()=>{setSelected(s.name);setSolo(true);}}>
        <i style={{background:s.color}}/>{s.name}<small>{s.points.length ? s.points.at(-1)!.value.toFixed(raw?1:2)+" "+measurement.unit : "No readings"}</small>
      </button>)}</div></details>
    <details><summary>Watering and field notes · {marks.length}</summary><ul className="dt-event-log">{marks.slice().reverse().map(m=><li key={m.id}>
      <button type="button" onClick={()=>zoomToEvent(m.id,m.at)}>{m.label}</button>
    </li>)}</ul>
    {onAction && run.owner && run.watch?.live && <form className="dt-mark" onSubmit={e=>{e.preventDefault();if(note.trim()){onAction("mark",{text:note.trim()});setNote("");}}}>
      <label>Note what you just did<input value={note} maxLength={140} onChange={e=>setNote(e.target.value)}/></label><button disabled={busy||!note.trim()}>Mark now</button>
    </form>}</details>
    {onAction && (run.owner || run.canClose) && run.watch?.live && <button type="button" className="dt-stop" disabled={busy} onClick={()=>{sessionStorage.setItem(pauseKey,"1");onAction("stop");}}>Stop live readings</button>}
    {canStart && <button type="button" disabled={busy} onClick={()=>{sessionStorage.removeItem(pauseKey);attempted.current=autoToken;onAction!("monitor");}}>Resume live readings</button>}
  </section>;
}
