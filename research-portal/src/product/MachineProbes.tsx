import { useEffect, useMemo, useState } from "react";
import { SensorCanvasChart } from "../charts/SensorCanvasChart";
import { formatAge } from "../measurementFreshness";
import { usePageClock } from "../pageClock";
import { vwcText } from "../readingQuality";
import type { ChartSeries, DeviceConfigState, LoadState } from "../portalTypes";
import { scheduleVisiblePolling } from "../visiblePolling";
import { loadWalkerLiveSnapshot } from "../walkerObservationClient";
import type { WalkerLiveSnapshot } from "../walkerObservation";
import { loadWalkerExperiments } from "../walkerExperimentClient";
import type { WalkerPortalExperiment } from "../walkerExperiments";
import { walkerChartSeries } from "../walker/WalkerExperimentView";
import type { PortalExperiment } from "../experimentRegistry";
import { PortalHomeButton } from "./PortalHomeButton";
import { probeStatus, standardProbeData, type ProbeRow } from "./machineProbeData";
import "./machine-probes.css";
import {mergeProbeHistory,useMachineProbeHistory} from "./machineProbeHistory";
import {walkerProjectId,walkerDeviceId} from "../walkerObservation";

// Machine charts must include the full range of the installation's calibration.
const machineAxes={raw:{axis:"Raw counts",unit:"counts"},vwc:{axis:"VWC (%)",unit:"%"}};
export function MachineProbePanel({name,series:original,rows:roster,project,device,loading,error,history=false,missing=[],onBack}:{name:string;project:string;device:string;series:ChartSeries[];rows:ProbeRow[];loading:boolean;error:string|null;history?:boolean;missing?:number[];onBack:()=>void}){
 const now=usePageClock(),[filter,setFilter]=useState(()=>new URLSearchParams(location.search).get("show")==="unpaired"?"unpaired":"all"),[search,setSearch]=useState(""),[hours,setHours]=useState(6),[selected,select]=useState<string|null>(null);
 const [raw,setRaw]=useState(false), independent=useMachineProbeHistory(project,device,hours);
 const {rows,series}=useMemo(()=>mergeProbeHistory(original,roster,independent?.items??[],raw),[original,roster,independent,raw]);
 const ordered=useMemo(()=>[...rows].sort((a,b)=>(a.pot??Infinity)-(b.pot??Infinity)||a.key.localeCompare(b.key)),[rows]);
 const current=ordered.filter(r=>probeStatus(r,now,history)==="Reporting").length;
 const visible=ordered.filter(r=>(filter==="all"||(filter==="unpaired"?r.paired===false:filter==="paired"?r.paired===true:(filter==="up")===(probeStatus(r,now,history)==="Reporting"))) && (r.label+" "+r.key+" "+r.studies.join(" ")).toLowerCase().includes(search.toLowerCase().trim()));
 const names=new Set(visible.map(r=>r.seriesName));
 const asOf=history ? Math.max(0,...rows.map(r=>Date.parse(r.at??"")).filter(Number.isFinite)) || now : now;
 return <section className="px-page machine-probes"><PortalHomeButton onClick={onBack}/>
   <header><div className="mp-machine">{name}</div><h1>All probe traces</h1><p>Includes unassigned probes and probes in active experiments.</p></header>
   {(error||independent?.error)&&<p className="banner error" role="alert">{error||"Unpaired readings could not be refreshed."}</p>}
   {loading&&!rows.length?<p role="status">Loading probe readings…</p>:null}
   {history&&<p role="status">Showing saved measurements. Current reporting status is unavailable.</p>}
   {rows.length>0&&<div className="mp-totals" aria-label="Probe counts"><strong>{rows.length}<span>Known probes</span></strong>{rows.some(r=>r.paired!==undefined)&&<><strong>{rows.filter(r=>r.paired).length}<span>Paired</span></strong><strong>{rows.filter(r=>r.paired===false).length}<span>Unpaired</span></strong></>}<strong>{history?"—":current}<span>Reporting</span></strong><strong>{history?"—":rows.length-current}<span>Without a current reading</span></strong></div>}
   {!loading&&!error&&!rows.length&&<p>No probe inventory or readings have been received for this machine.</p>}
   {rows.length>0&&<><div className="mp-controls">
     <label>Show<select aria-label="Probe status filter" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All probes</option>{rows.some(r=>r.paired!==undefined)&&<><option value="paired">Paired</option><option value="unpaired">Unpaired</option></>}<option disabled={history} value="up">Reporting</option><option disabled={history} value="quiet">Without a current reading</option></select></label>
     <label>Find a probe<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Pot, sensor ID or study"/></label>
     {rows.some(r=>r.raw!=null)&&<label>Measurement<select aria-label="Measurement" value={raw?"raw":"vwc"} onChange={e=>setRaw(e.target.value==="raw")}><option value="vwc">VWC (%)</option><option value="raw">Raw counts</option></select></label>}
     <label>Chart window<select value={hours} onChange={e=>setHours(Number(e.target.value))}>{[1,6,24,72].map(h=><option key={h} value={h}>{h} {h===1?"hour":"hours"}</option>)}</select></label>
   </div>
   <div className="mp-graph" aria-label="Moisture traces"><SensorCanvasChart measurement={raw?machineAxes.raw:machineAxes.vwc} series={series} visibleNames={names} selectedName={selected&&names.has(selected)?selected:null} onSelectSeries={select} viewMode="traces" loading={loading&&!rows.length} xDomain={{startMs:asOf-hours*3600000,endMs:asOf}} /></div>
   <p>{visible.length} of {rows.length} probes shown. Status uses the time the probe was measured. VWC is the recorded moisture percentage.</p>
   {missing.length>0&&<p><strong>No probe assigned to position{missing.length===1?"":"s"} </strong>{missing.join(", ")}.</p>}
   <div className="mp-scroll"><table><caption>Probe status and latest measurements</caption><thead><tr>{["Pot / probe","Sensor ID","Status","Last measured",raw?"Raw counts":"VWC","Active study"].map(x=><th key={x} scope="col">{x}</th>)}</tr></thead>
   <tbody>{visible.map(r=>{const state=probeStatus(r,now,history);return <tr key={r.seriesName} className={r.seriesName===selected?"mp-picked":""}><th scope="row"><button type="button" onClick={()=>select(selected===r.seriesName?null:r.seriesName)} aria-pressed={r.seriesName===selected}>{r.label}</button></th><td><code>{r.key}</code></td><td><span className={state==="Reporting"?"mp-up":"mp-quiet"}>{state}</span>{r.outcome&&r.outcome!=="ok"&&r.outcome!=="reading"&&<small title={r.attempted??undefined}> · Last attempt failed</small>}</td><td>{r.at?<time dateTime={r.at} title={new Date(r.at).toLocaleString()}>{formatAge(now-Date.parse(r.at))}</time>:"—"}</td><td title={r.curve??undefined}>{raw?r.raw??"—":r.value!=null&&Number.isFinite(r.value)?vwcText(r.value)+"%":r.raw!=null?"No soil curve":"—"}</td><td>{r.studies.join(", ")||"—"}</td></tr>})}</tbody></table></div>{!visible.length&&<p>No probes match this filter.</p>}</>}
 </section>;
}

export function WalkerProbeView({onBack}:{onBack:()=>void}){
 const [snapshot,setSnapshot]=useState<WalkerLiveSnapshot|null>(null),[studies,setStudies]=useState<WalkerPortalExperiment[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState<string|null>(null);
 useEffect(()=>{let active=true,busy=false;const load=async()=>{if(busy)return;busy=true;try{
  const [s,e]=await Promise.allSettled([loadWalkerLiveSnapshot(),loadWalkerExperiments()]);if(!active)return;
  if(s.status==="rejected")throw new Error("Walker readings could not be refreshed.");
  setSnapshot(s.value);if(e.status==="fulfilled")setStudies(e.value);setError(e.status==="rejected"?"Study names could not be refreshed.":null);
 }catch{if(active)setError("Walker readings could not be refreshed.")}finally{busy=false;if(active)setLoading(false)}};
 void load();const stop=scheduleVisiblePolling(load,60000);return()=>{active=false;stop()};},[]);
 const series=useMemo(()=>snapshot?walkerChartSeries(snapshot):[],[snapshot]);
 const rows=useMemo(()=>snapshot?.sensors.map(s=>({paired:s.position_number!=null,key:s.sensor_key,seriesName:"walker-sensor-"+s.source_sensor_id,label:s.position_number!=null?"Pot "+s.position_number:s.display_label,pot:s.position_number,at:s.latest_reading_at,value:s.latest_calibrated_value,interval:null,studies:studies.filter(x=>(x.status??"active")==="active"&&x.sensor_ids.includes(s.source_sensor_id)).map(x=>x.name)}))??[],[snapshot,studies]);
 return <MachineProbePanel project={walkerProjectId} device={walkerDeviceId} name="Walker Pi" {...{series,rows,loading,error,onBack}} missing={snapshot?.missing_numeric_positions}/>;
}
export function StandardProbeView({name,project,device,data,config,studies,loading,error,onBack}:{name:string;project:string;device:string;data:LoadState;config:DeviceConfigState|null;studies:PortalExperiment[];loading:boolean;error:string|null;onBack:()=>void}){
 const {series,rows}=useMemo(()=>standardProbeData(data,config,studies),[data,config,studies]);
 return <MachineProbePanel {...{name,project,device,series,rows,loading,error,onBack}} history={data.effectiveMode==="snapshot"&&data.readings.length>0}/>;
}
