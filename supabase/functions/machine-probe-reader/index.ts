import {createClient} from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {isProjectId,loadMachine} from "../_shared/machines.mjs";
import {sample} from "./model.ts";
Deno.serve(async req=>{
 const reject=(status:number)=>new Response(null,{status});
 if(req.method!=="POST")return reject(405);
 const t=req.headers.get("x-reader-ticket");if(!t||!isProjectId(t))return reject(401);
 const body=await req.json().catch(()=>null),p=body?.project,d=body?.device;
 if(!isProjectId(p)||typeof d!=="string"||d.length>200)return reject(400);
 const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
 const scope={p,d,t},started=Date.now();
 async function rpc(name:string,args:Record<string,unknown>){const {data,error}=await db.rpc(name,args);if(error)throw Error(name+" failed");return data;}
 if(!(await rpc("claim_machine_probe_reader",scope)))return reject(403);
 try{
  const machine=await loadMachine(db,p,d,Deno.env.toObject());
  while(Date.now()-started<80000){
   const candidate=await rpc("next_machine_probe_read",scope);if(!candidate)break;
   let reading:{raw:number|null;stamp:string|null;vwc:number|null;curve:string|null}={raw:null,stamp:null,vwc:null,curve:null}, result="Reader unavailable";
   if(machine.reader)try{
    const {baseUrl,user,password}=machine.reader, start=Date.now();
    const params=new URLSearchParams({id:String(candidate.sensor_id),key:candidate.sensor_key});
    const r=await fetch(baseUrl.replace(/\/$/,"")+"/api/bench-sensor-read?"+params,{headers:{Authorization:"Basic "+btoa(user+":"+password)},redirect:"error",signal:AbortSignal.timeout(Math.min(40000,Math.max(5000,108000-(Date.now()-started))))});
    if(!r.ok)result="Reader HTTP "+r.status;
    else{reading=sample(candidate,await r.json(),start,Date.now());result="ok";}
   }catch{result="No valid probe response";}
   await rpc("finish_machine_probe_read",{...scope,k:candidate.sensor_key,...reading,result});
   if(!machine.reader || result==="Reader HTTP 401" || result==="Reader HTTP 403" || result==="Reader HTTP 409")break;
  }
  return new Response(null,{status:204});
 }finally{await rpc("release_machine_probe_reader",scope);}
});
