import { useCallback } from "react";
import type { PortalExperiment } from "../experimentRegistry";
import { ExperimentExport } from "../product/ExperimentExport";
import type { RecordItem } from "../recordModel";
import type { PairingRow, SensorReading } from "../types";
import { loadWalkerHistory } from "../walkerExperimentClient";
import type { WalkerPortalExperiment } from "../walkerExperiments";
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
  // Walker reports no controller watering state, so the export says unavailable rather than "Off".
  return <ExperimentExport experiment={report} pairings={inventory} loadPlanRecord={loadPlanRecord} readings={noReadings} controllerUnavailable
    walkerArchive projectId={walkerProjectId} deviceId={walkerDeviceId} nowMs={nowMs} loadedWindowMs={72 * 3_600_000}
    initialNames={initialNames} initialWindow={initialWindow} onClose={onClose} />;
}
