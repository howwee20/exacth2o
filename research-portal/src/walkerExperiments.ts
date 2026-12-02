import type { PortalExperiment } from "./experimentRegistry";
import { emptyExperimentDraft, type ExperimentDraft, type ExperimentDraftAssignment } from "./experimentSpec";
import type { PairingRow } from "./types";
import type { WalkerLiveSensor } from "./walkerObservation";
import { walkerDeviceId, walkerProjectId, type WalkerLiveSnapshot } from "./walkerObservation";

export type WalkerSensorOption = Pick<WalkerLiveSensor, "source_sensor_id" | "sensor_key" | "source_pairing_name" | "position_number" | "display_label" | "board_serial_id">;
type StudyAssignment = Pick<ExperimentDraftAssignment, "crop" | "treatment" | "block" | "substrate" | "notes" | "target_vwc_percent"> & { sensor_id: number };
export type WalkerPlan = {mode: "observation" | "calibration"; description: string; assignments: StudyAssignment[]};

export type WalkerPortalExperiment = {
  created_by?: string;
  plan?: WalkerPlan | null;
  plan_version?: number;
  id: string;
  project_id: string;
  device_id: string;
  name: string;
  sensor_ids: number[];
  started_at: string;
  created_at: string;
};

/** A saved observation filters only Walker readings; it cannot carry controller settings. */
export function scopeWalkerSnapshot(snapshot: WalkerLiveSnapshot, experiment: WalkerPortalExperiment) {
  if (snapshot.project_id !== walkerProjectId || snapshot.device_id !== walkerDeviceId ||
      experiment.project_id !== walkerProjectId || experiment.device_id !== walkerDeviceId) {
    throw new Error("The experiment does not belong to Walker Pi.");
  }
  const start = Date.parse(experiment.started_at);
  if (!Number.isFinite(start)) throw new Error("The experiment start time is unavailable.");
  const selected = new Set(experiment.sensor_ids);
  const series = snapshot.series.filter(item => selected.has(item.source_sensor_id)).map(item => ({
    ...item, points: item.points.filter(point => Date.parse(point.at) >= start),
  }));
  const sensors = snapshot.sensors.filter(sensor => selected.has(sensor.source_sensor_id)).map(sensor => {
    if (sensor.latest_reading_at && Date.parse(sensor.latest_reading_at) >= start) return sensor;
    return { ...sensor, latest_reading_at: null, latest_calibrated_value: null, live_point_count: 0 };
  });
  const latest = sensors.reduce<string | null>((at, sensor) =>
    sensor.latest_reading_at && (!at || Date.parse(sensor.latest_reading_at) > Date.parse(at)) ? sensor.latest_reading_at : at, null);
  return {
    ...snapshot, latest_live_reading_at: latest,
    range_start: new Date(Math.min(Date.parse(snapshot.range_end), Math.max(start, Date.parse(snapshot.range_start)))).toISOString(),
    sensors, series,
    expected_sensor_count: selected.size,
    evidenced_sensor_count: sensors.length,
    current_sensor_count: sensors.filter(sensor => sensor.latest_reading_at && Date.parse(sensor.latest_reading_at) >= Date.parse(snapshot.range_end) - 15 * 60_000).length,
  };
}

export function walkerPairings(sensors: readonly WalkerSensorOption[]): PairingRow[] {
  const boards = [...new Set(sensors.map(sensor => sensor.board_serial_id))].sort();
  return sensors.map(sensor => ({
    id: sensor.source_sensor_id, source_sensor_id: sensor.source_sensor_id, name: sensor.source_pairing_name,
    zone: boards.indexOf(sensor.board_serial_id) + 1, pot_number: sensor.position_number ?? sensor.source_sensor_id,
    sensor_key: sensor.sensor_key, valve_key: "", source_valve_id: null, wtc_percent_limit: -999999,
    valve_open_time_ms: 0, measurement_interval_ms: 0,
  }));
}

export function walkerStudyModel(study: WalkerPortalExperiment, inventory: PairingRow[]): PortalExperiment {
  const selected = new Set(study.sensor_ids);
  const design = new Map(study.plan?.assignments.map(a => [a.sensor_id, a]));
  const rows = inventory.filter(p => selected.has(p.source_sensor_id));
  const assignments = rows.map(p => {
    const item = design.get(p.source_sensor_id);
    return { pairing_name: p.name, zone: p.zone, pot_number: p.pot_number, sensor_key_snapshot: p.sensor_key,
      crop: item?.crop ?? null, treatment: item?.treatment ?? null, block: item?.block ?? null,
      substrate: item?.substrate ?? null, notes: item?.notes ?? null, target_vwc_percent: item?.target_vwc_percent ?? null,
      measurement_interval_minutes: null, watering_enabled: false, valve_open_seconds: null };
  });
  const mode = study.plan?.mode ?? "observation";
  const description = study.plan?.description ?? "";
  return { id: study.id, name: study.name, mode, referenceTargets: true, wateringState: "off", status: "active",
    shortDescription: description, startedAt: study.started_at, currentVersion: study.plan_version ?? 0,
    pairingNames: rows.map(p => p.name), groupNames: [...new Set(assignments.flatMap(a => a.treatment ? [a.treatment] : []))],
    assignments, currentSpec: { ...emptyExperimentDraft(), mode, description, name: study.name, start_date: study.started_at, assignments } };
}

export function walkerStudyPlan(draft: ExperimentDraft, inventory: PairingRow[]): WalkerPlan {
  if (draft.mode === "controlled" || draft.controller_changes_requested) throw new Error("Walker studies record observations only.");
  const byName = new Map(inventory.map(p => [p.name, p.source_sensor_id]));
  const assignments = draft.assignments.map(a => {
    const sensor_id = byName.get(a.pairing_name);
    if (sensor_id == null || a.watering_enabled || a.valve_open_seconds != null || a.measurement_interval_minutes != null)
      throw new Error("Choose a Walker sensor with recording-only settings.");
    return { sensor_id, crop: a.crop, treatment: a.treatment, block: a.block, substrate: a.substrate, notes: a.notes, target_vwc_percent: a.target_vwc_percent };
  });
  return {mode: draft.mode, description: draft.description, assignments};
}
