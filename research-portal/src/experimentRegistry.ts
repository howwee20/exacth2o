import type { PairingRow, SensorReading, ValveEvent } from "./types";
import type { ExperimentDraft } from "./experimentSpec";
import { alignPairingHistory } from "./pairingHistory";
import { pairingHolders, studyHolds, type HoldingStudy, type StudyHolds } from "../../supabase/functions/_shared/pot-availability.mjs";

export type ExperimentId = string;
export type ExperimentMode = "controlled" | "observation" | "calibration";

export type PortalExperimentAssignment = {
  pot_id?: string | null;
  pairing_name: string;
  zone: number;
  pot_number: number;
  crop: string | null;
  treatment: string | null;
  block: string | null;
  substrate: string | null;
  target_vwc_percent: number | null;
  measurement_interval_minutes: number | null;
  sensor_key_snapshot?: string | null;
  calibration_name_snapshot?: string | null;
  valve_key_snapshot?: string | null;
};

export type PortalExperiment = {
  id: ExperimentId;
  databaseId?: string;
  currentRevisionId?: string;
  currentVersion?: number;
  currentSpec?: ExperimentDraft;
  name: string;
  shortDescription: string;
  sourceNote?: string;
  comparisonPresets?: { name: string; pairingNames: string[] }[];
  mode: ExperimentMode;
  status?:
    | "published_sensing"
    | "activating"
    | "active"
    | "activation_failed"
    | "completed"
    | "archived";
  /** Targets saved by a sensor-only study are graph references. */
  referenceTargets?: boolean;
  wateringState?: "off" | "controller_managed";
  groupNames: readonly string[];
  pairingNames: readonly string[];
  assignments?: readonly PortalExperimentAssignment[];
  startedAt?: string;
  endedAt?: string;
  /** The experiment's own record-keeping, separate from irrigation. See recording.ts. */
  recordingState?: "recording" | "paused" | "stopped";
  recordingPauses?: readonly { from: string; to?: string | null }[];
  recordingStoppedAt?: string;
  /** Set while Pause has suspended watering. Resume restores it. See experimentState.ts. */
  wateringPausedAt?: string;
};

export type ExperimentPotOccupancy = {
  experimentId: string;
  experimentName: string;
};

const emptyExperiment: PortalExperiment = {
  id: "unavailable",
  name: "Experiment unavailable",
  shortDescription: "The experiment catalog has not loaded.",
  mode: "observation",
  wateringState: "off",
  groupNames: [],
  pairingNames: [],
  assignments: [],
};

export function deduplicateExperimentCatalog(catalog: readonly PortalExperiment[]) {
  const merged = new Map<string, PortalExperiment>();
  for (const experiment of catalog) merged.set(experiment.id, experiment);
  return Array.from(merged.values());
}

/** The saved studies in the shape the shared availability rule reads. */
export function holdingStudies(experiments: readonly PortalExperiment[]): HoldingStudy[] {
  return experiments.map((experiment) => ({
    id: experiment.databaseId ?? experiment.id,
    name: experiment.name,
    status: experiment.status ?? null,
    pairing_names: experiment.pairingNames,
    assignments: experiment.assignments ?? [],
  }));
}

/**
 * What every running study on this machine holds. Study creation, study editing and both
 * AutoPair screens read pot availability from this one answer; the server applies the same rule
 * again on submit. `exceptExperimentId` (a slug or a database id) is the study being edited.
 */
export function experimentPotHolds(experiments: readonly PortalExperiment[], exceptExperimentId?: string | null): StudyHolds {
  const others = exceptExperimentId
    ? experiments.filter((experiment) => experiment.id !== exceptExperimentId && experiment.databaseId !== exceptExperimentId)
    : experiments;
  return studyHolds(holdingStudies(others));
}

/**
 * Who holds each pot, by pairing name. With the controller's pairings, a pairing is also held
 * through its sensor, its valve, and any older pairing name on the same valve.
 */
export function activeExperimentPotOccupancy(
  experiments: readonly PortalExperiment[],
  excludedExperimentId?: string,
  pairings: readonly Pick<PairingRow, "name" | "sensor_key" | "valve_key">[] = [],
) {
  const holds = experimentPotHolds(experiments, excludedExperimentId);
  const occupied = new Map<string, ExperimentPotOccupancy[]>();
  const record = (name: string, holders: readonly { id: string; name: string }[]) => {
    if (holders.length) occupied.set(name, holders.map((holder) => ({ experimentId: holder.id, experimentName: holder.name })));
  };
  for (const experiment of experiments) {
    for (const name of experiment.pairingNames) record(name, holds.names.get(name.trim().toLowerCase()) ?? []);
  }
  for (const pairing of pairings) record(pairing.name, pairingHolders(pairing, holds, pairings));
  return occupied;
}

export function portalExperimentById(
  id: ExperimentId,
  experiments: readonly PortalExperiment[] = [],
): PortalExperiment {
  return experiments.find((experiment) => experiment.id === id) ??
    emptyExperiment;
}

export function pairingBelongsToExperiment(pairing: PairingRow, experiment: PortalExperiment) {
  const assignment = experiment.assignments?.find((item) => item.sensor_key_snapshot === pairing.sensor_key);
  if (assignment) return true;
  return new Set<string>(experiment.pairingNames).has(pairing.name) ||
    (typeof pairing.group_name === "string" && new Set<string>(experiment.groupNames).has(pairing.group_name));
}

export function pairingsForExperiment(pairings: PairingRow[], experiment: PortalExperiment) {
  return pairings.filter((pairing) => pairingBelongsToExperiment(pairing, experiment)).map((pairing) => {
    const assignment = experiment.assignments?.find((item) => item.sensor_key_snapshot === pairing.sensor_key);
    if (!assignment || assignment.pairing_name === pairing.name) return pairing;
    // Completed experiments retain the labels and zones from their own immutable revision.
    return { ...pairing, name: assignment.pairing_name, zone: assignment.zone, pot_number: assignment.pot_number };
  });
}

export function timestampBelongsToExperiment(timestamp: string, experiment: PortalExperiment) {
  const timestampMs = Date.parse(timestamp);
  if (!Number.isFinite(timestampMs)) return false;
  if (experiment.startedAt && timestampMs < Date.parse(experiment.startedAt)) return false;
  if (experiment.endedAt && timestampMs >= Date.parse(experiment.endedAt)) return false;
  return true;
}

export function readingsForExperiment(readings: SensorReading[], experiment: PortalExperiment) {
  const identities = experiment.pairingNames.map((name) => ({
    name,
    sensor_key: experiment.assignments?.find((item) => item.pairing_name === name)?.sensor_key_snapshot,
  }));
  // timestampBelongsToExperiment, with the experiment's bounds parsed once instead of per reading.
  const startMs = experiment.startedAt ? Date.parse(experiment.startedAt) : null;
  const endMs = experiment.endedAt ? Date.parse(experiment.endedAt) : null;
  return alignPairingHistory(readings, identities, "sensor_key").filter((reading) => {
    const timestampMs = Date.parse(reading.device_recorded_at);
    return Number.isFinite(timestampMs) && !(startMs !== null && timestampMs < startMs) && !(endMs !== null && timestampMs >= endMs);
  });
}

export function valveEventsForExperiment(events: ValveEvent[], experiment: PortalExperiment) {
  const identities = experiment.pairingNames.map((name) => ({
    name,
    valve_key: experiment.assignments?.find((item) => item.pairing_name === name)?.valve_key_snapshot,
  }));
  return alignPairingHistory(events, identities, "valve_key").filter((event) =>
    timestampBelongsToExperiment(event.device_recorded_at ?? event.server_received_at, experiment)
  );
}

export function latestExperimentReading(readings: SensorReading[], experiment: PortalExperiment) {
  return readingsForExperiment(readings, experiment).reduce<SensorReading | null>((latest, reading) => {
    if (!latest) return reading;
    return new Date(reading.device_recorded_at).getTime() > new Date(latest.device_recorded_at).getTime()
      ? reading
      : latest;
  }, null);
}

export function isObservationOnlyExperiment(experiment: PortalExperiment) {
  return experiment.wateringState === "off" || experiment.mode === "observation";
}

export function isCalibrationExperiment(experiment: PortalExperiment) {
  return experiment.mode === "calibration";
}

export function experimentCardDescription(experiment: PortalExperiment, pairings: PairingRow[]) {
  if (!isCalibrationExperiment(experiment) || pairings.length === 0) return experiment.shortDescription;

  const wateringEnabled = pairings.filter((pairing) =>
    pairing.valve_open_time_ms > 0 && pairing.wtc_percent_limit > -999_000
  );
  if (wateringEnabled.length === 0) return "Sensing only";

  const first = wateringEnabled[0];
  const sameConfiguration = wateringEnabled.length === pairings.length &&
    wateringEnabled.every((pairing) =>
      pairing.wtc_percent_limit === first.wtc_percent_limit &&
      pairing.valve_open_time_ms === first.valve_open_time_ms &&
      pairing.measurement_interval_ms === first.measurement_interval_ms
    );

  if (!sameConfiguration) return "Calibration active";

  const seconds = first.valve_open_time_ms / 1000;
  const minutes = first.measurement_interval_ms / 60_000;
  return `${first.wtc_percent_limit}% target · ${seconds} s / ${minutes} min`;
}
