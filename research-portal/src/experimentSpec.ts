import { wateringFields } from "../../supabase/functions/_shared/watering-rule.mjs";
import type { PairingRow } from "./types";
import type { PortalExperiment } from "./experimentRegistry";

export type ExperimentBuilderMode = "controlled" | "observation" | "calibration";
export type ExperimentDraftSource = "manual" | "natural_language";

export type ExperimentDraftAssignment = {
  pairing_name: string;
  crop: string | null;
  treatment: string | null;
  block: string | null;
  substrate: string | null;
  watering_enabled: boolean;
  target_vwc_percent: number | null;
  valve_open_seconds: number | null;
  measurement_interval_minutes: number | null;
  notes: string | null;
};

export type ExperimentDraft = {
  bench_calibration_name?: string;
  name: string;
  description: string;
  mode: ExperimentBuilderMode;
  start_date: string | null;
  assignments: ExperimentDraftAssignment[];
  visibility_roles: Array<"admin" | "researcher">;
  controller_changes_requested: boolean;
  questions: string[];
};

export type ExperimentControlChange = {
  pairing_names: string[];
  watering_enabled: boolean;
  target_vwc_percent: number | null;
  valve_open_seconds: number | null;
  measurement_interval_minutes: number;
  previous: Array<{
    pairing_name: string;
    watering_enabled: boolean;
    target_vwc_percent: number | null;
    valve_open_seconds: number;
    measurement_interval_minutes: number;
  }>;
};

export type ExperimentControlPlan = {
  requires_controller_stop: boolean;
  final_controller_state: "running";
  change_count: number;
  pairing_count: number;
  changes: ExperimentControlChange[];
  commands: Array<{
    label: string;
    command_type: "update_system_state" | "bulk_update_pairings";
    payload: Record<string, unknown>;
    confirm: boolean;
    client_request_id: string;
  }>;
};

export type ExperimentPreflightResponse = {
  draft: ExperimentDraft;
  plan: ExperimentControlPlan;
  inventory_updated_at: string;
  config_hash: string;
  validation_messages: string[];
};

export type ExperimentLaunchResponse = {
  operation_id: string;
  experiment_id: string;
  experiment_slug: string;
  plan_id: string | null;
  batch_id: string | null;
  command_ids: string[];
  status: "active" | "activating";
};

export function emptyExperimentDraft(): ExperimentDraft {
  return {
    name: "",
    description: "",
    mode: "controlled",
    start_date: null,
    assignments: [],
    visibility_roles: ["admin", "researcher"],
    controller_changes_requested: false,
    questions: [],
  };
}

/**
 * A pot's current controller watering, as the experiment editor shows it. One rule decides on/off
 * (supabase/functions/_shared/watering-rule.mjs): an off pot opens as off and saves as off, and a
 * 0 s opening is never raised to 1 s. The 0.5 min interval floor only keeps the field inside the
 * editor's range; it never turns watering on.
 */
export function currentWateringAssignment(pairing: Pick<PairingRow, "wtc_percent_limit" | "valve_open_time_ms" | "measurement_interval_ms">) {
  const fields = wateringFields(pairing);
  return {
    watering_enabled: fields.on,
    target_vwc_percent: fields.targetPercent,
    valve_open_seconds: fields.openSeconds,
    measurement_interval_minutes: Math.max(0.5, pairing.measurement_interval_ms / 60_000),
  };
}

export function manualExperimentDraft(
  pairings: PairingRow[],
  selectedNames: Iterable<string> = [],
): ExperimentDraft {
  const selected = new Set(selectedNames);
  const assignments = pairings
    .filter((pairing) => selected.has(pairing.name))
    .map((pairing) => ({
      pairing_name: pairing.name,
      crop: null,
      treatment: null,
      block: null,
      substrate: null,
      ...currentWateringAssignment(pairing),
      notes: null,
    }));

  return {
    ...emptyExperimentDraft(),
    assignments,
  };
}

export function experimentDraftFromPortalExperiment(
  experiment: PortalExperiment,
  pairings: PairingRow[],
): ExperimentDraft {
  const currentAssignments = (
    experiment.currentSpec as Partial<ExperimentDraft> | null | undefined
  )?.assignments;
  if (experiment.currentSpec && Array.isArray(currentAssignments)) {
    return {
      ...emptyExperimentDraft(),
      ...experiment.currentSpec,
      name: experiment.name,
      description: experiment.shortDescription,
      mode: experiment.mode,
      assignments: currentAssignments.map((assignment) => ({ ...assignment })),
      visibility_roles: ["admin", "researcher"],
      questions: [],
    };
  }

  const assignmentsByName = new Map(
    (experiment.assignments ?? []).map((assignment) => [assignment.pairing_name, assignment]),
  );
  return {
    ...manualExperimentDraft(pairings, experiment.pairingNames),
    name: experiment.name,
    description: experiment.shortDescription,
    mode: experiment.mode,
    assignments: pairings
      .filter((pairing) => experiment.pairingNames.includes(pairing.name))
      .map((pairing) => {
        const assignment = assignmentsByName.get(pairing.name);
        return {
          ...manualExperimentDraft([pairing], [pairing.name]).assignments[0],
          crop: assignment?.crop ?? null,
          treatment: assignment?.treatment ?? null,
          block: assignment?.block ?? null,
          substrate: assignment?.substrate ?? null,
          target_vwc_percent: assignment?.target_vwc_percent ??
            currentWateringAssignment(pairing).target_vwc_percent,
          measurement_interval_minutes: assignment?.measurement_interval_minutes ??
            Math.max(0.5, pairing.measurement_interval_ms / 60_000),
        };
      }),
  };
}
