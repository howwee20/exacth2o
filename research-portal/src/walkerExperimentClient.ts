import { supabase } from "./supabase";
import { walkerDeviceId, walkerProjectId } from "./walkerObservation";
import type { WalkerPlan, WalkerPortalExperiment, WalkerSensorOption } from "./walkerExperiments";

const columns = "id,project_id,device_id,name,sensor_ids,started_at,created_at,created_by,plan,plan_version";

export async function loadWalkerExperiments() {
  const { data, error } = await supabase.from("walker_portal_experiments").select(columns)
    .eq("project_id", walkerProjectId).eq("device_id", walkerDeviceId).order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as WalkerPortalExperiment[];
}

export async function loadWalkerExperiment(id: string) {
  const { data, error } = await supabase.from("walker_portal_experiments").select(columns)
    .eq("project_id", walkerProjectId).eq("device_id", walkerDeviceId).eq("id", id).single();
  if (error) throw error;
  return data as WalkerPortalExperiment;
}

export async function loadWalkerSensorOptions() {
  const { data, error } = await supabase.from("walker_observation_sensor_metadata")
    .select("source_sensor_id,display_label,position_number,source_pairing_name,sensor_key,board_serial_id")
    .eq("project_id", walkerProjectId).eq("device_id", walkerDeviceId).order("position_number");
  if (error) throw error;
  return (data ?? []) as WalkerSensorOption[];
}

export async function saveWalkerPlan(id: string, version: number, name: string, plan: WalkerPlan) {
  const { data, error } = await supabase.rpc("save_walker_observation_plan", {study_id: id, expected_version: version, study_name: name, design: plan});
  if (error) throw new Error(error.message);
  return data as WalkerPortalExperiment;
}

export async function loadWalkerSetupAccess() {
  const { data, error } = await supabase.rpc("walker_study_setup_access");
  if (error) throw error;
  return data as { can_edit_any: boolean; autopair_ready: boolean; reason: string | null };
}

export async function loadWalkerHistory(id: string) {
  const { data, error } = await supabase.from("walker_experiment_revisions").select("version,name,sensor_ids,plan,recorded_at").eq("study_id", id).order("version", {ascending:false});
  if (error) throw error;
  return data as {version:number; name:string; recorded_at:string; sensor_ids:number[]; plan:WalkerPlan | null}[];
}
