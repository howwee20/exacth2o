import {it,expect,vi} from "vitest";
vi.mock("../supabase",()=>({supabase:{}}));
import {mergeProbeHistory,type IndependentProbe} from "./machineProbeHistory";
const sample:IndependentProbe={key:"board:A",status:"ok",attempted:null,latest:[5000,1800,12.3,"soil"],points:[[5000,1800,12.3]]};
it("shows unassigned and silent probes without inventing assignments or VWC",()=>{
 const data=mergeProbeHistory([],[],[sample,{...sample,key:"board:a",latest:[5000,1804,null,null],points:[[5000,1804,null]]},{...sample,key:"board:X",latest:null,points:[]}],false);
 expect(data.rows).toHaveLength(3);expect(data.rows.every(r=>r.pot===null&&!r.paired)).toBe(true);
 expect(data.series.map(s=>s.points.map(p=>p.value))).toEqual([[12.3],[],[]]);
 expect(data.rows[1].at).toBe(new Date(5000).toISOString());expect(data.rows[1].raw).toBe(1804);
 expect(mergeProbeHistory([],[],[sample],true).series[0].points[0].value).toBe(1800);
});
