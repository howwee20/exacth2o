import type {DiscoveryRun} from "./RheeDiscovery";
import type {ExperimentDraft} from "./experimentSpec";
import type {AlertDraft} from "./phoneAlerts/MoistureAlerts";

export function completeMatches(run:DiscoveryRun){
  const pots=new Set(run.setup.pots.map(p=>p.pot));
  return pots.size>0 && pots.size===run.setup.pots.length && !run.missing.length && !run.unconfirmed?.length &&
    run.matches.length===pots.size && new Set(run.matches.map(m=>m.pot)).size===pots.size &&
    new Set(run.matches.map(m=>m.sensorKey)).size===pots.size && run.matches.every(m=>pots.has(m.pot)&&m.sensorKey&&m.name&&m.valveKey);
}

type Intent = {draft:ExperimentDraft;alerts?:AlertDraft;phase:"pairing"|"applying"|"creating"|"created";slug?:string};
const key=(project:string,device:string,id:string)=>JSON.stringify(["autopair-create-v1",project,device,id]);
export function rememberCreation(project:string,device:string,id:string,intent:Intent|null){
  try{if(intent)sessionStorage.setItem(key(project,device,id),JSON.stringify(intent));else sessionStorage.removeItem(key(project,device,id));}catch{/* Storage can be disabled. The current form still works. */}
}
export function readCreation(project:string,device:string,id:string):Intent|null{
  try{return JSON.parse(sessionStorage.getItem(key(project,device,id))??"null");}catch{return null;}
}
