import {useEffect,useMemo,useState} from "react";
import {supabase} from "../supabase";
import {walkerProjectId,walkerDeviceId} from "../walkerObservation";
import {LiveSensorTraces} from "../LiveSensorTraces";
import {replayFrame,stages,type Attempt} from "./autoPairReplayFrame";
import type {FieldTrial} from "../../../supabase/functions/_shared/autopair-scenario.mjs";
import type {Scenario} from "../../../supabase/functions/_shared/two-sweep-replay.mjs";
import {usePortalQueryValue} from "../portalRoute";
import {PortalLink} from "../product/PortalLink";

// This view is separate from experiment editing. Its only backend operations are RLS-scoped reads.
async function loadTrials():Promise<FieldTrial[]> {
  const rows=()=>supabase.from("walker_study_autopair_trials");
  const latest=await rows().select("study_id").eq("project_id",walkerProjectId).eq("device_id",walkerDeviceId).order("opened_at",{ascending:false}).limit(1).maybeSingle();
  if(latest.error) throw latest.error;
  if(!latest.data) return [];
  const found=await rows().select("evidence").eq("project_id",walkerProjectId).eq("device_id",walkerDeviceId).eq("study_id",latest.data.study_id).order("opened_at");
  if(found.error) throw found.error;
  return found.data.map(row=>row.evidence as FieldTrial);
}
export function WalkerAutoPairReplay() {
  const [rows,setRows]=useState<FieldTrial[]|null>(null),[error,err]=useState(false);
  const caseParam=usePortalQueryValue("case"),review=usePortalQueryValue("at")==="hold";
  const initial:Scenario=caseParam==="two"||caseParam==="none"||caseParam==="missing"?caseParam:"match";
  const [scenario,choose]=useState<Scenario>(initial),[previous,history]=useState<Attempt[]|undefined>(undefined);
  const auto=usePortalQueryValue("play")==="1";
  const [playing,play]=useState(auto),[elapsed,advanceClock]=useState<number|undefined>(undefined);
  const [sim,mode]=useState(true),[index,select]=useState(0),[phase,step]=useState(review&&initial!=="match"?4:0);
  useEffect(()=>{let on=true;loadTrials().then(r=>{if(on)setRows(r)}).catch(()=>{if(on)err(true)});return()=>{on=false}},[]);
  const frame=useMemo(()=>rows?.[index]?replayFrame(rows,index,phase,sim,elapsed,scenario,previous):null,[rows,index,phase,sim,elapsed,scenario,previous]);
  const result=frame?.result, end=4;
  const advance=(next:number,outcome:Scenario)=>{
    history([...(previous??Array.from({length:index},(_,i)=>({index:i,scenario:"match" as const}))),{index,scenario}]);
    select(next);choose(outcome);step(0);advanceClock(undefined);
  };
  const decide=(action:string,extra?:Record<string,unknown>)=>{
    if(!rows||!frame?.held||action!=="retry")return;
    const skips=Array.isArray(extra?.skip)?extra.skip:[];
    const next=skips.includes(frame.pot)?rows.findIndex((r,j)=>j>index&&!skips.includes(r.target.pot)):index;
    if(next<0)return;
    advance(next,next===index?scenario:"match");play(true);
  };
  useEffect(()=>{
    if(!playing||!rows||!frame)return;
    const timer=window.setTimeout(()=>{
      if(phase<end) {
        const next=(elapsed??frame.stops[phase])+(sim?17500:3500);
        if(next>=frame.stops[phase+1]) {advanceClock(undefined);step(phase+1)} else advanceClock(next);
      }
      else if(sim && frame?.verdict && index+1<rows.length){history(h=>[...(h??Array.from({length:index},(_,i)=>({index:i,scenario:"match" as const}))),{index,scenario}]);select(index+1);step(0);advanceClock(undefined)}
      else play(false);
    },phase===end?850:170);
    return ()=>window.clearTimeout(timer);
  },[playing,rows,sim,phase,end,index,frame,frame?.verdict,elapsed,scenario]);
  return <section className="px-page is-wide px-experiment-page is-traces" aria-label="AutoPair replay">
    <PortalLink className="px-home-button" to={{view:"walker-new-experiment"}}>← Experiment setup</PortalLink>
    {error?<p role="alert">Could not read the saved trials.</p>:!rows?<p role="status">Loading saved trials…</p>:!frame||!result?<p>No trials available for this account.</p>:
    <LiveSensorTraces busy={false} run={frame.run} replayGraph={frame.graph} replayDecision={frame.held?decide:undefined} playbackControls={<div className="px-toolbar ap-replay-controls">
      <label>Data <select aria-label="Data" value={sim?"simulation":"recorded"} onChange={e=>{play(false);advanceClock(undefined);mode(e.target.value==="simulation");step(0);select(0);history(undefined);choose("match")}}><option value="simulation">Simulation</option><option value="recorded">Field recording</option></select></label>
      {sim&&<label>Scenario <select value={scenario} onChange={e=>{choose(e.target.value as Scenario);play(false);step(0);advanceClock(undefined);history(undefined)}}>
        <option value="match">One riser</option><option value="none">No riser</option><option value="two">Two risers</option><option value="missing">Missing reading</option>
      </select></label>}
      {sim&&<span className="px-subtitle">Simulated · 7 s water · 60 s wait · 2 min for the initial fleet sweep</span>}
      <label>Pot <select value={index} onChange={e=>{play(false);advanceClock(undefined);select(Number(e.target.value));history(undefined);step(0)}}>{rows.map((r,j)=><option key={r.target.pot} value={j}>{r.target.pot}</option>)}</select></label>
      {!frame.held&&<button type="button" className="px-button is-small" onClick={()=>{if(!playing&&phase===end){advanceClock(undefined);step(0);if(index===rows.length-1){select(0);history(undefined)}}play(!playing)}}>{playing?"Pause":sim?"Play simulation":"Play recording"}</button>}
      {phase<end?<button type="button" className="px-button is-small" onClick={()=>{play(false);advanceClock(undefined);step(phase+1)}}>Next · {sim&&phase===3?"Second sweep complete":sim&&scenario==="none"&&phase===1?"Watch probes":stages[phase+1]}</button>:frame.held?null:<button type="button" className="px-button is-small" onClick={()=>{play(false);if(sim&&index+1<rows.length)advance(index+1,"match");else{advanceClock(undefined);select((index+1)%rows.length);history(undefined);step(0)}}}>{index===rows.length-1?"Replay from first pot":sim?"Continue simulation":"View next recorded trial"}</button>}
      <p className="px-subtitle" role="status"><b>Pot {frame.pot} · {sim&&phase===4?"Second sweep complete":sim&&scenario==="none"&&phase===2?"Watch probes":stages[phase]}</b> {phase<1?"":phase===1?`· ${frame.pulse.toFixed(1)} s`:frame.held?"· Held · No match saved":frame.verdict?`· Matched ${frame.verdict.split(":").at(-1)}`:!sim&&phase===4?`· Field confirmed ${rows[index].accepted_match.probe.split(":").at(-1)}`:
        (result.suggested?`· ${result.suggested.split(":").at(-1)} +${result.lastRisePoints!.toFixed(2)} VWC points · ${((frame.stops[2])/1000).toFixed(1)} s`:"")+(phase===3?(sim?" · First sweep begins":" · Incomplete fleet check"):"")}</p>
    </div>}/>}
  </section>;
}
