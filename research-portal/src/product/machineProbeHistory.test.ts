import {it,expect,vi} from "vitest";
vi.mock("../supabase",()=>({supabase:{}}));
import {mergeProbeHistory,type IndependentProbe} from "./machineProbeHistory";
const sample:IndependentProbe={key:"board:A",status:"ok",attempted:null,latest:[5000,1800,12.3,"soil"],points:[[5000,1800,12.3]]};
it("shows unassigned and silent probes without inventing assignments or VWC",()=>{
 const data=mergeProbeHistory([],[],[sample,{...sample,key:"board:a",latest:[5000,1804,null,null],points:[[5000,1804,null]]},{...sample,key:"board:X",points:[]}],false);
 expect(data.rows).toHaveLength(3);expect(data.rows.every(r=>r.pot===null&&!r.paired)).toBe(true);
 expect(data.series.map(s=>s.points.map(p=>p.value))).toEqual([[12.3],[],[]]);
 expect(data.rows[1].at).toBe(new Date(5000).toISOString());expect(data.rows[1].raw).toBe(1804);
 expect(mergeProbeHistory([],[],[sample],true).series[0].points[0].value).toBe(1800);
});
it("does not list an unpaired address that has never returned a reading",()=>{
 const never={...sample,key:"board:Z",status:"Reader HTTP 503",latest:null,points:[]};
 const data=mergeProbeHistory([],[],[sample,never],false);
 expect(data.rows.map(r=>r.key)).toEqual(["board:A"]);expect(data.series).toHaveLength(1);
 // A paired sensor on the roster stays listed even while it is silent.
 const roster=[{paired:true,key:"board:Z",seriesName:"Pot 1",label:"Pot 1",pot:1,value:null,interval:null,at:null,studies:[]}];
 expect(mergeProbeHistory([],roster,[never],false).rows.map(r=>r.key)).toEqual(["board:Z"]);
});
