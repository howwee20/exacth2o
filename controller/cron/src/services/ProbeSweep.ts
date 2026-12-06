// A sweep only sees the requested physical identities. Each board owns its own
// serial lane. Existing scheduler reads use the same port mutex.
export type Capture={key:string;raw:number;began:number;c:number;queued:number;ack:number};
type Job={id:string;keys:string[];start:number;end:number|null;stopped?:boolean;rows:Capture[];missing:string[]};
export class ProbeSweeps {
 private jobs=new Map<string,Job>();
 constructor(private read:(key:string)=>Promise<Capture>){}
 request(id:string,keys:string[],existing=false,stop=false):Job {
  if(!/^[A-Za-z0-9_-]{1,120}$/.test(id)||!Array.isArray(keys)||!keys.length||keys.length>512||
      keys.some(k=>typeof k!=='string'||!/^[A-Za-z0-9_-]{1,80}:[A-Za-z0-9]$/.test(k))||new Set(keys).size!==keys.length)throw Error('Invalid sweep');
  const now=Date.now();
  for(const [k,j] of this.jobs) if(j.end!==null&&now-j.end>1800000)this.jobs.delete(k);
  const old=this.jobs.get(id);
  if(old){if(JSON.stringify(old.keys)!==JSON.stringify(keys))throw Error('Sweep identity changed');if(stop)old.stopped=true;return old}
  if(existing||stop)throw Error('Sweep lost on device');
  if([...this.jobs.values()].some(j=>j.end===null&&!j.stopped))throw Error('Another sweep is running');
  // Keep bounded receipts without evicting the current run.
  if(this.jobs.size>=512)this.jobs.delete(this.jobs.keys().next().value!);
  const job:Job={id,keys:[...keys],start:now,end:null,rows:[],missing:[]};this.jobs.set(id,job);
  const groups=new Map<string,string[]>();
  for(const k of keys){const b=k.split(':')[0];if(!groups.has(b))groups.set(b,[]);groups.get(b)!.push(k)}
  void Promise.all([...groups.values()].map(async lane=>{for(const k of lane){
    if(job.stopped)break;
    try{const row=await this.read(k);if(row.key!==k||!Number.isFinite(row.raw)||row.raw<=0)throw Error('Invalid frame');job.rows.push(row)}
    catch{job.missing.push(k)}
  }})).then(()=>{job.end=Date.now()});
  return job;
 }
}
