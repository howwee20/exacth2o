import {useEffect,useState} from "react";
import {PortalLink} from "../product/PortalLink";
import {loadWalkerSetupAccess} from "../walkerExperimentClient";
import {supabase} from "../supabase";

export function WalkerControllerSetupLinks() {
  const [reason,setReason]=useState<string|null>(null);
  const [admin,setAdmin]=useState(false);
  useEffect(()=>{let active=true;
    void loadWalkerSetupAccess().then(access=>{if(active)setReason(access.reason)}).catch(()=>{});
    void supabase.rpc("walker_water_rules_admin").then(({data})=>{if(active)setAdmin(data===true)});
    return ()=>{active=false};
  },[]);
  return <>
    <PortalLink className="px-button" to={{view:"walker-new-experiment"}} extra={{setup:"replay",play:"1"}}>Play simulation</PortalLink>
    {admin&&<PortalLink className="px-button" to={{view:"walker-new-experiment"}} extra={{setup:"rules"}}>Watering rules</PortalLink>}
    {reason&&<p className="settings-muted" role="status">{reason}</p>}
  </>;
}
