import {describe,it,expect} from "vitest";
import {probeStatus,standardProbeData,type ProbeRow} from "./machineProbeData";
import type {LoadState} from "../portalTypes";
import type {PairingRow,SensorReading} from "../types";
const t=Date.parse("2026-12-06T21:00:00Z");
const r:ProbeRow={label:"Pot 52",key:"F:X",seriesName:"52-X",pot:52,interval:300000,at:new Date(t).toISOString(),value:-.5,studies:[]};
describe("whole-machine inventory",()=>{
 it("dates status by the measurement, including a negative recorded VWC",()=>{expect(probeStatus(r,t)).toBe("Reporting");expect(probeStatus(r,t+86400000)).not.toBe("Reporting");expect(probeStatus({...r,at:null},t)).toBe("No recent reading");expect(probeStatus(r,t,true)).toBe("Historical")});
 it("keeps silent, unpaired and non-study probes without treating acknowledgements as water readings",()=>{
 const pair=(name:string,key:string,pot:number)=>({name,sensor_key:key,pot_number:pot,measurement_interval_ms:300000,zone:1} as PairingRow);
 const read=(key:string,name:string,ack=false)=>({sensor_key:key,pairing_name:name,device_recorded_at:new Date(t).toISOString(),calibrated_value:15,raw_value:1900,...(ack?{sensor_frame:"sdi12_acknowledgement"}:{})} as SensorReading);
 const data={pairings:[pair("52-X","F:X",52),pair("53-W","F:W",53)],readings:[read("F:X","previous name"),read("F:W","53-W",true),read("F:q","Other")]} as LoadState;
 const {rows,series}=standardProbeData(data,null,[]);expect(rows.map(r=>r.key)).toEqual(["F:X","F:W","F:q"]);expect(rows[1].at).toBeNull();expect(series.map(s=>s.points.length)).toEqual([1,0,1]);
 });
});
