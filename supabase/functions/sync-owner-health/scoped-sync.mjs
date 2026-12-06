import {anySecretMatches} from "../_shared/secret-compare.mjs";
import {isProjectId} from "../_shared/machines.mjs";

// A field executor can request health refreshes for its own installation only.
// Fleet scheduling keeps its separate server-only authorization.
export async function scopedSync(admin, request, token, env) {
  const {project_id:project,device_id:device}=request??{};
  if (!isProjectId(project)||typeof device!=="string"||!device||device.length>200||typeof token!=="string"||token.length<32||token.length>256) return false;
  const {data,error}=await admin.from("machine_installations").select("reader_secret").eq("project_id",project).eq("device_id",device).maybeSingle();
  if(error||!data||!/^EXACTH2O_[A-Z0-9_]{1,48}$/.test(data.reader_secret??""))return false;
  const name=data.reader_secret+"_SYNC";
  return anySecretMatches([token],[env[name]]);
}
