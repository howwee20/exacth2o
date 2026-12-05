import { currentWateringAssignment, type ExperimentDraftAssignment, type ExperimentBuilderMode } from "./experimentSpec";
import type { PairingRow } from "./types";

/** Observation never inherits an enabled valve from the current inventory or a template. */
export function assignmentForMode(
  pairing: PairingRow,
  mode: ExperimentBuilderMode,
  template?: ExperimentDraftAssignment,
): ExperimentDraftAssignment {
  const assignment: ExperimentDraftAssignment = template
    ? { ...template, pairing_name: pairing.name }
    : {
      pairing_name: pairing.name,
      crop: null, treatment: null, block: null, substrate: null, notes: null,
      ...currentWateringAssignment(pairing),
    };
  return mode === "observation"
    ? { ...assignment, watering_enabled: false, target_vwc_percent: null, valve_open_seconds: null }
    : assignment;
}

export function commonAssignmentValue<K extends keyof ExperimentDraftAssignment>(
  assignments: readonly ExperimentDraftAssignment[], key: K,
): ExperimentDraftAssignment[K] | "" {
  const value = assignments[0]?.[key];
  return value !== undefined && assignments.every((assignment) => assignment[key] === value) ? value : "";
}
