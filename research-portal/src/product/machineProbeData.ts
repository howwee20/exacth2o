import type { ChartSeries, DeviceConfigState, LoadState } from "../portalTypes";
import { chartSeries } from "../charts/chartSeries";
import { isIgnoredDiagnosticReading, visibleExperimentPairings } from "../portalData";
import { measurementFreshness } from "../measurementFreshness";
import { colorForPotNumber } from "../potColors";
import { metricValue } from "../portalPresentation";
import { prepareSeries } from "../seriesStatistics";
import type { PortalExperiment } from "../experimentRegistry";
import type { PairingRow, SensorReading } from "../types";

export type ProbeRow = { pairing?:PairingRow;raw?:number|null;curve?:string|null;outcome?:string|null;attempted?:string|null;paired?:boolean; key:string; seriesName:string; label:string; pot:number|null; at:string|null; value:number|null; interval:number|null; studies:string[] };
export function probeStatus(row:ProbeRow,now:number,history=false) {
  if (!row.at) return "No recent reading";
  if(history) return "Historical";
  const f=measurementFreshness({measuredAt:row.at,expectedIntervalMs:row.interval,nowMs:now});
  return f.state==="current" ? "Reporting" : f.label;
}

export function standardProbeData(data:LoadState, config:DeviceConfigState|null, studies:PortalExperiment[]) {
  const pairs=visibleExperimentPairings(data.pairings);
  const known=new Map(pairs.map(p=>[p.sensor_key,p]));
  const extras=new Set<string>();
  for(const s of config?.sensors??[]){
    if(s && typeof s==="object" && "boardSerialId" in s && typeof s.boardSerialId==="string" && "address" in s && typeof s.address==="string") {
      const key=s.boardSerialId+":"+s.address;
      if(s.boardSerialId && s.address && !known.has(key)) extras.add(key);
    }
  }
  const mapped:SensorReading[]=[]; const other=new Map<string,SensorReading[]>();
  for(const r of data.readings){
    if(isIgnoredDiagnosticReading(r)) continue;
    const p=known.get(r.sensor_key);
    if(p){mapped.push(r.pairing_name===p.name?r:{...r,pairing_name:p.name});continue}
    if(!r.sensor_key) continue;
    extras.add(r.sensor_key);
    const items=other.get(r.sensor_key)??[];items.push(r);other.set(r.sensor_key,items);
  }
  const series=chartSeries(pairs,mapped);
  const lookup=new Map(pairs.map(p=>[p.name,p]));
  const rows:ProbeRow[]=series.map(s=>{
    const p=lookup.get(s.name)!; const last=s.points.at(-1);
    return {pairing:p,raw:last?.reading?.raw_value,paired:true,key:p.sensor_key,seriesName:p.name,label:p.name,pot:p.pot_number||null,at:last?.reading?.device_recorded_at??null,value:last?.value??null,interval:p.measurement_interval_ms,studies:studies.filter(e=>e.status!=="archived" && e.status!=="completed" && e.pairingNames.includes(p.name)).map(e=>e.name)};
  });
  for(const key of extras){
    const pts=prepareSeries((other.get(key)??[]).flatMap(r=>{const value=metricValue(r),timestampMs=Date.parse(r.device_recorded_at);return value!=null&&Number.isFinite(timestampMs)?[{reading:r,timestampMs,value}]:[]}));
    const name="Probe "+key, last=pts.points.at(-1);
    const s:ChartSeries={kind:"sensor",name,potNumber:0,zone:0,treatment:"unknown",plantGroup:"unknown",color:colorForPotNumber(series.length+1),points:pts.points,rawPointCount:pts.points.length,expectedIntervalMs:null,invalidCount:pts.invalidCount,duplicateCount:pts.duplicateCount,conflictingDuplicateCount:pts.conflictingDuplicateCount};
    series.push(s); rows.push({raw:last?.reading?.raw_value,paired:false,key,seriesName:name,label:"Sensor "+key,pot:null,at:last?.reading?.device_recorded_at??null,value:last?.value??null,interval:null,studies:[]});
  }
  return {series,rows};
}
