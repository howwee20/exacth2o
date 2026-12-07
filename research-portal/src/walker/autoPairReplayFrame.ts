import type {AutoPairGraph} from "../LiveSensorTraces";
import type {DiscoveryRun} from "../RheeDiscovery";
import {replay} from "../../../supabase/functions/_shared/autopair-replay.mjs";
import {fieldComparison, modeledTrial, type Scenario} from "../../../supabase/functions/_shared/two-sweep-replay.mjs";
import {type FieldTrial} from "../../../supabase/functions/_shared/autopair-scenario.mjs";
export type ArchivedTrial=FieldTrial & {calibration?:{coefficients_ascending:number[]}};
export const stages=["Valve opens","Valve closes","First observed rise","One-minute recheck","End of recorded window"];
export type Attempt={index:number;scenario:Scenario};
export function replayFrame(rows:ArchivedTrial[],index:number,stage:number,sim:boolean,clockMs?:number,scenario:Scenario="match",history?:Attempt[]){
  const original=rows[index],graph:AutoPairGraph={asOf:0,keys:[],coefficients:original.calibration?.coefficients_ascending??[0,1],samples:{},events:[]};
  const first=Date.parse(rows[0].receipt.startedAt),seen=new Set<string>(),matched:DiscoveryRun["matches"]=[];
  const carried=new Map<string,{raw:number;vwc:number}>();
  let current!:ReturnType<typeof replay>, verdict:string|null=null, isolated=true, pulse=7,simStart=first;
  const attempts:Attempt[]=[...(sim&&history?history:rows.slice(0,index).map((_,i)=>({index:i,scenario:"match" as const}))),{index,scenario}];
  let stoppedReason="",endMs=0;
  const evidence:NonNullable<DiscoveryRun["evidence"]>={};
  for(const [j,attempt] of attempts.entries()){
    const i=attempt.index,lastAttempt=j===attempts.length-1;
    const orig=rows[i],t=sim?modeledTrial({...orig,reserved_before:matched.map(m=>m.sensorKey)},rows[0].reporting_before_first_pulse.length,attempt.scenario,rows[i+1]?.accepted_match.probe):orig,open=Date.parse(t.receipt.startedAt),close=Date.parse(t.receipt.closedAt);
    const start=sim?simStart:open,shift=start-open,phase=lastAttempt?stage:4;
    const stops=[0,close-open,Date.parse(orig.accepted_match.first_observed_at)-open,close-open+60000,Date.parse(t.window_end)-open];
    endMs=stops[4];
    const elapsed=lastAttempt && clockMs!==undefined?Math.min(stops[phase+1]??Infinity,Math.max(stops[phase],clockMs)):stops[phase];
    current=replay(t,undefined,elapsed);isolated=open+elapsed<=Date.parse(t.window_end);
    const asOf=Math.min(open+elapsed,Date.parse(t.window_end)),pot=t.target.pot;
    graph.asOf=asOf+shift;pulse=(close-open)/1000;
    graph.events.push({id:"replay-"+pot+"-"+j,pot,at:start,...(asOf>=close?{end:close+shift}:{}),source:sim?"Simulated watering":"Recorded watering"});
    for(const key of t.reporting_before_first_pulse)seen.add(key);
    const bases=new Map(t.baseline.map(r=>[r.key,r]));
    const latest=new Map<string,{raw:number;vwc:number}>();
    for(const r of [...t.baseline,...t.observations]){
      const at=Date.parse(r.at);if(at>asOf || at>=Date.parse(t.window_end))continue;
      if(at>=open && Date.parse(r.began)<open || sim && j>0 && at<open)continue;
      const prev=sim?carried.get(r.key):undefined,base=bases.get(r.key);
      const value=prev&&base?{raw:prev.raw+(r.raw-base.raw),vwc:prev.vwc+(r.vwc-base.vwc)}:r;
      (graph.samples[r.key]??=[]).push([at+shift,value.raw,value.vwc]);latest.set(r.key,value);
    }
    if(sim)for(const [key,value] of latest)carried.set(key,value);
    const scored=fieldComparison(t,asOf);
    const wet=t.accepted_match.probe,b=t.baseline.filter(p=>p.key===wet&&Date.parse(p.at)<open).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)).slice(-2);
    const last=t.observations.filter(p=>p.key===wet&&Date.parse(p.began)>=open&&Date.parse(p.at)<=asOf&&Date.parse(p.at)<Date.parse(t.window_end)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)).at(-1);
    if(b.length===2&&last){const delta=last.vwc-(b[0].vwc+b[1].vwc)/2; current={...current,suggested:delta>=.3?wet:null,lastRisePoints:delta};}
    verdict=scored.verdict==="Hold"?null:scored.verdict;
    if(sim)simStart+=Date.parse(t.window_end)-open;
    if(sim && phase===4&&!verdict){
      const address=(k:string)=>k.split(":").at(-1);
      const reason=scored.missing.length?"Missing reading in the second sweep: "+scored.missing.map(address).join(", ")+".":scored.risers.some(a=>a.length>1)?"Two probes rose: "+Array.from(new Set(scored.risers.flat())).map(address).join(" and ")+".":"No probe rose by 0.30 VWC points on both sweeps.";
      evidence[pot]={rises:[],reason};if(lastAttempt)stoppedReason=reason;
    }
    const winner=sim?verdict:(phase===4?orig.accepted_match.probe:null);
    if(winner){
      matched.push({pot,name:"Pot "+pot,sensorKey:winner,valveKey:"",delta:current.lastRisePoints??0});
    }
  }
  graph.keys=[...seen];graph.startAt=first-(sim?18000:90000);
  const pot=original.target.pot,done=sim&&stage===4&&index===rows.length-1;
  const name=sim?"AutoPair simulation · Walker Pi":"AutoPair field replay · Walker Pi";
  const run:DiscoveryRun={id:"offline-walker-replay",system:"Walker Pi",owner:!!stoppedReason,canClose:false,readOnly:true,replay:true,workerVersion:2,
    projectId:"walker-replay",sequence:true,setup:{name,mode:"calibration",curve:"Field calibration",pots:rows.map(r=>({pot:r.target.pot,group:"",target:null}))},
    status:stoppedReason||done||(!sim&&stage===3)?"review":"running",phase:stoppedReason||done?"review":stage===0?"pulse":"observe",matches:matched,evidence,missing:stoppedReason||done?rows.filter(r=>!matched.some(m=>m.pot===r.target.pot)).map(r=>r.target.pot):!sim&&stage===3?[pot]:[],finished:matched.length,pot,
    message:stoppedReason||(!sim&&stage===3?"Incomplete fleet recheck. The operator confirmed this field trial.":""),
    preview:current.suggested&&stage>=2?[{key:current.suggested,delta:current.lastRisePoints??0,rawDelta:0}]:[],
    pulse:{seconds:Math.round(pulse),single:Math.round(pulse)}};
  const start=Date.parse(original.receipt.startedAt);
  const stops=[0,pulse*1000,Date.parse(original.accepted_match.first_observed_at)-start,(pulse*1000)+60000, endMs];
  return {graph,run,result:current,isolated,pot,pulse,verdict,held:!!stoppedReason,end:4,stops};
}
