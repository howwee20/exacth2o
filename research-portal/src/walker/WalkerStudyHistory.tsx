import { useCallback, useEffect, useMemo, useState } from "react";
import { usePageClock } from "../pageClock";
import { RecordView } from "../product/RecordView";
import type { RecordKind } from "../recordModel";
import type { PairingRow } from "../types";
import { loadWalkerHistory, loadWalkerSensorOptions } from "../walkerExperimentClient";
import { scopeWalkerSnapshot, walkerPairings, walkerStudyModel, type WalkerPortalExperiment } from "../walkerExperiments";
import { walkerDeviceId, walkerProjectId } from "../walkerObservation";
import { loadWalkerLiveSnapshot } from "../walkerObservationClient";
import { WalkerExport } from "./WalkerExport";
import { walkerGapItems, walkerReadingGaps, walkerRecordItems } from "./walkerStudyData";

// Hourly presence over the longest window the live feed serves.
const gapWindowHours = 168;
// Kinds this system has no source for. Their filters stay in the standard place, disabled.
const unavailableKinds: Partial<Record<RecordKind, string>> = {
  calibration: "Not set up on this system",
  settings: "No controller settings on this system",
  watering: "No valves on this system",
  note: "Not on this system",
};

/** The standard experiment history for a Walker study: plan versions, recording changes and gaps in readings. */
export function WalkerStudyHistory({ study, userId, exporting, closeExport }: { study: WalkerPortalExperiment; userId?: string; exporting: boolean; closeExport: () => void }) {
  const nowMs = usePageClock();
  const [inventory, setInventory] = useState<PairingRow[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void loadWalkerSensorOptions().then(rows => { if (active) setInventory(walkerPairings(rows,study)); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [study]);
  const report = useMemo(() => inventory ? walkerStudyModel(study, inventory) : null, [study, inventory]);
  const source = useCallback(async (window: { startMs: number; endMs: number }) => {
    const [revisions, live] = await Promise.allSettled([loadWalkerHistory(study.id), loadWalkerLiveSnapshot(false, gapWindowHours, gapWindowHours)]);
    if (revisions.status === "rejected") throw new Error("Could not load experiment history.");
    const items = walkerRecordItems(study, revisions.value);
    if (live.status === "rejected" || !inventory) return { items, notes: ["Reading gaps unavailable"] };
    const snapshot = scopeWalkerSnapshot(live.value, study);
    const rangeStart = Date.parse(live.value.range_start), rangeEnd = Date.parse(live.value.range_end);
    const names = new Map(inventory.map(pairing => [pairing.source_sensor_id, pairing.name]));
    const times = new Map(snapshot.series.flatMap(series => {
      const name = names.get(series.source_sensor_id);
      return name ? [[name, series.points.map(point => Date.parse(point.at)).filter(Number.isFinite)] as const] : [];
    }));
    const gapWindow = { startMs: Math.max(window.startMs, rangeStart), endMs: Math.min(window.endMs, rangeEnd) };
    const gaps = gapWindow.endMs > gapWindow.startMs ? walkerReadingGaps({ study, times, pots: report?.pairingNames.slice() ?? [], window: gapWindow, nowMs: rangeEnd }) : [];
    return { items: [...items, ...walkerGapItems(gaps, inventory)], notes: window.startMs < rangeStart ? ["Reading gaps · last 7 days"] : [] };
  }, [study, inventory, report]);
  if (!inventory || !report) return <p className="px-empty" role={error ? "alert" : "status"}>{error ? "Could not load experiment history." : "Loading history…"}</p>;
  return <>
    <RecordView key={study.id + ":" + (study.plan_version ?? 0)} experiment={report} projectId={walkerProjectId} deviceId={walkerDeviceId} pairings={inventory}
      nowMs={nowMs} userId={userId ?? null} source={source} unavailableKinds={study.walker_study_probe_matches?.length?{...unavailableKinds,watering:undefined}:unavailableKinds} />
    {exporting && <WalkerExport study={study} report={report} inventory={inventory} nowMs={nowMs} onClose={closeExport} />}
  </>;
}
