import type { PortalExperiment } from "./experimentRegistry";
import { emptyExperimentDraft, type ExperimentDraft, type ExperimentDraftAssignment } from "./experimentSpec";
import type { PairingRow, SensorReading } from "./types";
import type { WalkerLiveSensor } from "./walkerObservation";
import { walkerDeviceId, walkerProjectId, type WalkerLiveSnapshot } from "./walkerObservation";
import { isRecordedAt, type Recording } from "./recording";
import type { HeldAssignment } from "../../supabase/functions/_shared/pot-availability.mjs";

export type WalkerSensorOption = Pick<WalkerLiveSensor, "source_sensor_id" | "sensor_key" | "source_pairing_name" | "position_number" | "display_label" | "board_serial_id"> & {
  quality_flags?: { planning_probe?: PairingRow["planning_probe"] } | null;
};
export type WalkerPotReservation = { study_id: string; study_name: string; pot_number: number | null; sensor_key: string | null };
type PotDesign = Pick<ExperimentDraftAssignment, "crop" | "treatment" | "block" | "substrate" | "notes" | "target_vwc_percent">;
type StudyAssignment = PotDesign & { sensor_id: number; pot_number?: number };
type PendingAssignment = PotDesign & { pot_number: number };
export type WalkerPlan = {
  mode: "observation" | "calibration";
  description: string;
  bench_calibration_name?: string;
  assignments: StudyAssignment[];
  pending_assignments?: PendingAssignment[];
};

export type WalkerFieldSample = {at:string; raw:number; vwc:number; temperature:number|null; ec:number|null};
export type WalkerPortalExperiment = {
  created_by?: string;
  plan?: WalkerPlan | null;
  plan_version?: number;
  walker_study_probe_matches?: { source_sensor_id: number; pot_number: number; opened_at: string; closed_at: string; first_observed_at: string; field_samples?: WalkerFieldSample[] }[];
  pending_pot_numbers?: number[];
  continues_study_id?: string | null;
  id: string;
  project_id: string;
  device_id: string;
  name: string;
  sensor_ids: number[];
  started_at: string;
  created_at: string;
  /** Absent until the lifecycle columns exist in the database; a study is then active and recording. */
  status?: "active" | "completed" | "archived";
  ended_at?: string | null;
  recording_state?: Recording["recordingState"];
  recording_pauses?: Recording["recordingPauses"];
  recording_stopped_at?: string | null;
};

/** Independent measurements returned by the controller during an accepted physical test. */
export function walkerFieldReadings(study:WalkerPortalExperiment, pairings:readonly PairingRow[]): SensorReading[] {
  const byId=new Map(pairings.map(p=>[p.source_sensor_id,p]));
  return (study.walker_study_probe_matches??[]).flatMap(m=>{
    const p=byId.get(m.source_sensor_id); if(!p) return [];
    return (m.field_samples??[]).filter(s=>Number.isFinite(s.raw)&&Number.isFinite(s.vwc)&&Date.parse(s.at)>=Date.parse(m.opened_at)).map(s=>({
      id:-(Date.parse(s.at)*1024 + (m.source_sensor_id%1024)),event_id:"walker-field:"+p.sensor_key+":"+s.at,pairing_name:p.name,
      sensor_key:p.sensor_key, raw_value:s.raw,calibrated_value:s.vwc,temperature:s.temperature,electrical_conductivity:s.ec,
      device_recorded_at:s.at,server_received_at:s.at
    }));
  });
}
/** A Walker study's record-keeping in the shape the shared recording rules read. */
export function walkerRecording(study: WalkerPortalExperiment): Recording {
  return { recordingState: study.recording_state ?? "recording", recordingPauses: study.recording_pauses ?? [], recordingStoppedAt: study.recording_stopped_at ?? null };
}

/** Add original time-stamped samples to the plot between the slower inventory refreshes. */
export function withWalkerLiveReadings(snapshot:WalkerLiveSnapshot,rows:readonly SensorReading[]):WalkerLiveSnapshot {
  if(!rows.length)return snapshot;
  const byKey=new Map<string,SensorReading[]>();
  for(const row of rows){
    if(!Number.isFinite(row.calibrated_value)||!Number.isFinite(Date.parse(row.device_recorded_at)))continue;
    const list=byKey.get(row.sensor_key)??[];list.push(row);byKey.set(row.sensor_key,list);
  }
  const sensorRows=new Map<number,SensorReading[]>();
  const sensors=snapshot.sensors.map(s=>{
    const data=byKey.get(s.sensor_key)?.filter(r=>r.pairing_name===s.source_pairing_name).sort((a,b)=>Date.parse(a.device_recorded_at)-Date.parse(b.device_recorded_at));
    if(!data?.length)return s;
    sensorRows.set(s.source_sensor_id,data);const last=data[data.length-1];
    return !s.latest_reading_at||Date.parse(last.device_recorded_at)>Date.parse(s.latest_reading_at) ?
      {...s,latest_reading_at:last.device_recorded_at,latest_calibrated_value:last.calibrated_value} : s;
  });
  const series=snapshot.series.map(item=>{
    const data=sensorRows.get(item.source_sensor_id);if(!data)return item;
    const earliest=Date.parse(data[0].device_recorded_at);
    const pts=new Map(item.points.filter(p=>Date.parse(p.at)+snapshot.bucket_seconds*1000<=earliest).map(p=>[Date.parse(p.at),p]));
    for(const row of data){const v=row.calibrated_value;pts.set(Date.parse(row.device_recorded_at),{at:row.device_recorded_at,average:v,maximum:v,minimum:v,raw:row.raw_value,sample_count:1});}
    return {...item,points:[...pts.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))};
  });
  const newest=Math.max(Date.parse(snapshot.range_end),...sensors.map(s=>Date.parse(s.latest_reading_at??"")).filter(Number.isFinite));
  return {...snapshot,range_end:new Date(newest).toISOString(),sensors,series};
}

/** A saved observation filters only Walker readings; it cannot carry controller settings. */
export function scopeWalkerSnapshot(snapshot: WalkerLiveSnapshot, experiment: WalkerPortalExperiment) {
  if (snapshot.project_id !== walkerProjectId || snapshot.device_id !== walkerDeviceId ||
      experiment.project_id !== walkerProjectId || experiment.device_id !== walkerDeviceId) {
    throw new Error("The experiment does not belong to Walker Pi.");
  }
  const start = Date.parse(experiment.started_at);
  if (!Number.isFinite(start)) throw new Error("The experiment start time is unavailable.");
  const selected = new Set(experiment.sensor_ids);
  const matched = new Map(experiment.walker_study_probe_matches?.map(m => [m.source_sensor_id,m]));
  const planned = new Map(experiment.plan?.assignments.map(item => [item.sensor_id, item.pot_number]));
  const position = (id: number) => matched.get(id)?.pot_number ?? planned.get(id);
  const afterMatch = (sensorId: number, at: string) => {
    const m = matched.get(sensorId);
    return !m || Date.parse(at) >= Date.parse(m.opened_at);
  };
  // The study's record ends when it was completed, and leaves out any time its recording was paused or stopped.
  const end = experiment.ended_at ? Date.parse(experiment.ended_at) : Number.NaN;
  const recording = walkerRecording(experiment);
  const kept = (at: string) => { const ms = Date.parse(at); return ms >= start && (!Number.isFinite(end) || ms <= end) && isRecordedAt(ms, recording); };
  const series = snapshot.series.filter(item => selected.has(item.source_sensor_id)).map(item => ({
    ...item, position_number: position(item.source_sensor_id) ?? item.position_number,
    points: item.points.filter(point => kept(point.at) && afterMatch(item.source_sensor_id, point.at)),
  }));
  const recorded = new Map(series.map(item => [item.source_sensor_id, item.points]));
  for(const item of series){
    const samples=matched.get(item.source_sensor_id)?.field_samples??[];
    const points=new Map(item.points.map(p=>[Date.parse(p.at),p]));
    for(const s of samples) if(kept(s.at)&&afterMatch(item.source_sensor_id,s.at)&&Date.parse(s.at)<=Date.parse(snapshot.range_end)&&Number.isFinite(s.vwc)&&Number.isFinite(s.raw)) {
      points.set(Date.parse(s.at),{at:s.at,minimum:s.vwc,maximum:s.vwc,average:s.vwc,raw:s.raw,sample_count:1});
    }
    item.points=[...points.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
    recorded.set(item.source_sensor_id,item.points);
  }
  const sensors = snapshot.sensors.filter(sensor => selected.has(sensor.source_sensor_id)).map(source => {
    const m = matched.get(source.source_sensor_id);
    const pot = position(source.source_sensor_id);
    const sensor = pot == null ? source : {...source, position_number: pot, display_label: "Pot " + pot};
    if (sensor.latest_reading_at && kept(sensor.latest_reading_at) && afterMatch(sensor.source_sensor_id,sensor.latest_reading_at)) {
      if (m && Number.isFinite(sensor.latest_calibrated_value)) {
        const points = recorded.get(sensor.source_sensor_id);
        // The latest unbucketed reading keeps the new live trace visible between chart buckets.
        if (points && !points.some(p => p.at===sensor.latest_reading_at)) {
          const v = sensor.latest_calibrated_value!;
          points.push({at:sensor.latest_reading_at, minimum:v, maximum:v, average:v, sample_count:1});
        }
      }
      const points = recorded.get(sensor.source_sensor_id);
      points?.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
      const newest = points?.at(-1);
      return m && newest && Date.parse(newest.at)>Date.parse(sensor.latest_reading_at) ? {...sensor,latest_reading_at:newest.at,latest_calibrated_value:newest.average} : sensor;
    }
    // The sensor's newest reading is outside the study's record (paused, stopped or completed):
    // the study's own newest reading stands, so a paused study never shows a live time as its own.
    const last = m || (sensor.latest_reading_at && Date.parse(sensor.latest_reading_at) >= start) ? recorded.get(sensor.source_sensor_id)?.at(-1) : undefined;
    return last ? { ...sensor, latest_reading_at: last.at, latest_calibrated_value: last.average }
      : { ...sensor, latest_reading_at: null, latest_calibrated_value: null, live_point_count: 0 };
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

export function walkerPairings(sensors: readonly WalkerSensorOption[], study?: WalkerPortalExperiment): PairingRow[] {
  const matched = new Map(study?.walker_study_probe_matches?.map(m => [m.source_sensor_id,m.pot_number]));
  const planned = new Map(study?.plan?.assignments.map(item => [item.sensor_id, item.pot_number]));
  const boards = [...new Set(sensors.map(sensor => sensor.board_serial_id))].sort();
  return sensors.map(sensor => ({
    id: sensor.source_sensor_id, source_sensor_id: sensor.source_sensor_id, name: sensor.source_pairing_name,
    zone: boards.indexOf(sensor.board_serial_id) + 1, pot_number: matched.get(sensor.source_sensor_id) ?? planned.get(sensor.source_sensor_id) ?? sensor.position_number ?? sensor.source_sensor_id,
    sensor_key: sensor.sensor_key, valve_key: "", source_valve_id: null, wtc_percent_limit: -999999,
    valve_open_time_ms: 0, measurement_interval_ms: 0,
  }));
}

// Lower-bank discovery identifies probes on the bus. Physical assignments are recorded separately.
const firstUpperBankOption = 50;
const lastAvailablePot = 100;

function pendingWalkerPot(pot: number): PairingRow {
  return {
    id: -pot, source_sensor_id: -pot, name: `Walker pot ${pot} awaiting probe`, pot_number: pot, zone: 0,
    sensor_key: "", valve_key: "", source_valve_id: null, wtc_percent_limit: -999999,
    valve_open_time_ms: 0, measurement_interval_ms: 0,
  };
}

export function walkerSetupPairings(sensors: readonly WalkerSensorOption[], study?: WalkerPortalExperiment | null, reservations: readonly WalkerPotReservation[] = []): PairingRow[] {
  const inventory = walkerPairings(sensors, study ?? undefined);
  const savedPositions = new Map(reservations.flatMap(row => row.sensor_key && row.pot_number != null ? [[row.sensor_key, row.pot_number] as const] : []));
  const selected = new Set(study?.sensor_ids);
  const candidates = new Map<number, NonNullable<PairingRow["planning_probe"]>>();
  for (const sensor of sensors) {
    const pot = sensor.position_number, probe = sensor.quality_flags?.planning_probe;
    if (pot != null && pot >= 1 && pot < firstUpperBankOption && probe?.board === "D30GQN2P" &&
        /^[0-9A-Za-z]$/.test(probe.address) && sensor.sensor_key.endsWith(":" + probe.address) && probe.serial) {
      candidates.set(pot, probe);
    }
  }
  const pending = (pot: number): PairingRow => {
    const row = pendingWalkerPot(pot), probe = candidates.get(pot);
    return probe ? {...row, planning_probe: probe} : row;
  };
  const roster = new Map<number, PairingRow>();
  for (const pairing of inventory) {
    if (selected.has(pairing.source_sensor_id)) roster.set(pairing.pot_number, pairing);
  }
  for (const pot of study?.pending_pot_numbers ?? []) {
    if (!roster.has(pot)) roster.set(pot, pending(pot));
  }
  // Put the saved physical assignments on the roster before names inferred from sensor metadata.
  for (const pairing of [...inventory.filter(p => savedPositions.has(p.sensor_key)), ...inventory.filter(p => !savedPositions.has(p.sensor_key))]) {
    if (selected.has(pairing.source_sensor_id)) continue;
    const pot = savedPositions.get(pairing.sensor_key) ?? pairing.pot_number;
    if (pot >= 1 && pot <= lastAvailablePot && (pot >= firstUpperBankOption || savedPositions.has(pairing.sensor_key)) && !roster.has(pot)) {
      roster.set(pot, {...pairing, pot_number: pot});
    }
  }
  for (let pot = 1; pot <= lastAvailablePot; pot++) {
    if (!roster.has(pot)) roster.set(pot, pending(pot));
  }
  return [...roster.values()].sort((left, right) => left.pot_number - right.pot_number);
}

export function walkerReservationStudies(reservations: readonly WalkerPotReservation[], roster: readonly PairingRow[] = []) {
  const byPot = new Map(roster.map(pairing => [pairing.pot_number, pairing.name]));
  const studies = new Map<string, { id: string; name: string; status: "active"; assignments: HeldAssignment[] }>();
  for (const reservation of reservations) {
    const study = studies.get(reservation.study_id) ?? {
      id: reservation.study_id, name: reservation.study_name, status: "active", assignments: [],
    };
    study.assignments.push({
      pot_number: reservation.pot_number,
      sensor_key_snapshot: reservation.sensor_key,
      pairing_name: reservation.pot_number == null ? undefined : byPot.get(reservation.pot_number),
    });
    studies.set(study.id, study);
  }
  return [...studies.values()];
}

export function walkerStudyModel(study: WalkerPortalExperiment, inventory: PairingRow[]): PortalExperiment {
  const selected = new Set(study.sensor_ids);
  const design = new Map(study.plan?.assignments.map(a => [a.sensor_id, a]));
  const pendingDesign = new Map(study.plan?.pending_assignments?.map(a => [a.pot_number, a]));
  const pending = new Set(study.pending_pot_numbers);
  const rows = inventory.filter(p => selected.has(p.source_sensor_id) || (!p.sensor_key && pending.has(p.pot_number)));
  const assignments = rows.map(p => {
    const item = p.sensor_key ? design.get(p.source_sensor_id) : pendingDesign.get(p.pot_number);
    return { pairing_name: p.name, zone: p.zone, pot_number: p.pot_number, sensor_key_snapshot: p.sensor_key,
      crop: item?.crop ?? null, treatment: item?.treatment ?? null, block: item?.block ?? null,
      substrate: item?.substrate ?? null, notes: item?.notes ?? null, target_vwc_percent: item?.target_vwc_percent ?? null,
      measurement_interval_minutes: null, watering_enabled: false, valve_open_seconds: null };
  });
  const mode = study.plan?.mode ?? "observation";
  const description = study.plan?.description ?? "";
  return { id: study.id, name: study.name, mode, referenceTargets: true, wateringState: "off",
    status: study.status === "completed" || study.status === "archived" ? study.status : "active",
    endedAt: study.ended_at ?? undefined, ...walkerRecording(study), recordingStoppedAt: study.recording_stopped_at ?? undefined,
    shortDescription: description, startedAt: study.started_at, currentVersion: study.plan_version ?? 0,
    pairingNames: rows.map(p => p.name), groupNames: [...new Set(assignments.flatMap(a => a.treatment ? [a.treatment] : []))],
    assignments, currentSpec: { ...emptyExperimentDraft(), mode, description, bench_calibration_name: study.plan?.bench_calibration_name, name: study.name, start_date: study.started_at, assignments } };
}

export function walkerStudyPlan(draft: ExperimentDraft, inventory: PairingRow[], includePending = false): WalkerPlan {
  if (draft.mode === "controlled" || draft.controller_changes_requested) throw new Error("Walker studies record observations only.");
  const byName = new Map(inventory.map(p => [p.name, p]));
  const assignments: StudyAssignment[] = [];
  const pending_assignments: PendingAssignment[] = [];
  for (const assignment of draft.assignments) {
    const pairing = byName.get(assignment.pairing_name);
    if (!pairing || assignment.watering_enabled || assignment.valve_open_seconds != null || assignment.measurement_interval_minutes != null) {
      throw new Error("Choose a Walker pot with recording-only settings.");
    }
    const { crop, treatment, block, substrate, notes, target_vwc_percent } = assignment;
    const design = { pot_number: pairing.pot_number, crop, treatment, block, substrate, notes, target_vwc_percent };
    if (pairing.sensor_key) assignments.push({ sensor_id: pairing.source_sensor_id, ...design });
    else pending_assignments.push(design);
  }
  return {mode: draft.mode, description: draft.description, assignments, ...(includePending ? { pending_assignments } : {}),
    ...(draft.mode === "calibration" && draft.bench_calibration_name ? {bench_calibration_name: draft.bench_calibration_name} : {})};
}
