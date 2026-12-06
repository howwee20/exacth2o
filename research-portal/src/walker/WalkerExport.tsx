import { useCallback, useMemo } from "react";
import type { PortalExperiment } from "../experimentRegistry";
import { ExperimentExport } from "../product/ExperimentExport";
import type { RecordItem } from "../recordModel";
import type { PairingRow, SensorReading } from "../types";
import { loadWalkerHistory } from "../walkerExperimentClient";
import { walkerFieldReadings, type WalkerPortalExperiment } from "../walkerExperiments";
import { walkerDeviceId, walkerProjectId } from "../walkerObservation";
import { walkerRecordItems } from "./walkerStudyData";

const noReadings: SensorReading[] = [];

/** The standard export for a Walker study. Its window opens on the graph's; pauses and stops are honoured by the export itself. */
export function WalkerExport({ study, report, inventory, nowMs, initialNames, initialWindow, onClose }: {
  study: WalkerPortalExperiment; report: PortalExperiment; inventory: readonly PairingRow[]; nowMs: number;
  initialNames?: string[]; initialWindow?: { startMs: number; endMs: number }; onClose: () => void;
}) {
  // The brief lists the same plan versions and recording changes as the history page.
  const loadPlanRecord = useCallback(async (): Promise<RecordItem[]> => walkerRecordItems(study, await loadWalkerHistory(study.id)), [study]);
  const readingFloors = useMemo(()=>new Map((study.walker_study_probe_matches??[]).flatMap(m=>{
    const p=inventory.find(p=>p.source_sensor_id===m.source_sensor_id);
    return p?[[p.name,Date.parse(m.opened_at)] as const]:[];
  })),[study,inventory]);
  const fieldReadings=useMemo(()=>walkerFieldReadings(study,inventory),[study,inventory]);
  // Walker reports no controller watering state, so the export says unavailable rather than "Off".
  return <ExperimentExport experiment={report} pairings={inventory} loadPlanRecord={loadPlanRecord} readings={noReadings} controllerUnavailable
    walkerArchive supplementalReadings={fieldReadings} readingFloors={readingFloors} projectId={walkerProjectId} deviceId={walkerDeviceId} nowMs={nowMs} loadedWindowMs={72 * 3_600_000}
    initialNames={initialNames} initialWindow={initialWindow} onClose={onClose} />;
}
