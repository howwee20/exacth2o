import {useEffect, useMemo, useState, type ReactNode} from "react";
import {SensorCanvasChart} from "./charts/SensorCanvasChart";
import {createSupabasePorts} from "./commissioningSupabasePorts";
import {colorForPotNumber} from "./potColors";
import type {ChartSeries} from "./portalTypes";
import {useMachineProbeHistory} from "./product/machineProbeHistory";
import {scheduleVisiblePolling} from "./visiblePolling";
import {potRanges} from "./product/directExperimentModel";

export type SelectedProbe = {pot:number; key:string};
/** Read-only until a native run exists. A selected outlet without a probe never gets a guessed trace. */
export function AutoPairSetupTraces({project,device,name,pots,paired,status,children}:{
  project:string; device:string; name:string; pots:number[]; paired:SelectedProbe[]; status:string; children:ReactNode;
}){
  const fleet=useMachineProbeHistory(project,device,2);
  const keys=JSON.stringify([...new Set(paired.map(p=>p.key))].sort());
  const [readings,setReadings]=useState<Map<string,Map<number,number>>>(new Map());
  const [loaded,setLoaded]=useState(false), [readError,setReadError]=useState(false);
  const [selected,select]=useState<string|null>(null);
  useEffect(()=>{
    const ids:string[]=JSON.parse(keys), points=new Map<string,Map<number,number>>();
    let active=true,busy=false;
    const ports=createSupabasePorts({projectId:project,deviceId:device});
    async function read(){
      if(busy)return;busy=true;
      const since=Date.now()-7200000;
      try {
        for(const row of ids.length?await ports.readReadings(ids,since):[]){
          const trace=points.get(row.sensorKey)??new Map<number,number>();
          trace.set(row.atMs,row.vwc);points.set(row.sensorKey,trace);
        }
        for(const trace of points.values())for(const t of trace.keys())if(t<since)trace.delete(t);
        if(active){setReadings(new Map(points));setReadError(false);}
      }catch{if(active)setReadError(true);}finally{busy=false;if(active)setLoaded(true);}
    }
    void read();const stop=scheduleVisiblePolling(read,15000);return()=>{active=false;stop();};
  },[project,device,keys]);
  const pairedKey=JSON.stringify(paired);
  const series=useMemo(()=>{
    const selected:SelectedProbe[]=JSON.parse(pairedKey);
    const traces=new Map(selected.map(p=>[p.key,{...p,points:new Map(readings.get(p.key))}]));
    for(const item of fleet?.items??[]){
      if(!traces.has(item.key)&&(!item.unpaired||selected.length===pots.length))continue;
      const trace=traces.get(item.key)??{key:item.key,pot:0,points:new Map<number,number>()};
      for(const [ms,,vwc] of item.points)if(vwc!=null&&Number.isFinite(vwc))trace.points.set(ms,vwc);
      traces.set(item.key,trace);
    }
    return [...traces.values()].map(({key,pot,points},i):ChartSeries=>({
      name:pot?'Pot '+pot+' · '+key.split(':').at(-1):key,kind:pot?'pot':'sensor',zone:0,potNumber:pot,
      color:colorForPotNumber(pot||i+1),treatment:'unknown',plantGroup:'unknown',rawPointCount:points.size,
      points:[...points].sort((a,b)=>a[0]-b[0]).map(([timestampMs,value])=>({timestampMs,value})),
      expectedIntervalMs:null,invalidCount:0,duplicateCount:0,conflictingDuplicateCount:0,
    }));
  },[pairedKey,readings,fleet,pots.length]);
  const visible=useMemo(()=>new Set(series.map(s=>s.name)),[series]);
  return <section className="settings-card dt-board" aria-label="AutoPair live traces">
    <div className="dt-top"><div><h2>AutoPair</h2><p>{name} · {potRanges(pots)}</p></div></div>
    <p role="status">{status}</p>
    <section className="chart-panel-main" aria-label="Sensor chart">
      <SensorCanvasChart series={series} visibleNames={visible} selectedName={selected} onSelectSeries={select} viewMode="traces" loading={!loaded} minHeight={280}/>
    </section>
    <div className="ap-pots">{series.map(s=><button type="button" key={s.name} onClick={()=>select(s.name)} aria-pressed={selected===s.name}><i style={{background:s.color}}/>{s.name}</button>)}</div>
    {readError||fleet?.error?<p>Some sensor readings are unavailable.</p>:null}
    {children}
  </section>;
}
