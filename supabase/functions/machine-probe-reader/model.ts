type Candidate={sensor_id:number;sensor_key:string;curve_name:string|null;coefficients:string|null};
export function sample(c:Candidate, reply:{sensorKey?:unknown;rawValue?:unknown;capturedAt?:unknown},start:number,now:number){
 const raw=reply.rawValue, stamp=typeof reply.capturedAt==="string"?Date.parse(reply.capturedAt):NaN;
 if(reply.sensorKey!==c.sensor_key || typeof raw!=="number" || !Number.isFinite(raw)||raw<=0 || !Number.isFinite(stamp)||stamp<start-5000||stamp>now+5000)throw Error("Invalid probe response");
 const terms=c.coefficients?.split(",").map(s=>s.trim()===""?NaN:Number(s));
 const v=c.curve_name&&terms?.length&&terms.every(Number.isFinite)?terms.reduceRight((out,coefficient)=>out*raw+coefficient,0):null;
 const vwc=v!==null && Number.isFinite(v)?v:null;
 return {raw,stamp:new Date(stamp).toISOString(),vwc,curve:vwc===null?null:c.curve_name};
}
