import { useEffect, useState } from "react";
import { TimeSeriesChart, type ChartLine } from "./product/TimeSeriesChart";
import { supabase } from "./supabase";
import { functionErrorMessage } from "./portalFormat";
import type { DiscoveryRun } from "./RheeDiscovery";
import "./discovery-traces.css";

// t is when the server received the reading; c is the controller's capture time (newer runs only).
type Sample = { t: number; c?: number; raw?: number; v: number };
type Series = Record<string, Sample[]>;
type ReadNote = { state: string; t: number; detail?: string; last?: number };
export type DiscoveryTrace = {
  pot: number; seconds: number; command: string; before: Series; after: Series;
  queuedAt: number; openedAt?: number; acknowledgedAt?: number;
  comparisonPasses?: number; eligible?: string[]; reads?: Record<string, ReadNote>;
};
type BoardCoverage = { board: string; eligible: number; attempted: number; responding: number; baseline: number; post: number;
  reasons: Record<string, number>; accepted?: { board: string; by: string; at: number; silent: number } };
export type DiscoveryCoverage = { recorded: boolean; eligible: number; attempted: number; responding: number; baseline: number; post: number;
  boards: BoardCoverage[]; blind: string[]; short: string[]; summary: string };
const reasonText: Record<string, string> = { silent: "no answer", busy: "reader busy", timeout: "timed out", identity: "identity mismatch",
  invalid: "invalid frame", unreachable: "controller unreachable", fault: "read error", "not read": "not read", "not recorded": "reason not recorded" };
const boardOf = (key: string) => key.slice(0, key.lastIndexOf(":"));
type Unit = "raw" | "v";
const palette = ["#087451", "#3669ae", "#aa6415", "#855aaa", "#487680", "#a74868"];
const fmt = (v: number, unit: Unit) => v.toLocaleString(undefined, { maximumFractionDigits: unit === "raw" ? 2 : 4 });
const signed = (v: number, unit: Unit) => (v > 0 ? "+" : "") + fmt(v, unit);
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], {hour: "numeric", minute: "2-digit", second: "2-digit"});
const address = (key: string) => key.slice(key.lastIndexOf(":") + 1);
function median(values: number[]) {
  const s = [...values].sort((a,b) => a-b);
  return s.length ? (s[Math.floor((s.length-1)/2)] + s[Math.floor(s.length/2)]) / 2 : undefined;
}
function points(samples: Sample[], unit: Unit) {
  return samples.flatMap(s => {
    const value = s[unit];
    return typeof value === "number" && Number.isFinite(value) ? [{timestampMs:s.c??s.t, value}] : [];
  });
}
// What was actually measured after the valve opened: how many readings, how soon, how often.
function sampling(trace: DiscoveryTrace, marker: number) {
  const firsts: number[] = [], gaps: number[] = []; let most = 0, captured = 0, total = 0;
  for (const list of [...Object.values(trace.before), ...Object.values(trace.after)]) for (const s of list) { total++; if (s.c) captured++; }
  for (const list of Object.values(trace.after)) {
    if (!list.length) continue;
    most = Math.max(most, list.length);
    if (marker) firsts.push(((list[0].c ?? list[0].t) - marker) / 1000);
    for (let i = 1; i < list.length; i++) gaps.push(((list[i].c ?? list[i].t) - (list[i-1].c ?? list[i-1].t)) / 1000);
  }
  const every = median(gaps);
  return { most, total, captured, first: firsts.length ? [Math.min(...firsts), Math.max(...firsts)] : null, every };
}
function Spark({values, extent}:{values:number[]; extent:number}) {
  const x = (i:number) => 4 + 72*i/Math.max(1,values.length-1);
  const y = (v:number) => 13 - v/extent*10;
  return <svg className="dt-spark" viewBox="0 0 80 26" aria-hidden="true">
    <path d="M2 13H78" stroke="#d7dfdb" strokeDasharray="2 3"/>
    <polyline fill="none" stroke="currentColor" strokeWidth="1.7" points={values.map((v,i)=>x(i)+","+y(v)).join(" ")}/>
    {values.map((v,i)=><circle key={i} cx={x(i)} cy={y(v)} r="1.7" fill="currentColor"/>)}
  </svg>;
}
function ResponsePlot({trace,match,live,coverage}:{trace:DiscoveryTrace;match?:string;live:boolean;coverage?:DiscoveryCoverage|null}) {
  const [unit,setUnit]=useState<Unit>(trace.comparisonPasses ? "v" : "raw");
  const [focus,setFocus]=useState("");
  const rows=Array.from(new Set([...Object.keys(trace.before),...Object.keys(trace.after)])).flatMap(key=>{
    const pre=points(trace.before[key]??[],unit), post=points(trace.after[key]??[],unit);
    const base=median(pre.map(s=>s.value));
    if(base===undefined)return [];
    const postMedian=median(post.slice(-3).map(s=>s.value));
    const all=[...pre,...post].sort((a,b)=>a.timestampMs-b.timestampMs);
    return [{key,base,postCount:post.length,delta:postMedian===undefined?undefined:postMedian-base,
      latest:all[all.length-1],points:all.map(p=>({...p,value:p.value-base}))}];
  }).sort((a,b)=>Number(b.key===match)-Number(a.key===match) || (b.delta??-Infinity)-(a.delta??-Infinity) || a.key.localeCompare(b.key));
  const selected=rows.find(r=>r.key===focus);
  const plotted=selected?[selected]:rows.slice(0,4);
  const lines:ChartLine[]=plotted.map((r,i)=>({id:r.key,label:r.key,color:palette[i],segments:[r.points]}));
  const marker=trace.openedAt || trace.queuedAt;
  const times=rows.flatMap(r=>r.points.map(p=>p.timestampMs));
  if(marker)times.push(marker,marker+trace.seconds*1000);
  const lo=times.length?Math.min(...times):0, hi=times.length?Math.max(...times):0;
  const pad=Math.max(1000,(hi-lo)*.025);
  const ys=plotted.flatMap(r=>r.points.map(p=>p.value));
  const low=Math.min(0,...ys), high=Math.max(0,...ys);
  const yPad=Math.max((high-low)*.12,unit==="raw"?.05:.001);
  const extent=Math.max(yPad,...rows.flatMap(r=>r.points.map(p=>Math.abs(p.value))));
  const hasPost=rows.some(r=>r.postCount>0);
  const seen=sampling(trace,marker);
  const answered=new Set(rows.map(r=>r.key));
  const gaps=(coverage?.boards??[]).filter(b=>b.responding<b.eligible);
  return <>
    <section className="dt-card">
      <div className="dt-heading"><div><h4>Sensor response</h4><p>Change from each sensor’s median baseline</p></div>
        <div className="dt-units" aria-label="Graph units">{(["raw","v"] as const).map(u=><button type="button" key={u} aria-pressed={unit===u} onClick={()=>setUnit(u)}>{u==="raw"?"Raw counts":"VWC points"}</button>)}</div>
      </div>
      <label className="dt-picker">Show <select value={selected?.key??""} onChange={e=>setFocus(e.target.value)}>
        <option value="">{hasPost?"Leading responses":"Baseline traces"} (up to 4)</option>
        {rows.map(r=><option key={r.key} value={r.key}>{r.key}{r.key===match?" · Matched":""}</option>)}
      </select></label>
      {rows.length ? <TimeSeriesChart showSamples lines={lines} domain={{startMs:lo-pad,endMs:hi+pad}} yDomain={[low-yPad,high+yPad]} height={216}
        targets={[{value:0,label:"Baseline",color:"#87948b"}]} ticks={marker?[{timestampMs:marker}]:[]}
        shades={marker?[{startMs:marker,endMs:marker+trace.seconds*1000,label:"Pulse"}]:[]}
        ariaLabel={`Pot ${trace.pot} sensor change in ${unit==="raw"?"raw counts":"VWC points"}`}
        readout={t=>({title:clock(t),rows:plotted.map(r=>{
          const p=r.points.reduce((a,b)=>Math.abs(a.timestampMs-t)<=Math.abs(b.timestampMs-t)?a:b);
          return {label:r.key,value:signed(p.value,unit)+" · "+clock(p.timestampMs)};
        })})}/> : <p className="dt-empty">Waiting for the first baseline reading.</p>}
      <div className="dt-legend">{plotted.map((r,i)=><span key={r.key}><i style={{background:palette[i]}}/>{r.key}{r.key===match?" · Matched":""}</span>)}</div>
      {!!marker&&<p className="dt-pulse">{trace.openedAt?<>Valve opened {clock(trace.openedAt)} (controller){trace.queuedAt?<> · requested {clock(trace.queuedAt)}</>:null}</>:<>Pulse requested {clock(marker)} · opening not reported</>} · nominal {trace.seconds} s · close time not reported</p>}
      {seen.most>0&&<p className="dt-pulse dt-sampling">{seen.most} reading{seen.most>1?"s":""} per probe after the pulse{seen.first?<> · first {Math.round(seen.first[0])}–{Math.round(seen.first[1])} s after opening</>:null}{seen.every?<> · about every {Math.round(seen.every)} s</>:null}. Lines between dots are not measurements.</p>}
      {seen.total>0&&<p className="dt-pulse dt-sampling">{seen.captured===seen.total?"Times are controller capture times.":seen.captured?"Some times are server receipt times; capture time was not recorded for those readings.":"Times are when the server received each reading. Capture time was not recorded for this run."}</p>}
    </section>
    <section className="dt-card"><div className="dt-heading"><div><h4>Probe readings</h4><p>{coverage?`${coverage.responding} of ${coverage.eligible} responding`:`${rows.length} responding`} · {unit==="raw"?"Raw counts":"VWC %"}</p></div>
      {live&&<span className="dt-live">Live</span>}</div>
      <div className="dt-readings">
        <div className="dt-row dt-columns"><span>Sensor</span><span>Baseline</span><span>Latest</span><span title="Median of the latest three post-pulse readings minus baseline">Median rise</span><span>Trace</span></div>
        {rows.map(r=><button type="button" className="dt-row" key={r.key} aria-pressed={selected?.key===r.key} title={'Show '+r.key+' on the graph'} onClick={()=>setFocus(focus===r.key?"":r.key)}>
          <span className="dt-identity"><b>{address(r.key)}</b><small>{r.key.slice(0,r.key.lastIndexOf(":"))}{r.key===match?" · Matched":""}</small></span>
          <span>{fmt(r.base,unit)}</span><span>{fmt(r.latest.value,unit)}</span><strong>{r.delta===undefined?"—":signed(r.delta,unit)}</strong>
          <Spark values={r.points.map(p=>p.value)} extent={extent}/></button>)}
      </div>
      {gaps.map(b=>{
        const missing=(trace.eligible??[]).filter(k=>boardOf(k)===b.board&&!answered.has(k)).map(address);
        const why=Object.entries(b.reasons).map(([state,n])=>`${n} ${reasonText[state]??state}`).join(" · ");
        return <div className="dt-silent" data-blind={b.responding===0} key={b.board}>
          <b>{b.board} · {b.responding} of {b.eligible} answered{b.accepted?" · confirmed unused":""}</b>
          <span>{b.responding===0?"No probe on this board returned a reading. ":""}{why}{b.responding===0&&!b.accepted?" · occupancy unknown":""}</span>
          {missing.length>0&&<small>No reading from {missing.join(" ")}</small>}
        </div>;
      })}
    </section>
  </>;
}
export function DiscoveryTraces({run,busy,onSingle,onCoverage}:{run:DiscoveryRun;busy:boolean;onSingle?:(pot:number)=>void;onCoverage?:(board:string)=>void}) {
  const [confirm,setConfirm]=useState<number|null>(null);
  const [confirmBoard,setConfirmBoard]=useState("");
  const [picked,setPicked]=useState<number|null>(null);
  const pot=picked??run.pot??run.lastPot??run.setup.pots[0]?.pot;
  const current=run.trace?.pot===pot?run.trace:null;
  const [saved,setSaved]=useState<{pot:number;trace:DiscoveryTrace|null;coverage?:DiscoveryCoverage|null;error?:string}|null>(null);
  const hasCurrent=!!current;
  useEffect(()=>{
    if(!pot||hasCurrent)return;
    let active=true;
    void (async()=>{
      const {data,error}=await supabase.functions.invoke<{trace:DiscoveryTrace|null;coverage?:DiscoveryCoverage|null}>("rhee-discovery",{body:{action:"trace",id:run.id,pot,projectId:run.projectId,deviceId:run.deviceId}});
      const problem=error?await functionErrorMessage(error):undefined;
      if(active)setSaved({pot,trace:data?.trace??null,coverage:data?.coverage??null,error:problem});
    })().catch(()=>{if(active)setSaved({pot,trace:null,error:"Could not load the saved readings."})});
    return ()=>{active=false};
  },[run.id,run.projectId,run.deviceId,pot,hasCurrent,run.status]);
  const trace=current??(saved?.pot===pot?saved.trace:null);
  const match=run.matches.find(m=>m.pot===pot);
  const evidence=run.evidence?.[pot];
  const active=run.status==="running"&&run.pot===pot;
  const phase=active?run.phase:"";
  const step=active?({baseline:0,pulse:1,receipt:1,soak:2,observe:2}[phase]??0):match||evidence?3:-1;
  const state=match?"Matched":active?"In progress":evidence?"Unresolved":trace?.queuedAt?"Stopped":"Pending";
  // Coverage belongs to the readings on screen: the live run for its current pot, the saved trace otherwise.
  const coverage=current?run.coverage??null:saved?.pot===pot?saved.coverage??null:null;
  const blind=(coverage?.boards??[]).filter(b=>coverage!.blind.includes(b.board));
  return <div className="dt-workspace">
    {run.matches.length>0&&<div className="dt-matches"><strong>Matched probes</strong>{run.matches.map(m=><button type="button" key={m.pot} onClick={()=>setPicked(m.pot)}>Pot {m.pot} · {m.sensorKey} · {signed(m.delta,"v")} VWC points{run.continuation?.field.some(f=>f.pot===m.pot)?" · field confirmed":""}</button>)}</div>}
    <nav className="dt-pots" aria-label="Calibration pots">{run.setup.pots.map(p=>{
      const matched=run.matches.some(m=>m.pot===p.pot);
      const running=run.status==="running"&&run.pot===p.pot;
      const result=matched?"matched":running?"running":run.evidence?.[p.pot]?"unresolved":"pending";
      return <button type="button" key={p.pot} aria-label={`Pot ${p.pot}, ${result}`} aria-pressed={p.pot===pot} className={'dt-pot '+result} onClick={()=>{setPicked(p.pot);setConfirm(null)}}><i/>{p.pot}</button>;
    })}</nav>
    <div className="dt-pot-title"><h3>Pot {pot}</h3><span>{match?state+" · "+match.sensorKey:state}</span>
      {picked!==null&&run.status==="running"&&<button type="button" onClick={()=>setPicked(null)}>Follow active pot</button>}</div>
    <ol className="dt-pipeline" aria-label="Pairing stages">{["Baseline","Valve pulse","Watch rise","Match"].map((v,i)=><li key={v} data-state={i===step?"current":i<step?"done":"waiting"} aria-current={i===step?"step":undefined}><i/>{v}</li>)}</ol>
    {coverage?<p className="dt-coverage" data-gap={blind.length>0} role={blind.length?"alert":undefined}>{coverage.summary} · pot {pot} {state.toLowerCase()}</p>
      :(trace||evidence)&&<p className="dt-coverage">Coverage was not recorded for this earlier pass · pot {pot} {state.toLowerCase()}</p>}
    {blind.map(b=><section className="dt-card dt-hold" key={b.board}><h4>{b.board} did not answer</h4>
      <p>0 of {b.eligible} eligible probes on this board returned a reading, so Autopair cannot see any probe wired to it. No valve opens while a board is unread.</p>
      <p>Check that the board is connected and its other sensors are reporting, then retry. Confirm it is unused only if none of the selected pots has a probe on it.</p>
      {onCoverage&&run.status==="review"&&<div className="dt-test-action">
        <button type="button" className="is-secondary" disabled={busy} onClick={()=>{if(confirmBoard===b.board){setConfirmBoard("");onCoverage(b.board)}else setConfirmBoard(b.board)}}>{confirmBoard===b.board?`Confirm: no selected pot uses ${b.board}`:`${b.board} is unused · continue without it`}</button>
        {confirmBoard===b.board&&<button type="button" disabled={busy} onClick={()=>setConfirmBoard("")}>Cancel</button>}
      </div>}
    </section>)}
    {trace?<ResponsePlot key={pot+"-"+(trace.comparisonPasses?"series":"trial")} trace={trace} match={match?.sensorKey} live={active} coverage={coverage}/>:<section className="dt-card"><h4>Sensor response</h4>
      {saved?.pot===pot&&saved.error?<p role="alert">{saved.error}</p>:evidence?<><p>{evidence.reason}. This earlier pass saved the rises below without their sample timestamps.</p>
        <ul className="dt-old-rises">{evidence.rises.map(r=><li key={r.key}><b>{r.key}</b><span>{signed(r.rawDelta,"raw")} counts</span></li>)}</ul></>:<p>{saved?.pot===pot?"Readings will appear here when this pot is sampled.":"Loading readings…"}</p>}
    </section>}
    {match&&<p className="dt-result"><b>Matched {match.sensorKey}</b> · {signed(match.delta,"v")} VWC points</p>}
    {!match&&evidence&&trace&&!active&&<p className="dt-result">{evidence.reason}</p>}
    {onSingle&&run.status==="review"&&!match&&!run.unconfirmed?.some(u=>u.pot===pot)&&<div className="dt-test-action">
      <button type="button" className="is-secondary" disabled={busy} onClick={()=>{
        if(confirm===pot){setConfirm(null);onSingle(pot)}else setConfirm(pot);
      }}>{confirm===pot?`Confirm ${run.pulse?.single??10}-second pulse on pot ${pot} after baseline`:`Test pot ${pot} only · ${run.pulse?.single??10} seconds`}</button>
      {confirm===pot&&<button type="button" disabled={busy} onClick={()=>setConfirm(null)}>Cancel</button>}
    </div>}
  </div>;
}
