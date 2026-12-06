import {useEffect,useState} from "react";
import {PortalLink} from "../product/PortalLink";
import {supabase} from "../supabase";
type Group={group:string;rules:{id:string;text:string}[]};
type Decision="approve"|"remove";
type Review={rule_id:string;revision:string;decision:Decision};
export function WalkerWateringRules(){
  const [saved,setSaved]=useState<Record<string,Review>>({}),[busy,setBusy]=useState<string|null>(null),[ready,setReady]=useState(false),[problem,error]=useState("");
  const [groups,setGroups]=useState<Group[]>([]);
  useEffect(()=>{let on=true;void (async()=>{const catalog=await supabase.rpc("walker_water_rule_catalog");if(!on)return;if(catalog.error||!Array.isArray(catalog.data)){error("Walker administrator access required.");return}setGroups(catalog.data as Group[]);const r=await supabase.from("walker_water_rule_reviews").select("rule_id,revision,decision");if(!on)return;if(r.error)error("Could not load your rule review.");else {setSaved(Object.fromEntries((r.data as Review[]).map(row=>[row.rule_id,row])));setReady(true);}})();return()=>{on=false}},[]);
  async function choose(id:string,revision:string,value:Decision|null){
    if(busy||!ready)return;setBusy(id);error("");
    try{const t=supabase.from("walker_water_rule_reviews");const r=value?await t.upsert({rule_id:id,revision,decision:value},{onConflict:"reviewer,rule_id"}):await t.delete().eq("rule_id",id);
    if(r.error)throw r.error;setSaved(last=>{const next={...last};if(value)next[id]={rule_id:id,revision,decision:value};else delete next[id];return next})}
    catch{error("Could not save your decision.")}finally{setBusy(null)}
  }
  if(!ready)return <section className="px-page px-new-experiment-page">
    <PortalLink className="px-home-button" to={{view:"walker-new-experiment"}}>← Experiment setup</PortalLink>
    {problem?<p role="alert">{problem}</p>:<p role="status">Checking access…</p>}
  </section>;
  return <section className="px-page px-new-experiment-page wr-review" aria-label="Watering rules">
    <PortalLink className="px-home-button" to={{view:"walker-new-experiment"}}>← Experiment setup</PortalLink>
    <h1 className="px-title">Watering rules</h1>{ready&&<p className="px-subtitle">Your review is saved. Marking a rule for deletion leaves it in effect until the software or controller is updated.</p>}
    {problem&&<p role="alert">{problem}</p>}
    {groups.map(({group,rules})=><details key={group}><summary>{group}</summary><ul>{rules.map(({id,text})=>{const selected=saved[id]?.revision===text?saved[id].decision:null;return <li key={id}>
      <span>{text}</span><div role="group" aria-label={text}>
      <button type="button" className="px-button is-small" aria-pressed={selected==="approve"} disabled={!!busy||!ready} onClick={()=>void choose(id,text,selected==="approve"?null:"approve")}>{selected==="approve"?"Approved":"Approve"}</button>
      <button type="button" className="px-button is-small" aria-pressed={selected==="remove"} disabled={!!busy||!ready} onClick={()=>void choose(id,text,selected==="remove"?null:"remove")}>{selected==="remove"?"Marked for deletion":"Mark for deletion"}</button>
      </div></li>})}</ul></details>)}
  </section>;
}
