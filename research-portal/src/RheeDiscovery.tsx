import { countText, fixed, plural } from "./countText";
import { DiscoveryTraces, type DiscoveryCoverage, type DiscoveryTrace } from "./DiscoveryTraces";
import { LiveSensorTraces, type LiveWatch, type Observation } from "./LiveSensorTraces";
import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { functionErrorMessage } from "./portalFormat";
import { scheduleVisiblePolling } from "./visiblePolling";
import { PortalLink } from "./product/PortalLink";
import type { ShownMachine } from "../../supabase/functions/_shared/machines.d.mts";
import type { Readiness } from "../../supabase/functions/_shared/autopair-readiness.d.mts";

export type DiscoveryChoice = { pot: number; group: string; target: number | null };
export type DiscoverySetup = {name: string; mode: "calibration" | "controlled"; curve: string; pots: DiscoveryChoice[]; existing?: DiscoveryChoice[]; observations?: Observation[]; retest?: boolean};
type Rise = {key:string; delta:number; rawDelta:number; score?:number};
type Scan = {pass:number; done:number; total:number; answering:number; readMs?:number; holdUntil?:number};
type Issue = {t:number; probe:string; phase:string; pass:number; pot?:number; reason:string};
type Unconfirmed = {pot:number; at:number; why:string; carried?:boolean};
type Continuation = {pots:number[]; field:{pot:number;key:string;before:number;after:number}[]; startedAt?:number; canStart:boolean};
export type DiscoveryRun = {
  handsOff?:boolean; handoffError?:string; completedSlug?:string;
  reviewPots?:number[]; pendingPots?:number[]; retryRevision?:number; continueOnMiss?:boolean; settling?:boolean; waitUntil?:number; flagged?:{pot:number;reason:string}[];
  output?:{pot:number; requestedMs:number; confirmedMs:number; reportLagMs:number};
  intent?:{draft:import("./experimentSpec").ExperimentDraft;alerts?:import("./alerts/MoistureAlerts").AlertDraft;experimentId?:string;revision?:string;phase:"pairing"|"creating"};replay?:boolean;readOnly?:boolean;closedAt?:string|null;tracedPots?:number[];continuation?:Continuation;projectId?:string;deviceId?:string;system?:string;pulse?:{seconds:number;single:number};sequence?:boolean;watch?:LiveWatch;leftOut?:string[];coverage?:DiscoveryCoverage|null;singlePot?:number;lastPot?:number;trace?:DiscoveryTrace|null;id:string; owner:boolean; canClose?:boolean; status:string; setup:DiscoverySetup; phase:string; message:string; finished:number; pot?:number; scan?:Scan; soakUntil?:number; recheckAt?:number; issues?:Issue[]; unconfirmed?:Unconfirmed[]; updatedAt?:string; workerVersion?:number; preview?:Rise[]; evidence?:Record<string,{rises:Rise[]; reason:string; isolated?:boolean; weak?:{key:string; peak:number; median:number; readings:number; sustained:boolean}}>; matches:{pot:number;name:string;sensorKey:string;valveKey:string;delta:number;installed?:boolean}[]; missing:number[]};
// Which system a request is about. Autopair, its traces and its live readings belong to one system.
export type DiscoveryScope = {projectId:string; deviceId?:string|null};
const scoped=(scope?:DiscoveryScope)=>scope?{projectId:scope.projectId,...(scope.deviceId?{deviceId:scope.deviceId}:{})}:{};
export async function discoveryRequest(action:string,body:Record<string,unknown>={},scope?:DiscoveryScope) {
  const {data,error}=await supabase.functions.invoke<{run:DiscoveryRun|null}>("rhee-discovery",{body:{action,...body,...scoped(scope)}});
  if(error)throw Error(await functionErrorMessage(error));
  const run=data?.run??null;
  // A reply that does not name the system asked about is never shown under another system.
  if (run && scope) {
    if (run.projectId !== scope.projectId || (scope.deviceId && run.deviceId !== scope.deviceId)) return null;
  }
  return run;
}
export async function listSetAsideReviews(project: string, device: string): Promise<{id:string;name:string}[]> {
  const {data,error} = await supabase.rpc("parked_autopair_reviews",{project,device});
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}
export async function setReviewAside(project: string, device: string, id: string, aside: boolean) {
  const {error} = await supabase.rpc("set_autopair_review_aside",{project,device,run_id:id,put_aside:aside});
  if (error) throw error;
}
/** What this system allows: whether calibration is on, its valve map and its pulse lengths. */
export async function systemMachine(scope:DiscoveryScope):Promise<ShownMachine|null> {
  const {data,error}=await supabase.functions.invoke<{machine:ShownMachine|null}>("rhee-discovery",{body:{action:"machine",...scoped(scope)}});
  if(error)return null;
  const machine=data?.machine??null;
  return machine && machine.projectId === scope.projectId && (!scope.deviceId || machine.deviceId === scope.deviceId) ? machine : null;
}
export function useSystemMachine(projectId:string,deviceId:string|null|undefined,enabled=true) {
  return useSystemMachineState(projectId,deviceId,enabled).machine;
}
/** The machine record and whether it has been read yet: no map is assumed while it loads. */
export function useSystemMachineState(projectId:string,deviceId:string|null|undefined,enabled=true) {
  const [found,setFound]=useState<{key:string;machine:ShownMachine|null}|null>(null);
  const key=projectId+":"+(deviceId??"");
  useEffect(()=>{
    if(!enabled||!projectId)return;
    let active=true;
    void systemMachine({projectId,deviceId}).then(machine=>{if(active)setFound({key,machine})});
    return ()=>{active=false};
  },[enabled,projectId,deviceId,key]);
  const loaded=enabled&&found?.key===key;
  return {loaded,machine:loaded?found!.machine:null};
}
export async function autopairReadiness(scope:DiscoveryScope):Promise<Readiness|null> {
  const {data,error}=await supabase.functions.invoke<{readiness:Readiness|null}>("rhee-discovery",{body:{action:"readiness",...scoped(scope)}});
  const state=data?.readiness;
  return error || !state ? null : state;
}
/** Whether AutoPair may pulse on this machine now, re-read every 30 s. These are the reasons the
 * server refuses with, so the portal never says ready while the server would refuse. */
export function useAutopairReadiness(projectId:string,deviceId:string|null|undefined,enabled=true) {
  const [found,setFound]=useState<{key:string;readiness:Readiness|null}|null>(null);
  const key=projectId+":"+(deviceId??"");
  useEffect(()=>{
    if(!enabled||!projectId)return;
    let active=true;
    const read=async()=>{
      const readiness=await autopairReadiness({projectId,deviceId});
      if(active)setFound({key,readiness});
    };
    void read();
    const stop=scheduleVisiblePolling(read,30_000);
    return ()=>{active=false;stop();};
  },[enabled,projectId,deviceId,key]);
  return enabled&&found?.key===key?found.readiness:null;
}
const singleSeconds=(run:DiscoveryRun)=>run.pulse?.single??7;
const pulseSeconds=(run:DiscoveryRun)=>run.pulse?.seconds??7;
export function stateLabel(run:DiscoveryRun) {
  if(run.replay)return run.status==="review"?(run.missing.length?"Needs review":"Complete"):run.phase==="pulse"?"Valve open":"Watching moisture";
  if(run.readOnly && run.status==='parked')return 'Review set aside';
  if(run.readOnly)return run.status==='failed'?'Failed · read only':'Closed · read only';
  if(run.status==='review')return 'Needs review';
  if(run.status==='ready')return 'Ready to create';
  if(run.updatedAt && Date.now()-Date.parse(run.updatedAt)>120000)return 'Progress delayed';
  if(run.status==='applying')return 'Installing pairings';
  if(run.scan?.holdUntil && run.scan.holdUntil>Date.now())return 'Reader not answering · retrying';
  if(run.phase==='baseline' && run.scan && !run.finished && run.scan.total>run.scan.answering && run.scan.pass===1)return 'Finding probes';
  return ({monitor:'Reading sensors live',baseline:'Reading baseline',pulse:'Opening valve',receipt:'Waiting for valve receipt',soak:'Water soaking in',observe:'Watching moisture'} as Record<string,string>)[run.phase]??'Autopair';
}
const clock=(t:number)=>new Date(t).toLocaleTimeString();
function scanLine(run:DiscoveryRun) {
  const s=run.scan;
  if(run.phase==='observe' && run.recheckAt && Date.now()<run.recheckAt)return `Watching VWC · next fleet check at ${clock(run.recheckAt)}`;
  if(run.phase==='soak' && run.soakUntil)return `Reading probes again at ${clock(run.soakUntil)}`;
  if(!s || !['baseline','observe'].includes(run.phase))return '';
  const left=s.readMs?Math.ceil((s.total-s.done)*s.readMs/60000):0;
  return `${s.pass<=3?`Pass ${s.pass} of 3`:'Re-reading missed probes'} · ${s.done}/${s.total} probes · ${s.answering} answering${left?` · about ${left} min left in this pass`:''}`;
}
// system: the project whose Autopair this tile shows. projectId: set when the tile sits under a
// system other than the one the portal is currently on, so the link switches to it.
export function DiscoveryTile({projectId,system,deviceId}:{projectId?:string;system?:string;deviceId?:string|null}) {
  const [run,setRun]=useState<DiscoveryRun|null>(null);
  const scope=system??projectId;
  useEffect(()=>{
    let mounted=true;
    setRun(null);
    const load=()=>discoveryRequest('status',{},scope?{projectId:scope,deviceId}:undefined).then(next=>{if(mounted)setRun(next)}).catch(()=>{});
    void load();
    const stop=scheduleVisiblePolling(load,10000);
    return ()=>{mounted=false;stop()};
  },[scope,deviceId]);
  if(!run)return null;
  const progress=run.phase==='monitor'?`${stateLabel(run)} · ${run.watch?.reporting??0} reporting`:`${stateLabel(run)} · ${run.singlePot?`Pot ${run.singlePot} · ${singleSeconds(run)} s test`:`${run.finished}/${run.setup.pots.length} ${plural(run.setup.pots.length,"pot")}`}`;
  return <PortalLink className="px-study-row is-setup" aria-label={`Autopair setup: ${run.setup.name}, ${progress}`} to={{view:'new-experiment'}} extra={{discovery:run.id,...(projectId?{project:projectId}:{})}} reloadDocument={Boolean(projectId)}>
    <span className="px-study-text"><strong>{run.setup.name}</strong><span className="px-study-note">Autopair · {['running','applying'].includes(run.status)?progress:stateLabel(run)}</span></span>
    <ArrowRight size={15} aria-hidden="true"/>
  </PortalLink>;
}
export function DiscoveryPanel({run,busy,onAction,onUse,onEdit}:{run:DiscoveryRun;busy:boolean;onAction?:(action:string,extra?:Record<string,unknown>)=>void;onUse?:()=>void;onEdit?:()=>void}) {
  const [confirmClose,setConfirmClose]=useState(false);
  const calibration=run.setup.mode==="calibration";
  const [controls,setControls]=useState(!calibration&&!run.sequence);
  const plan=run.continuation;
  const seriesLive=Boolean(plan?.startedAt && run.status==="running" && run.phase!=="monitor");
  const leader=run.preview?.[0];
  const [confirmPulse,setConfirmPulse]=useState<number|null>(null);
  const held=new Set(run.unconfirmed?.map(u=>u.pot));
  const retryable=run.missing.filter(p=>!held.has(p));
  const working=run.status==='running'||run.status==='applying';
  return <section className="settings-card xb-discovery dt-board" aria-label="Experiment Autopair">
    <LiveSensorTraces key={run.id} run={run} busy={busy} onAction={onAction} onUse={onUse}
      menu={<button type="button" aria-expanded={controls} onClick={()=>setControls(!controls)}>{controls?"Hide pairing":"Pairing"}</button>}/>
    {controls && <><div className="dt-top"><div><h3>Autopair</h3><p>{run.setup.curve} · {countText(run.setup.pots.length,"pot")} · {run.matches.length} matched</p></div>
      {working?<span className="dt-live">{stateLabel(run)}</span>:<strong>{stateLabel(run)}</strong>}</div>
    <p role="status" className="dt-status">{run.message}{run.status==='running'&&run.phase==='soak'?' '+scanLine(run):''}</p>
    {onAction&&(run.owner||run.canClose)&&run.phase==='monitor'&&run.status==='running'&&!calibration&&<button className="dt-stop" type="button" disabled={busy} onClick={()=>onAction('stop')}>{'Stop live readings'}</button>}
    {plan&&<section className="dt-card" aria-label="Remaining pot sequence">
      <div className="dt-heading"><div><h4>Automatic calibration · pots {plan.pots[0]}–{plan.pots.at(-1)}</h4>
        <p>{plan.field.map(f=>"Pot "+f.pot+" = "+f.key).join(" · ")} (field confirmed)</p></div></div>
      {plan.startedAt&&<p>{run.matches.filter(m=>plan.pots.includes(m.pot)).length} of {plan.pots.length} automatic matches{seriesLive&&<>{' · Pot '+run.pot+' · '+stateLabel(run)}</>}</p>}
      {seriesLive&&run.scan&&<p>{scanLine(run)}</p>}
      {seriesLive&&leader&&<p>Leading response · <strong>{leader.key}</strong> · {fixed(leader.delta,2)} VWC points · {fixed(leader.rawDelta,1)} raw counts</p>}
      {onAction&&run.owner&&plan.canStart&&<button type="button" className="is-primary" disabled={busy} onClick={()=>onAction("series")}>{plan.startedAt?"Resume remaining pots":"Start pots "+plan.pots[0]+"–"+plan.pots.at(-1)+" · "+(run.pulse?.single??7)+" seconds each"}</button>}
    </section>}
    <DiscoveryTraces key={run.id} run={run} busy={busy} onSingle={onAction&&run.owner&&!plan?(pot=>onAction('single',{pot})):undefined} onCoverage={onAction&&run.owner?(board=>onAction('coverage',{board})):undefined}/>
    {!!run.issues?.length&&<details><summary>{run.issues.length} probe read{run.issues.length>1?'s':''} skipped</summary><ul>{run.issues.map(i=><li key={i.t+i.probe}>{clock(i.t)} · {i.probe} · {i.phase} pass {i.pass}{i.pot?` · pot ${i.pot}`:''} · {i.reason}</li>)}</ul></details>}
    {!run.sequence&&run.missing.length>0&&<p>Unmatched · {run.missing.join(', ')}</p>}
    {!run.sequence&&run.unconfirmed?.map(u=><p key={u.pot} role="alert">Pot {u.pot} · pulse at {clock(u.at)} not confirmed ({u.why}) · valve may have opened</p>)}
    {onAction&&run.owner&&run.status==='review'&&run.workerVersion===2&&!plan&&!run.sequence&&retryable.length>0&&<button type="button" className="is-primary" disabled={busy} onClick={()=>onAction('retry')}>Retry {retryable.length} unresolved pot{retryable.length>1?'s':''} · {pulseSeconds(run)} seconds per outlet</button>}
    {onAction&&run.owner&&run.status==='review'&&run.workerVersion===2&&!plan&&!run.sequence&&run.unconfirmed?.map(u=><button key={u.pot} type="button" disabled={busy} onClick={()=>{if(confirmPulse===u.pot)onAction('retry',{repulse:[u.pot]});else setConfirmPulse(u.pot)}}>{confirmPulse===u.pot?`Confirm a second ${pulseSeconds(run)}-second pulse on pot ${u.pot}`:`Pulse pot ${u.pot} again`}</button>)}
    {onAction&&run.owner&&run.status==='review'&&!run.sequence&&run.matches.length===run.setup.pots.length&&!run.missing.length&&<><p>Pauses the controller briefly.</p><button type="button" className="is-primary" disabled={busy} onClick={()=>onAction('apply')}>Save matches and apply curve</button></>}
    {onUse&&run.owner&&!run.sequence&&run.status==='ready'&&<button type="button" className="is-primary" disabled={busy} onClick={onUse}>Continue to create experiment</button>}
    {onEdit&&(run.owner||run.canClose)&&run.status==='review'&&<button type="button" disabled={busy} onClick={onEdit}>Return to saved setup</button>}
    {onAction&&(run.owner||run.canClose)&&['review','ready'].includes(run.status)&&<button type="button" disabled={busy} onClick={()=>{if(confirmClose)onAction('close');else setConfirmClose(true)}}>{confirmClose?'Confirm close setup':'Close setup'}</button>}</>}
  </section>;
}

/** A finished Autopair run of this system: its matches and saved traces. Nothing here can change it. */
export async function savedDiscovery(id:string,scope?:DiscoveryScope) {
  const run=await discoveryRequest('record',{id},scope);
  return run?.id===id&&run.readOnly?run:null;
}
const closedOn=(at?:string|null)=>{const t=at?Date.parse(at):NaN;return Number.isFinite(t)?new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):''};
export function DiscoveryRecord({run,onClose}:{run:DiscoveryRun;onClose?:()=>void}) {
  return <section className="settings-card xb-discovery dt-board" aria-label="Saved Autopair run">
    <div className="dt-top"><div><h3>{run.setup.name}</h3><p>{run.setup.curve} · {run.setup.pots.length} pots · {run.matches.length} matched{closedOn(run.closedAt)?` · ${closedOn(run.closedAt)}`:''}</p></div>
      <strong>{stateLabel(run)}</strong></div>
    <DiscoveryTraces key={run.id} run={run} busy={false}/>
    {run.missing.length>0&&<p>Unmatched · {run.missing.join(', ')}</p>}
    {onClose&&<button type="button" onClick={onClose}>New experiment</button>}
  </section>;
}

export function DiscoveryStatus({id,projectId,deviceId}:{id:string;projectId?:string;deviceId?:string|null}) {
  const [run,setRun]=useState<DiscoveryRun|null>(null);
  const [message,setMessage]=useState('Loading Autopair…');
  useEffect(()=>{
    let active=true;
    const scope=projectId?{projectId,deviceId}:undefined;
    let saved=false;
    const refresh=()=>saved?Promise.resolve():discoveryRequest('status',{detail:true},scope).then(async next=>{
      if(!active)return;
      if(next?.id===id){setRun(next);setMessage('');return;}
      // Not the open run: a finished run opens as its record, which never changes again.
      const record=await savedDiscovery(id,scope).catch(()=>null);
      if(!active)return;
      saved=Boolean(record);
      setRun(record);
      setMessage(record?'':'Autopair run unavailable');
    }).catch(()=>{if(active)setMessage('Could not refresh Autopair. Reconnecting…')});
    void refresh();
    const stop=scheduleVisiblePolling(refresh,5000);
    return ()=>{active=false;stop()};
  },[id,projectId,deviceId]);
  return <>{run&&(run.readOnly?<DiscoveryRecord run={run}/>:<DiscoveryPanel run={run} busy={false}/>)}
    {message&&<p role="status">{message}</p>}</>;
}
