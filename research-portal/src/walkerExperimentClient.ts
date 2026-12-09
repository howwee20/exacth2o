import { supabase } from "./supabase";
import { walkerDeviceId, walkerProjectId } from "./walkerObservation";
import type { WalkerPlan, WalkerPortalExperiment, WalkerPotReservation, WalkerSensorOption } from "./walkerExperiments";

export async function loadWalkerPotReservations(): Promise<WalkerPotReservation[]> {
  const { data, error } = await supabase.rpc("walker_experiment_pot_reservations");
  if (error || !Array.isArray(data)) throw new Error("Could not load the Walker pots in use.");
  return data as WalkerPotReservation[];
}

export async function loadWalkerObservationTeam() {
  const { data, error } = await supabase.rpc("walker_observation_team");
  if (error) throw error;
  return (data ?? []) as { email: string; role: "admin" | "researcher" }[];
}

const columns = "id,project_id,device_id,name,sensor_ids,started_at,created_at,created_by,plan,plan_version";

const lifecycleColumns = ",status,ended_at,recording_state,recording_pauses,recording_stopped_at";

async function readStudies(id?: string) {
  const read = (selected: string) => {
    const query = supabase.from("walker_portal_experiments").select(selected).eq("project_id", walkerProjectId).eq("device_id", walkerDeviceId);
    return (id ? query.eq("id", id) : query).order("created_at", { ascending: true });
  };
  const roster = columns + lifecycleColumns + ",pending_pot_numbers,continues_study_id";
  let result = await read(roster + ",walker_study_probe_matches(source_sensor_id,pot_number,opened_at,closed_at,first_observed_at,field_samples)");
  if(result.error && /walker_study_probe_matches/.test(result.error.message ?? "")) result = await read(roster);
  if(result.error && /pending_pot_numbers|continues_study_id/.test(result.error.message ?? "")) result = await read(columns + lifecycleColumns);
  // Until the lifecycle columns exist in the database the studies still load, as active and recording.
  if (result.error && /status|ended_at|recording_/.test(result.error.message ?? "")) result = await read(columns);
  if (result.error) throw result.error;
  const rows = result.data as unknown;
  return (Array.isArray(rows) ? rows : rows ? [rows] : []) as WalkerPortalExperiment[];
}

export function loadWalkerExperiments() {
  return readStudies();
}

export async function loadWalkerExperiment(id: string) {
  const study = (await readStudies(id)).find(item => item.id === id);
  if (!study) throw new Error("The study is unavailable.");
  return study;
}

export type WalkerStudyAction = "pause" | "resume" | "stop" | "complete" | "archive" | "restore";
/** Changes a study's recording or lifecycle state. Walker has no irrigation, so nothing reaches its controller. */
export async function setWalkerStudyState(id: string, action: WalkerStudyAction) {
  const { data, error } = await supabase.rpc("set_walker_study_state", { study_id: id, requested_action: action });
  if (error) throw new Error(error.message);
  return data as WalkerPortalExperiment;
}

/** Deletes an archived Walker study's record for good. Sensor readings stay with the machine. */
export async function deleteWalkerStudy(id: string) {
  const { error } = await supabase.rpc("delete_walker_study", { study_id: id });
  if (error) throw new Error(error.message);
}

export async function loadWalkerSensorOptions() {
  const { data, error } = await supabase.from("walker_observation_sensor_metadata")
    .select("source_sensor_id,display_label,position_number,source_pairing_name,sensor_key,board_serial_id,quality_flags")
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
  return data as { can_edit_any: boolean; can_open_autopair: boolean; autopair_ready: boolean; reason: string | null };
}

export type WalkerWateringStatus = {
  can_operate: boolean;
  experiment_id: string | null;
  status: "published_sensing" | "activating" | "active" | "activation_failed" | null;
  watering_state: "off" | "controller_managed";
  planned_targets?: Record<string, number | null>;
  targets: Record<string, { vwc: number; open_ms: number }>;
};

export async function loadWalkerWateringStatus(id: string) {
  const { data, error } = await supabase.rpc("walker_experiment_watering_status", { study_id: id });
  if (error) throw new Error(error.message);
  return data as WalkerWateringStatus;
}

export async function loadWalkerHistory(id: string) {
  const { data, error } = await supabase.from("walker_experiment_revisions").select("version,name,sensor_ids,plan,recorded_at").eq("study_id", id).order("version", {ascending:false});
  if (error) throw error;
  return data as {version:number; name:string; recorded_at:string; sensor_ids:number[]; plan:WalkerPlan | null}[];
}
