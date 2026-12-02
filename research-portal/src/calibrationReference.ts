import type { PortalExperiment } from "./experimentRegistry";
import { pairingWateringDisabled } from "./targetPresentation";
import type { PairingRow } from "./types";

type ReferencePlan = Pick<PortalExperiment, "mode" | "wateringState" | "assignments" | "referenceTargets">;

export function usesCalibrationReferences(experiment: ReferencePlan) {
  return experiment.wateringState === "off" && (experiment.mode === "calibration" ||
    (experiment.mode === "observation" && experiment.referenceTargets === true));
}

/** A saved study target bound to the assigned sensor. It never supplies a watering threshold. */
export function calibrationReference(experiment: ReferencePlan, pairing: PairingRow) {
  if (!usesCalibrationReferences(experiment) || !pairingWateringDisabled(pairing)) return undefined;
  const assignment = experiment.assignments?.find(item => item.pairing_name === pairing.name);
  if (assignment?.sensor_key_snapshot && assignment.sensor_key_snapshot !== pairing.sensor_key) return undefined;
  const value = assignment?.target_vwc_percent;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 80 ? value : undefined;
}
