/// <reference types="./two-sweep-replay.d.mts" />
import {twoSweep} from './two-sweep.mjs';
export function fieldComparison(t,asOf=Infinity) {
 const open=Date.parse(t.receipt.startedAt),due=Date.parse(t.receipt.closedAt)+60000, end=Date.parse(t.window_end),wet=t.accepted_match.probe;
 const keys=t.reporting_before_first_pulse.filter(k=>!t.reserved_before.includes(k));
 const before={},after={}, peers=[],firsts={},all=[];
 for(const k of t.reporting_before_first_pulse){
   const a=[...t.baseline,...t.observations].filter(r=>r.key===k&&Number.isFinite(r.vwc)&&Number.isFinite(r.raw)&&r.raw>0)
    .map(r=>({v:r.vwc,c:Date.parse(r.at),start:Date.parse(r.began)})).filter(s=>s.start<=s.c&&s.c<=asOf).sort((x,y)=>x.c-y.c);
   const distinct=rows=>[...new Map(rows.map(r=>[r.c,r])).values()];
   before[k]=distinct(a.filter(v=>v.c<open)).slice(-2);after[k]=distinct(a.filter(v=>v.start>=due&&v.c<end)).slice(0,2);
   const b=before[k],f=after[k][0],base=b.length===2?(b[0].v+b[1].v)/2:null;
   firsts[k]={base,at:f?+(60+(f.c-due)/1000).toFixed(3):null,v:f?.v??null,d:base!==null&&f?f.v-base:null};
   if(k!==wet&&firsts[k].d!==null){const row={key:k,...firsts[k]};all.push(row);if(keys.includes(k))peers.push(row)}
 }
 const result=twoSweep(keys,before,after,open,due),greatest=rows=>rows.sort((a,b)=>b.d-a.d)[0]??null;
 return {pot:t.target.pot,key:wet,windowAfterClose:(end-due)/1000+60,...firsts[wet],peer:greatest(peers),allPeer:greatest(all),peers:peers.length,allPeers:all.length,peerTotal:keys.length-1,complete:keys.length-result.missing.length,n:keys.length,verdict:result.winner??'Hold',reason:result.reason,missing:result.missing,risers:result.risers,comparisons:result.comparisons};
}
// Explicit timing assumption: 120 seconds to scan the starting candidate set. Later
// passes shrink as probes are assigned. These generated samples never enter a study.
export function modeledTrial(t,initialCount,scenario="match",peerKey){
 const open=Date.parse(t.receipt.startedAt),iso=t=>new Date(open+t).toISOString(), wet=t.accepted_match.probe;
 const keys=t.reporting_before_first_pulse.filter(k=>!t.reserved_before.includes(k)), ms=120000*keys.length/initialCount;
 const wetRow=t.observations.find(r=>r.key===wet&&r.at===t.accepted_match.first_observed_at);
 const peer=keys.includes(peerKey)&&peerKey!==wet?peerKey:keys.find(k=>k!==wet);
 const baseline=[],observations=[];
 for(const [idx,key] of keys.entries()){
   const b=t.baseline.filter(r=>r.key===key&&Date.parse(r.at)<open).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))[0];
   if(!b||!wetRow)throw Error("Missing field reference");
   const row=(ts,v)=>({key,at:iso(ts),began:iso(ts),vwc:v.vwc,raw:v.raw});
   const offset=ms*(idx+1)/keys.length;
   baseline.push(row(-2*ms+offset-1,b),row(-ms+offset-1,b));
   const rise=Date.parse(wetRow.at)-open;
   const rising=(key===wet&&scenario!=="none") || (key===peer&&scenario==="two");
   // Give the independent simulated peer a response relative to its own baseline.
   const up=key===wet?wetRow:{raw:b.raw+60,vwc:b.vwc+1};
   if(rising)observations.push(row(rise,up));
   for(const n of [0,1]){
     if(n===1&&key===wet&&scenario==="missing")continue;
     const ts=67000+n*ms+offset;observations.push(row(ts,rising&&ts>=rise?up:b));
   }
 }
 return {...t,receipt:{...t.receipt,startedAt:iso(0),closedAt:iso(7000)},window_end:iso(Math.ceil(67000+2*ms)+1),baseline,observations};
}
