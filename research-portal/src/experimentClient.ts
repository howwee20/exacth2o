import { supabase } from "./supabase";
import type {
  ExperimentDraft,
  ExperimentDraftResponse,
  ExperimentDraftSource,
  ExperimentLaunchResponse,
  ExperimentPreflightResponse,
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
    const context = error.context as Response | undefined;
    if (context) {
      const payload = await context.clone().json().catch(() => null) as {
        error?: string;
        validation_messages?: string[];
        experiment_slug?: string;
      } | null;
      if (payload?.validation_messages?.length) {
        throw new Error(payload.validation_messages.join(" "));
      }
      if (payload?.error) throw new ExperimentRequestError(payload.error, payload.experiment_slug);
    }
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
  let result = await read(catalogColumns + recordingColumns);
  // Until the recording columns exist in the database the experiments still load, as always recording.
  if (result.error && /recording_/.test(result.error.message ?? "")) result = await read(catalogColumns);
  if (result.error) throw result.error;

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
  }));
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

export function draftExperiment(
  projectId: string,
  prompt: string,
  currentDraft?: ExperimentDraft,
) {
  return invokeExperimentBuilder<ExperimentDraftResponse>({
    action: currentDraft ? "revise" : "draft",
    project_id: projectId,
    prompt,
    current_draft: currentDraft,
  });
}

export type ExperimentLifecyclePreflight = {
  experiment_id: string;
  experiment_slug: string;
  experiment_name: string;
  lifecycle_action: "complete" | "restore";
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
