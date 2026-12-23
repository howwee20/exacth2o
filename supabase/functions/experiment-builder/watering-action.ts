// Start and Stop automatic watering, and Pause, Resume and Stop, for one experiment on any system.
//
// "watering_preflight" answers with what would change: every pot, its target, how its sensor was assigned, and the
// reviewed controller plan. "watering_apply" does it, and only for the plan that was reviewed. The plan is attached by
// request_experiment_watering_change and each command is then queued through create-control-command, the same
// path an experiment edit takes. Nothing here talks to a controller.
import { compileControlPlan, controllerCommandChannelIssue } from "./experiment-policy.mjs";
import { clean, isUuid, record, sha256 } from "./request-utils.mjs";
import {
  pulseSecondsOrNull,
  reviewedState,
  sensorProvenance,
  studyDraft,
  wateringAction,
  wateringDraft,
  wateringReview,
} from "./watering-policy.mjs";

// deno-lint-ignore no-explicit-any
type Loose = any;
export type PlanCommand = {
  label: string;
  command_type: string;
  payload: Record<string, unknown>;
  confirm: boolean;
  client_request_id: string;
};
export type WateringContext = {
  /** Service-role database client. */
  admin: Loose;
  body: Record<string, unknown>;
  projectId: string;
  role: "admin" | "researcher";
  userId: string;
  configState: { device_id: string; updated_at: string; config_hash: string };
  inventory: Loose[];
  verifyWalkerStart?: boolean;
  /** Queues one command of the reviewed plan through create-control-command. */
  enqueue: (command: PlanCommand, link: {
    experimentId: string;
    batchId: string;
    dependsOnCommandId: string | null;
    operationId: string;
    intent: string;
  }) => Promise<{ id: string | null; error: string | null }>;
  ledger: {
    ensureApprovedOperation: (admin: Loose, input: Loose) => Promise<{ id: string }>;
    linkOperationResource: (admin: Loose, input: Loose) => Promise<unknown>;
    markOperationCompleted: (admin: Loose, input: Loose) => Promise<unknown>;
    markOperationFailed: (admin: Loose, input: Loose) => Promise<unknown>;
  };
};
type Answer = { status: number; body: Record<string, unknown> };

const intents: Record<string, string> = {
  start_watering: "Start automatic watering for",
  stop_watering: "Stop automatic watering for",
  pause: "Pause watering for",
  resume: "Resume watering for",
  stop: "Stop",
};

async function channelCode(admin: Loose, projectId: string, deviceId: string) {
  const [tokens, quarantine, executor] = await Promise.all([
    admin.from("device_control_tokens").select("id,enabled,revoked_at,disabled_reason")
      .eq("project_id", projectId).eq("device_id", deviceId),
    admin.from("device_control_quarantines").select("active,reason")
      .eq("project_id", projectId).eq("device_id", deviceId).maybeSingle(),
    admin.from("device_control_executor_status")
      .select("executor_version,dry_run,sync_ready,local_api_reachable,controller_state,observed_at")
      .eq("project_id", projectId).eq("device_id", deviceId).maybeSingle(),
  ]);
  if (tokens.error || quarantine.error || executor.error) return "CONTROLLER_COMMAND_CHANNEL_UNKNOWN";
  const issue = controllerCommandChannelIssue(tokens.data, quarantine.data, executor.data);
  if (issue) return issue.code;
  const version = /^exacth2o-control-executor\/(\d+)\.(\d+)\.\d+(?:\+.*)?$/.exec(executor.data?.executor_version ?? "");
  if (!version || !(+version[1] > 0 || +version[2] >= 7) ||
      String(executor.data.controller_state).toUpperCase() !== "RUNNING") return "CONTROLLER_LIVE_SETUP_REQUIRED";
  return null;
}

export async function handleWateringAction(context: WateringContext): Promise<Answer> {
  const { admin, body, projectId, role, userId, configState, inventory } = context;
  const applying = body.action === "watering_apply";
  const action = wateringAction(body.watering_action);
  const experimentId = clean(body.experiment_id, 80);
  if (!action || !isUuid(experimentId)) {
    return { status: 400, body: { error: "Choose an experiment and a watering action." } };
  }

  const { data: experiment, error: experimentError } = await admin
    .from("experiments")
    .select(
      "id,project_id,slug,name,description,mode,status,watering_state,current_revision_id,created_by,updated_at,visible_to_roles,recording_state,watering_paused_at,watering_paused_policy",
    )
    .eq("project_id", projectId)
    .eq("id", experimentId)
    .maybeSingle();
  if (experimentError) return { status: 503, body: { error: "Experiment records are unavailable." } };
  const visible = experiment && (role === "admin" ||
    (Array.isArray(experiment.visible_to_roles) && experiment.visible_to_roles.includes(role)));
  if (!visible) return { status: 404, body: { error: "Experiment not found." } };

  const [revision, assignments, runs] = await Promise.all([
    admin.from("experiment_revisions").select("id,spec").eq("id", experiment.current_revision_id).maybeSingle(),
    admin.from("experiment_assignments")
      .select("pairing_name,zone,pot_number,crop,treatment,block,substrate,target_vwc_percent,measurement_interval_minutes,notes,sensor_key_snapshot")
      .eq("revision_id", experiment.current_revision_id),
    // How each sensor was assigned is read from this system's own saved AutoPair runs. Only the matches are read.
    admin.from("rhee_discovery_runs").select("setup,field_continuation,matches:progress->matches")
      .eq("project_id", projectId).eq("device_id", configState.device_id),
  ]);
  if (revision.error || !revision.data || assignments.error || !assignments.data?.length) {
    return { status: 503, body: { error: "The experiment plan is unavailable." } };
  }

  // A pulse length is optional. One that is sent must be one the editors accept.
  const asksPulse = action === "start_watering" && body.pulse_seconds !== undefined && body.pulse_seconds !== null;
  const pulseSeconds = asksPulse ? pulseSecondsOrNull(body.pulse_seconds) : null;
  if (asksPulse && pulseSeconds === null) {
    return { status: 400, body: { error: "Enter a pulse from 1 to 120 seconds." } };
  }
  const base = studyDraft(experiment, revision.data.spec, assignments.data, inventory);
  const next = wateringDraft(base, action, {
    targets: action === "start_watering" ? record(body.targets) : null,
    pulseSeconds,
    pausedPolicy: experiment.watering_paused_policy,
  });
  const compiled = compileControlPlan(next, inventory);
  const plan = compiled.plan;
  const { data: fieldTrials, error: fieldError } = context.verifyWalkerStart
    ? await admin.from("walker_study_autopair_trials").select("pot_number,match:evidence->accepted_match")
      .eq("project_id", projectId).eq("device_id", configState.device_id).eq("study_id", experimentId)
    : { data: [], error: null };
  const fieldMatches = (fieldTrials ?? []).flatMap((item: { pot_number: number; match?: { field_confirmed?: boolean; probe?: string } }) =>
    item.match?.field_confirmed && item.match.probe ? [{ pot: item.pot_number, key: item.match.probe }] : []);
  const savedRuns = runs.error ? [] : (runs.data ?? []).map((run: Loose) => ({ ...run, progress: { matches: run.matches } }));
  if (fieldMatches.length) savedRuns.push({ field_continuation: { field: fieldMatches } });
  const provenance = sensorProvenance(
    assignments.data.map((row: Loose) => ({
      pairing_name: row.pairing_name,
      pot_number: row.pot_number,
      sensor_key: row.sensor_key_snapshot,
    })),
    savedRuns,
  );
  let startBlocker: string | undefined;
  if (context.verifyWalkerStart && (action === "start_watering" || action === "resume")) {
    const { data, error } = await admin.rpc("walker_watering_start_blocker", { study_id: experimentId });
    if (error) return { status: 503, body: { error: "Walker watering readiness is unavailable." } };
    startBlocker = typeof data === "string" ? data : undefined;
    if (!startBlocker && next.assignments.some((assignment: { watering_enabled: boolean; target_vwc_percent: number | null }) =>
      assignment.watering_enabled && (!Number.isInteger(assignment.target_vwc_percent) || Number(assignment.target_vwc_percent) < 1)
    )) startBlocker = "Enter a whole-number VWC target from 1% to 80%.";
  }
  const code = plan?.commands.length ? await channelCode(admin, projectId, configState.device_id) : null;
  const review = wateringReview({
    action,
    experiment,
    base,
    next: compiled.draft,
    plan,
    inventory,
    provenance,
    channelCode: code,
    messages: startBlocker ? [startBlocker, ...compiled.messages] : compiled.messages,
  });
  const reviewToken = await sha256(reviewedState({
    action,
    experiment,
    configHash: configState.config_hash,
    next: compiled.draft,
    plan,
    actorId: userId,
  }));

  if (!applying) {
    return {
      status: 200,
      body: {
        experiment_id: experiment.id,
        experiment_slug: experiment.slug,
        experiment_name: experiment.name,
        watering_action: action,
        status: experiment.status,
        watering_state: experiment.watering_state,
        recording_state: experiment.recording_state,
        watering_paused_at: experiment.watering_paused_at ?? null,
        sensor_provenance_recorded: !runs.error || (!fieldError && fieldMatches.length > 0),
        ...review,
        review_token: reviewToken,
      },
    };
  }

  if (!review.can_apply || !plan) return { status: 409, body: { error: review.reason || "No change was made." } };
  if (body.confirm !== true || clean(body.review_token, 128) !== reviewToken) {
    return { status: 409, body: { error: "Review this change again." } };
  }

  const intent = `${intents[action]} ${experiment.name}.`;
  let operation;
  try {
    operation = await context.ledger.ensureApprovedOperation(admin, {
      projectId,
      userId,
      capabilityId: plan.commands.length ? "experiment.edit" : "experiment.lifecycle",
      idempotencyKey: `watering:${reviewToken}`,
      intent,
      specification: {
        experiment_id: experiment.id,
        experiment_name: experiment.name,
        watering_action: action,
        control_plan: plan,
        reviewed_config_hash: configState.config_hash,
      },
      verificationRequired: false,
      metadata: { source: "portal" },
    });
  } catch {
    return { status: 500, body: { error: "The approved change could not be recorded." } };
  }

  const { data: requested, error: requestError } = await admin.rpc("request_experiment_watering_change", {
    requested_experiment_id: experiment.id,
    requested_actor_id: userId,
    expected_revision_id: experiment.current_revision_id,
    requested_action: action,
    // Anything an earlier plan kept that this draft does not describe stays with the plan.
    reviewed_spec: { ...record(revision.data.spec), ...compiled.draft },
    compiled_plan: plan,
    expected_inventory_updated_at: configState.updated_at,
    expected_config_hash: configState.config_hash,
  });
  if (requestError) {
    await context.ledger.markOperationFailed(admin, {
      operationId: operation.id,
      projectId,
      errorCode: "watering_change_failed",
      errorMessage: requestError.message,
    });
    return { status: 409, body: { error: requestError.message } };
  }
  const result = record(Array.isArray(requested) ? requested[0] : requested);
  const planId = clean(result.plan_id, 80) || null;
  const batchId = clean(result.batch_id, 80) || null;
  await context.ledger.linkOperationResource(admin, {
    operationId: operation.id,
    projectId,
    resourceType: "experiment",
    resourceId: experiment.id,
  });

  // Only a plan the database attached may be queued, one reviewed step at a time.
  const commandIds: string[] = [];
  if (planId && batchId) {
    await context.ledger.linkOperationResource(admin, {
      operationId: operation.id,
      projectId,
      resourceType: "control_plan",
      resourceId: planId,
    });
    let dependsOnCommandId: string | null = null;
    for (const command of plan.commands as PlanCommand[]) {
      const queued = await context.enqueue(command, {
        experimentId: experiment.id,
        batchId,
        dependsOnCommandId,
        operationId: operation.id,
        intent,
      });
      if (!queued.id) {
        const failure = queued.error || "Controller command could not be queued.";
        await admin.rpc("mark_experiment_activation_enqueue_failed", {
          requested_plan_id: planId,
          failure_message: failure,
        });
        await context.ledger.markOperationFailed(admin, {
          operationId: operation.id,
          projectId,
          errorCode: "controller_enqueue_failed",
          errorMessage: failure,
        });
        return {
          status: 409,
          body: { error: `Not applied. ${failure}`, experiment_id: experiment.id, experiment_slug: experiment.slug },
        };
      }
      commandIds.push(queued.id);
      dependsOnCommandId = queued.id;
    }
  }
  if (!commandIds.length) {
    await context.ledger.markOperationCompleted(admin, {
      operationId: operation.id,
      projectId,
      summary: `${intent} No controller change was needed.`,
      evidence: { experiment_id: experiment.id, plan_id: planId, watering_action: action },
    });
  }
  return {
    status: 200,
    body: {
      operation_id: operation.id,
      experiment_id: experiment.id,
      experiment_slug: experiment.slug,
      watering_action: action,
      plan_id: planId,
      batch_id: batchId,
      command_ids: commandIds,
      command_count: commandIds.length,
      recording_state: clean(result.recording_state, 20) || experiment.recording_state,
      status: commandIds.length ? "applying" : "applied",
    },
  };
}
