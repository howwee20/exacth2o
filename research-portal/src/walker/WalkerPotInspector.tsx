import { useEffect, useMemo, useState } from "react";
import { loadExportReadings } from "../experimentExportClient";
import { experimentIsCompleted } from "../experimentMeasurement";
import type { PortalExperiment } from "../experimentRegistry";
import { PotInspector } from "../product/PotInspector";
import { PotPage } from "../product/PotPage";
import type { PotMatch } from "../potIdentity";
import { recordedOnly } from "../recording";
import type { PairingRow, SensorReading } from "../types";
import { scheduleVisiblePolling } from "../visiblePolling";
import { walkerFieldReadings, walkerRecording, type WalkerPortalExperiment } from "../walkerExperiments";
import { walkerDeviceId, walkerProjectId } from "../walkerObservation";
import { walkerSystemName } from "./walkerStudyData";

const loadedWindowMs = 72 * 3_600_000;

/** The standard pot page for a Walker pot, fed from Walker's own stored readings for that pot. */
export function WalkerPotInspector({ study, experiment, pairing, nowMs, onClose }: {
  study: WalkerPortalExperiment | null; experiment: PortalExperiment | null; pairing: PairingRow; nowMs: number; onClose: () => void;
}) {
  const completed = experiment ? experimentIsCompleted(experiment, nowMs) : false;
  const effective = study?.walker_study_probe_matches?.find(m=>m.source_sensor_id===pairing.source_sensor_id);
  const startMs = study ? Math.max(Date.parse(study.started_at), effective ? Date.parse(effective.opened_at) : -Infinity) : Number.NaN;
  const endMs = study?.ended_at ? Date.parse(study.ended_at) : Number.NaN;
  const [loaded, setLoaded] = useState<{ name: string; readings: SensorReading[] } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const load = async () => {
      const now = Date.now();
      // A completed study is read over its own dates; a running one over the last 72 hours of its record.
      const from = completed && Number.isFinite(startMs) ? startMs : Math.max(now - loadedWindowMs, Number.isFinite(startMs) ? startMs : -Infinity);
      const to = completed && Number.isFinite(endMs) ? endMs : now;
      try {
        const { readings } = await loadExportReadings({ walkerArchive: true, projectId: walkerProjectId, deviceId: walkerDeviceId, pairingNames: [pairing.name], startMs: from, endMs: to, signal: controller.signal });
        if (active) { setLoaded({ name: pairing.name, readings: study ? recordedOnly([...readings,...walkerFieldReadings(study,[pairing]).filter(r=>Date.parse(r.device_recorded_at)>=from && Date.parse(r.device_recorded_at)<=to)], walkerRecording(study)).sort((a,b)=>Date.parse(a.device_recorded_at)-Date.parse(b.device_recorded_at)) : readings }); setError(false); }
      } catch { if (active) setError(true); }
    };
    void load();
    const stop = completed ? () => {} : scheduleVisiblePolling(load, 60_000);
    return () => { active = false; controller.abort(); stop(); };
  }, [pairing, study, completed, startMs, endMs]);
  const assignment = experiment?.assignments?.find(item => item.pairing_name === pairing.name) ?? null;
  const match = useMemo<PotMatch>(() => ({ pairing, experiments: experiment ? [experiment] : [], current: experiment, assignment }), [pairing, experiment, assignment]);
  const reference = assignment?.target_vwc_percent != null ? ` · reference ${assignment.target_vwc_percent}% VWC` : "";
  const readings = loaded?.name === pairing.name ? loaded.readings : null;
  return <PotInspector onClose={onClose}>
    {readings ? <PotPage match={match} readings={readings} nowMs={nowMs} asOfMs={null} loadedWindowMs={loadedWindowMs}
      backTo={{ label: `${experiment?.name ?? walkerSystemName} · Traces`, route: { view: "walker" }, extra: { study: study?.id ?? null } }}
      record={completed ? { startMs: Number.isFinite(startMs) ? startMs : null, endMs: Number.isFinite(endMs) ? endMs : null, loading: false } : undefined}
      targetLabel={completed ? `Experiment complete${reference}` : `No valve${reference}`} />
      : <p className="px-empty" role={error ? "alert" : "status"}>{error ? "Pot readings unavailable" : `Loading Pot ${pairing.pot_number}…`}</p>}
  </PotInspector>;
}
