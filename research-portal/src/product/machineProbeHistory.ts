import {useEffect,useState} from "react";
import {supabase} from "../supabase";
import {scheduleVisiblePolling} from "../visiblePolling";
import {colorForPotNumber} from "../potColors";
import type {ChartSeries} from "../portalTypes";
import type {ProbeRow} from "./machineProbeData";
export type IndependentProbe={key:string;unpaired?:boolean;status:string|null;attempted:string|null;latest:[number,number,number|null,string|null]|null;points:[number,number,number|null][]};
export function useMachineProbeHistory(project:string,device:string,hours:number){
 const [found,set]=useState<{scope:string;items:IndependentProbe[];error:boolean}|null>(null);
 const scope=JSON.stringify([project,device,hours]);
 useEffect(()=>{if(!project||!device)return;let active=true,busy=false;
 const refresh=async()=>{if(busy)return;busy=true;try{
   const {data,error}=await supabase.rpc("machine_probe_history",{p:project,d:device,h:hours});if(error)throw error;
   if(active)set({scope,items:Array.isArray(data)?data:[],error:false});
 }catch{if(active)set(prev=>({scope,items:prev?.scope===scope?prev.items:[],error:true}))}finally{busy=false}};
 void refresh();const stop=scheduleVisiblePolling(refresh,60000);return()=>{active=false;stop()};
 },[project,device,hours,scope]);
 return found?.scope===scope?found:null;
}
export function mergeProbeHistory(original:ChartSeries[],roster:ProbeRow[],independent:IndependentProbe[],raw:boolean){
 const rows=roster.map(r=>({...r})), series=original.map(s=>({...s,points:raw?s.points.flatMap(p=>{
   const v=p.reading?.raw_value;return typeof v==="number"&&Number.isFinite(v)&&v>0?[{...p,value:v}]:[];
 }):s.points}));
 const byKey=new Map(rows.map(r=>[r.key,r])), byName=new Map(series.map(s=>[s.name,s]));
 for(const item of independent){
   let r=byKey.get(item.key);if(!r){
    // An unpaired address that has never returned a reading is not a sensor this machine has.
    if(item.unpaired!==false&&!item.latest&&!item.points.length)continue;
    r={paired:item.unpaired===false,key:item.key,seriesName:"Probe "+item.key,label:item.unpaired===false?"Paired sensor":"Unpaired sensor",pot:null,value:null,interval:600000,at:null,studies:[]};
    rows.push(r);byKey.set(item.key,r);
   }
   if(item.unpaired!==false)r.interval=600000;r.outcome=item.status;r.attempted=item.attempted;
   const last=item.latest;
   if(last&&(!r.at||last[0]>=Date.parse(r.at))){r.at=new Date(last[0]).toISOString();r.raw=last[1];r.value=last[2];r.curve=last[3];}
   let s=byName.get(r.seriesName);if(!s){s={name:r.seriesName,kind:"sensor",zone:0,potNumber:0,treatment:"unknown",plantGroup:"unknown",color:colorForPotNumber(series.length+1),expectedIntervalMs:600000,rawPointCount:0,points:[],duplicateCount:0,invalidCount:0,conflictingDuplicateCount:0};series.push(s);byName.set(s.name,s);}
   const points=new Map(s.points.map(pt=>[pt.timestampMs,pt]));
   for(const [ms,count,vwc] of item.points){const v=raw?count:vwc;if(typeof v==="number"&&Number.isFinite(v))points.set(ms,{timestampMs:ms,value:v});}
   s.points=[...points.values()].sort((a,b)=>a.timestampMs-b.timestampMs);s.rawPointCount=s.points.length;
 }
 return {series,rows};
}
