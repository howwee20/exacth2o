import {useEffect,useState} from "react";
import {PortalLink} from "../product/PortalLink";
import {usePortalQueryValue} from "../portalRoute";
import {supabase} from "../supabase";
import {autoPairPolicy} from "../../../supabase/functions/_shared/two-sweep.mjs";
import {DEFAULT_VWC_WATERING_PULSE_SECONDS} from "../../../supabase/functions/_shared/watering-rule.mjs";
type Group={group:string;rules:{id:string;text:string}[]};
type Decision="approve"|"remove";
type Review={rule_id:string;revision:string;decision:Decision};
export function WalkerWateringRules(){
  const internal=usePortalQueryValue("reference")==="1";
  const [saved,setSaved]=useState<Record<string,Review>>({}),[busy,setBusy]=useState<string|null>(null),[ready,setReady]=useState(false),[problem,error]=useState("");
  const [groups,setGroups]=useState<Group[]>([]);
  useEffect(()=>{let on=true;setReady(false);error("");void (async()=>{const catalog=await supabase.rpc("walker_water_rule_catalog");if(!on)return;if(catalog.error||!Array.isArray(catalog.data)){error("Walker administrator access required.");return}setGroups(catalog.data as Group[]);if(!internal){setReady(true);return}const r=await supabase.from("walker_water_rule_reviews").select("rule_id,revision,decision");if(!on)return;if(r.error)error("Could not load your rule review.");else {setSaved(Object.fromEntries((r.data as Review[]).map(row=>[row.rule_id,row])));setReady(true);}})();return()=>{on=false}},[internal]);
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
  if(!internal)return <section className="px-page px-new-experiment-page wr-review" aria-label="Watering rules">
    <PortalLink className="px-home-button" to={{view:"walker-new-experiment"}}>← Experiment setup</PortalLink>
    <h1 className="px-title">Watering rules</h1>
    <ol>{[
      "One valve opens at a time.",
      "Manual watering allows up to 60 seconds per outlet and 120 seconds per command.",
      "Manual commands have a 60-second cooldown.",
      "The Pi closes the valve itself, even if the network drops.",
      "Live experiments reserve their pots, probes and valves.",
      `AutoPair defaults to ${autoPairPolicy.pulseSeconds} seconds per pulse. After the valve closes, wait 60 seconds, then run two sweeps.`,
      "Exactly one unassigned probe must rise by at least 0.30 VWC points above its baseline on both sweeps. The baseline is the average of its two pre-pulse readings.",
      "An unclear result holds the pot. AutoPair never re-waters it on its own.",
      `Automatic VWC watering defaults to ${DEFAULT_VWC_WATERING_PULSE_SECONDS} seconds per pulse, with a maximum of two pulses per hour per pot.`,
      "Viewers cannot water."
    ].map(line=><li key={line}>{line}</li>)}</ol>
    <PortalLink className="px-button" to={{view:"walker-new-experiment"}} extra={{setup:"rules",reference:"1"}}>Internal reference</PortalLink>
  </section>;
  return <section className="px-page px-new-experiment-page wr-review" aria-label="Watering rules">
    <PortalLink className="px-home-button" to={{view:"walker-new-experiment"}}>← Experiment setup</PortalLink>
    <PortalLink className="px-button" to={{view:"walker-new-experiment"}} extra={{setup:"rules"}}>Watering rules</PortalLink>
    <h1 className="px-title">Internal reference</h1>{ready&&<p className="px-subtitle">Your review is saved. Marking a rule for deletion leaves it in effect until the software or controller is updated.</p>}
    {problem&&<p role="alert">{problem}</p>}
    {groups.map(({group,rules})=><details key={group}><summary>{group}</summary><ul>{rules.map(({id,text})=>{const selected=saved[id]?.revision===text?saved[id].decision:null;return <li key={id}>
      <span>{text}</span><div role="group" aria-label={text}>
      <button type="button" className="px-button is-small" aria-pressed={selected==="approve"} disabled={!!busy||!ready} onClick={()=>void choose(id,text,selected==="approve"?null:"approve")}>{selected==="approve"?"Approved":"Approve"}</button>
      <button type="button" className="px-button is-small" aria-pressed={selected==="remove"} disabled={!!busy||!ready} onClick={()=>void choose(id,text,selected==="remove"?null:"remove")}>{selected==="remove"?"Marked for deletion":"Mark for deletion"}</button>
      </div></li>})}</ul></details>)}
  </section>;
}
