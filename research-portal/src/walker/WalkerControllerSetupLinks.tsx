import {useEffect,useState} from "react";
import {loadWalkerSetupAccess} from "../walkerExperimentClient";

/** Why controller setup is held on Walker, when it is. */
export function WalkerControllerSetupLinks() {
  const [reason,setReason]=useState<string|null>(null);
  useEffect(()=>{let active=true;
    void loadWalkerSetupAccess().then(access=>{if(active)setReason(access.reason)}).catch(()=>{});
    return ()=>{active=false};
  },[]);
  return reason?<p className="settings-muted" role="status">{reason}</p>:null;
}
