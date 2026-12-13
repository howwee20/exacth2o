import { supabase } from "./supabase";
import type {
  ExperimentDraft, ExperimentDraftSource,
  ExperimentLaunchResponse,
  ExperimentPreflightResponse
} from "./experimentSpec";
import type {
  PortalExperiment,
  PortalExperimentAssignment,
} from "./experimentRegistry";

type CatalogRow = {
  id: string;
  current_revision_id: string | null;
  current_version: number | null;
  current_spec: ExperimentDraft | null;
  slug: string;
  name: string;
  description: string;
  mode: PortalExperiment["mode"];
  status: PortalExperiment["status"];
  watering_state: PortalExperiment["wateringState"];
  started_at: string | null;
  ended_at: string | null;
  pairing_names: string[] | null;
  assignments: PortalExperimentAssignment[] | null;
};

export type ExperimentArchivePreflight = {
  experiment_id: string;
  experiment_slug: string;
  experiment_name: string;
  mode: PortalExperiment["mode"];
  status: PortalExperiment["status"];
  watering_state: PortalExperiment["wateringState"];
  history_preserved: true;
  review_token: string;
  can_archive: boolean;
  reason: string;
};

export type ExperimentArchiveResponse = {
  experiment_id: string;
  experiment_slug: string;
  experiment_name: string;
  status: "archived";
  history_preserved: true;
};

export class ExperimentRequestError extends Error {
  constructor(message: string, readonly savedExperimentSlug?: string) { super(message); this.name = "ExperimentRequestError"; }
}

async function invokeExperimentBuilder<T>(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke<T>("experiment-builder", { body });
  if (error) {
    const context: unknown = error.context;
    // A request that never got an answer (no connection, a blocked request) carries the failure itself here,
    // not a reply to read.
    if (!(typeof Response !== "undefined" && context instanceof Response)) {
      throw new ExperimentRequestError("Could not reach ExactH2O. Check the connection and try again.");
    }
    const payload = await context.clone().json().catch(() => null) as {
      error?: string;
      validation_messages?: string[];
      experiment_slug?: string;
    } | null;
    if (payload?.validation_messages?.length) {
      throw new Error(payload.validation_messages.join(" "));
    }
    if (payload?.error) throw new ExperimentRequestError(payload.error, payload.experiment_slug);
    throw error;
  }
  if (!data) throw new Error("Experiment builder returned no data.");
  return data;
}

const catalogColumns = "id,current_revision_id,current_version,current_spec,slug,name,description,mode,status,watering_state,started_at,ended_at,pairing_names,assignments";
const recordingColumns = ",recording_state,recording_pauses,recording_stopped_at";
type RecordingRow = { recording_state?: PortalExperiment["recordingState"]; recording_pauses?: PortalExperiment["recordingPauses"]; recording_stopped_at?: string | null };

async function readExperiments(view: "portal_experiment_catalog" | "portal_experiment_archive", projectId: string, slug?: string) {
  const read = (columns: string) => {
    const query = supabase.from(view).select(columns).eq("project_id", projectId);
    return (slug ? query.eq("slug", slug) : query).order("created_at", { ascending: true });
  };
  // Whether watering is paused is read beside the catalog. Without it the experiments still load, as not paused.
  const pausedRead = supabase.from("portal_experiment_lifecycle").select("id,watering_paused_at").eq("project_id", projectId).not("watering_paused_at", "is", null)
    .then(found => new Map(((found.error ? [] : found.data ?? []) as { id: string; watering_paused_at: string }[]).map(row => [row.id, row.watering_paused_at])), () => new Map<string, string>());
  let result = await read(catalogColumns + recordingColumns);
  // Until the recording columns exist in the database the experiments still load, as always recording.
  if (result.error && /recording_/.test(result.error.message ?? "")) result = await read(catalogColumns);
  if (result.error) throw result.error;
  const paused = await pausedRead;

  return ((result.data ?? []) as unknown as (CatalogRow & RecordingRow)[]).map<PortalExperiment>((row) => ({
    id: row.slug,
    databaseId: row.id,
    currentRevisionId: row.current_revision_id ?? undefined,
    currentVersion: row.current_version ?? undefined,
    currentSpec: row.current_spec ?? undefined,
    name: row.name,
    shortDescription: row.description,
    mode: row.mode,
    status: row.status,
    wateringState: row.watering_state,
    groupNames: [],
    pairingNames: row.pairing_names ?? [],
    assignments: row.assignments ?? [],
    startedAt: row.started_at ?? undefined,
    endedAt: row.ended_at ?? undefined,
    recordingState: row.recording_state ?? "recording",
    recordingPauses: Array.isArray(row.recording_pauses) ? row.recording_pauses : [],
    recordingStoppedAt: row.recording_stopped_at ?? undefined,
    wateringPausedAt: paused.get(row.id),
  }));
}

export type FinishedExperiment = { id: string; slug: string; name: string; status: "completed" | "archived"; endedAt: string | null; potCount: number };
/** A system's completed and archived experiments, newest first, for its archive on Home. */
export async function countFinishedExperiments(projectId:string, excludeIds: readonly string[] = []):Promise<number> {
  const query = supabase.from("portal_experiment_lifecycle").select("id",{count:"exact",head:true})
    .eq("project_id",projectId).or(`status.in.(completed,archived),ended_at.lte.${new Date().toISOString()}`);
  const {count,error}=await (excludeIds.length ? query.not("id", "in", `(${excludeIds.join(",")})`) : query);
  if(error || count==null) throw new Error("Archive count unavailable");
  return count;
}
export async function loadFinishedExperiments(projectId: string): Promise<FinishedExperiment[]> {
  // Finished means completed, archived, or past its recorded end.
  const { data, error } = await supabase.from("portal_experiment_lifecycle").select("id,slug,name,status,ended_at,pot_count")
    .eq("project_id", projectId).or(`status.in.(completed,archived),ended_at.lte.${new Date().toISOString()}`).order("ended_at", { ascending: false });
  if (!error) {
    return ((data ?? []) as { id: string; slug: string; name: string; status: string; ended_at: string | null; pot_count: number | null }[])
      .map(row => ({ id: row.id, slug: row.slug, name: row.name, status: row.status === "archived" ? "archived" : "completed", endedAt: row.ended_at, potCount: row.pot_count ?? 0 }));
  }
  // Before that view exists the same records are read from the catalog and the archive.
  const [catalog, archive] = await Promise.all([readExperiments("portal_experiment_catalog", projectId), readExperiments("portal_experiment_archive", projectId)]);
  const nowMs = Date.now();
  return [...catalog, ...archive]
    .filter(item => item.status === "completed" || item.status === "archived" || (item.endedAt != null && Date.parse(item.endedAt) <= nowMs))
    .map(item => ({ id: item.databaseId ?? item.id, slug: item.id, name: item.name, status: item.status === "archived" ? "archived" as const : "completed" as const,
      endedAt: item.endedAt ?? null, potCount: item.pairingNames.length }))
    .sort((a, b) => Date.parse(b.endedAt ?? "") - Date.parse(a.endedAt ?? "") || a.name.localeCompare(b.name));
}

export type WateringAction = "start_watering" | "stop_watering" | "pause" | "resume" | "stop";
export type WateringReviewPot = {
  pairing_name: string; pot_number: number; watering_before: boolean; target_before: number | null; watering_after: boolean;
  target_after: number | null; planned_target: number | null; valve_open_seconds: number | null; changes: boolean;
  /** How the pot's sensor was assigned: a saved measured response, by order, or not recorded. */
  sensor: "matched" | "by_order" | "not_recorded";
};
export type WateringReview = {
  experiment_id: string; experiment_slug: string; experiment_name: string; watering_action: WateringAction;
  can_apply: boolean; reason: string; command_count: number; controller_pauses: boolean; watering_changes: boolean;
  recording_stops: boolean; watering_after: "on" | "off"; pots: WateringReviewPot[]; review_token: string;
};

/** What a watering change would do. Nothing is changed and nothing is sent to a controller. */
export function reviewExperimentWatering(projectId: string, experimentId: string, action: WateringAction, targets?: Record<string, number | null>, pulseSeconds?: number) {
  return invokeExperimentBuilder<WateringReview>({ action: "watering_preflight", project_id: projectId, experiment_id: experimentId, watering_action: action, targets, pulse_seconds: pulseSeconds });
}

/** Applies the reviewed watering change. The controller receives it as a reviewed plan, the same way an edit does. */
export function applyExperimentWatering({ projectId, experimentId, action, targets, pulseSeconds, reviewToken }: {
  projectId: string; experimentId: string; action: WateringAction; targets?: Record<string, number | null>; pulseSeconds?: number; reviewToken: string;
}) {
  return invokeExperimentBuilder<{ experiment_id: string; command_count: number; status: "applying" | "applied"; recording_state: string }>({
    action: "watering_apply", project_id: projectId, experiment_id: experimentId, watering_action: action, targets, pulse_seconds: pulseSeconds, review_token: reviewToken, confirm: true,
  });
}

export function loadPortalExperimentCatalog(projectId: string) {
  return readExperiments("portal_experiment_catalog", projectId);
}

/** An archived experiment, for a saved link to it. Nothing when there is none or it cannot be read. */
export async function loadArchivedExperiment(projectId: string, slug: string) {
  try { return (await readExperiments("portal_experiment_archive", projectId, slug))[0] ?? null; } catch { return null; }
}

/** Pauses, resumes or stops the experiment's recording. Watering and the controller are not touched. */
export async function setExperimentRecording(projectId: string, experimentId: string, action: "pause" | "resume" | "stop") {
  const { error } = await supabase.rpc("set_experiment_recording", {
    requested_project_id: projectId, requested_experiment_id: experimentId, requested_action: action,
  });
  if (error) throw new Error(error.message);
}

export type ExperimentLifecyclePreflight = {
  experiment_id: string;
  experiment_slug: string;
  experiment_name: string;
  lifecycle_action: "complete" | "restore";
  ended_at?: string | null;
  can_apply: boolean;
  reason: string;
  review_token: string;
};

/** Checks whether an experiment can be completed (or an archived one restored) and returns the token that approves it. */
export function preflightExperimentLifecycle(projectId: string, experiment: string, lifecycleAction: "complete" | "restore") {
  return invokeExperimentBuilder<ExperimentLifecyclePreflight>({
    action: "lifecycle_preflight", project_id: projectId, experiment, lifecycle_action: lifecycleAction,
  });
}

export function applyExperimentLifecycle({ projectId, experiment, experimentId, reviewToken, lifecycleAction }: {
  projectId: string; experiment: string; experimentId: string; reviewToken: string; lifecycleAction: "complete" | "restore";
}) {
  return invokeExperimentBuilder<{ experiment_id: string; status: string }>({
    action: "lifecycle_apply", project_id: projectId, experiment, experiment_id: experimentId,
    review_token: reviewToken, lifecycle_action: lifecycleAction, confirm: true,
  });
}

/** Deletes an archived experiment's record for good, after the server confirms it is archived. Sensor readings stay with the machine. */
export async function deleteArchivedExperiment(projectId: string, experiment: string) {
  const review = await invokeExperimentBuilder<{ experiment_id: string; experiment_slug: string; can_apply: boolean; reason: string; review_token: string }>({
    action: "delete_preflight", project_id: projectId, experiment,
  });
  if (!review.can_apply) throw new Error(review.reason ? `${review.reason} · not deleted` : "Not deleted");
  await invokeExperimentBuilder<{ experiment_id: string }>({
    action: "delete", project_id: projectId, experiment: review.experiment_slug, experiment_id: review.experiment_id, review_token: review.review_token, confirm: true,
  });
}

export function preflightExperimentArchive(
  projectId: string,
  experiment: string,
) {
  return invokeExperimentBuilder<ExperimentArchivePreflight>({
    action: "archive_preflight",
    project_id: projectId,
    experiment,
  });
}

export function archiveExperiment({
  projectId,
  experiment,
  experimentId,
  reviewToken,
}: {
  projectId: string;
  experiment: string;
  experimentId: string;
  reviewToken: string;
}) {
  return invokeExperimentBuilder<ExperimentArchiveResponse>({
    action: "archive",
    project_id: projectId,
    experiment,
    experiment_id: experimentId,
    review_token: reviewToken,
    confirm: true,
  });
}

export function preflightExperiment({
  projectId,
  draft,
  inventoryUpdatedAt,
  experimentId,
  expectedRevisionId,
}: {
  projectId: string;
  draft: ExperimentDraft;
  inventoryUpdatedAt: string;
  experimentId?: string;
  expectedRevisionId?: string;
}) {
  return invokeExperimentBuilder<ExperimentPreflightResponse>({
    action: experimentId ? "edit_preflight" : "preflight",
    project_id: projectId,
    draft,
    inventory_updated_at: inventoryUpdatedAt,
    experiment_id: experimentId,
    expected_revision_id: expectedRevisionId,
  });
}

export function launchExperiment({
  projectId,
  draft,
  inventoryUpdatedAt,
  source,
  model,
  promptFingerprint,
  reviewedConfigHash,
  experimentId,
  expectedRevisionId,
}: {
  projectId: string;
  draft: ExperimentDraft;
  inventoryUpdatedAt: string;
  source: ExperimentDraftSource;
  model: string | null;
  promptFingerprint: string | null;
  reviewedConfigHash: string;
  experimentId?: string;
  expectedRevisionId?: string;
}) {
  return invokeExperimentBuilder<ExperimentLaunchResponse>({
    action: experimentId ? "edit_apply" : "launch",
    project_id: projectId,
    draft,
    inventory_updated_at: inventoryUpdatedAt,
    source,
    model,
    prompt_fingerprint: promptFingerprint,
    reviewed_config_hash: reviewedConfigHash,
    experiment_id: experimentId,
    expected_revision_id: expectedRevisionId,
    confirm: true,
  });
}
