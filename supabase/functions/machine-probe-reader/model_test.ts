import {sample} from "./model.ts";
const c={sensor_id:1,sensor_key:"board:A",curve_name:"soil",coefficients:"1,2,1"},now=Date.now();
const reading={sensorKey:"board:A",rawValue:4,capturedAt:new Date(now).toISOString()};
Deno.test("store true raw and only explicitly calibrated VWC",()=>{
 if(sample(c,reading,now,now).vwc!==25||sample({...c,curve_name:null},reading,now,now).vwc!==null)throw Error("curve");
});
Deno.test("exclude bad identity, failed and stale acquisitions",()=>{for(const x of [{sensorKey:"board:a"},{rawValue:NaN},{rawValue:0},{capturedAt:"?"},{capturedAt:new Date(now-60000).toISOString()}]){
 let threw=false;try{sample(c,{...reading,...x},now,now);}catch{threw=true}if(!threw)throw Error("accepted invalid record");}});
