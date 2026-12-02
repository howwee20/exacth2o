import { useEffect, useMemo, useState } from "react";
import { FindPotDialog } from "../product/FindPotDialog";
import type { PortalExperiment } from "../experimentRegistry";
import type { SensorReading } from "../types";
import { walkerPairings, walkerStudyModel } from "../walkerExperiments";
import type { WalkerLiveSnapshot } from "../walkerObservation";
import { loadWalkerTraceSnapshot } from "../walkerTraceCache";
import { useWalkerOverview } from "../WalkerObservationView";

/** The snapshot's sensors, labels and readings in the shape the pot search reads. */
export function walkerFindPotData(snapshot: WalkerLiveSnapshot | null) {
  const sensors = snapshot?.sensors ?? [];
  const pairings = walkerPairings(sensors);
  const labels = new Map(sensors.map((sensor) => [sensor.source_pairing_name, sensor.display_label]));
  const byId = new Map(sensors.map((sensor) => [sensor.source_sensor_id, sensor]));
  const readings = (snapshot?.series ?? []).flatMap((series) => {
    const sensor = byId.get(series.source_sensor_id);
    if (!sensor) return [];
    return series.points.flatMap((point, index): SensorReading[] => Number.isFinite(point.average) ? [{
      id: series.source_sensor_id * 1_000_000 + index,
      event_id: `walker-find-pot:${series.source_sensor_id}:${point.at}`,
      pairing_name: sensor.source_pairing_name,
      sensor_key: sensor.sensor_key,
      raw_value: point.average,
      calibrated_value: point.average,
      temperature: null,
      electrical_conductivity: null,
      device_recorded_at: point.at,
      server_received_at: point.at,
    }] : []);
  });
  return { pairings, labels, readings };
}

/**
 * Find pot while Walker Pi is on screen. It searches Walker's own sensors and readings and
 * nothing else: no other machine's pots, and no valve control, because Walker has no valves.
 */
export function WalkerFindPot({ open, onClose, userId }: { open: boolean; onClose: () => void; userId?: string }) {
  // Nothing is loaded or polled until the search is opened.
  return open ? <OpenWalkerFindPot onClose={onClose} userId={userId} /> : null;
}

function OpenWalkerFindPot({ onClose, userId }: { onClose: () => void; userId?: string }) {
  const open = true;
  const [snapshot, setSnapshot] = useState<WalkerLiveSnapshot | null>(null);
  const { experiments: studies } = useWalkerOverview();
  useEffect(() => {
    let active = true;
    void loadWalkerTraceSnapshot(userId).then((next) => { if (active) setSnapshot(next); }).catch(() => {});
    return () => { active = false; };
  }, [userId]);
  const data = useMemo(() => walkerFindPotData(snapshot), [snapshot]);
  const experiments = useMemo<PortalExperiment[]>(
    () => studies.filter((study) => study.status !== "archived").map((study) => walkerStudyModel(study, data.pairings)),
    [studies, data.pairings],
  );
  return <FindPotDialog
    open={open}
    onClose={onClose}
    machineName="Walker Pi"
    inspectHere
    wateringBlocked="No valves on this machine"
    pairings={data.pairings}
    sensorLabels={data.labels}
    experiments={experiments}
    readings={data.readings}
    routeFor={() => ({ view: "walker" })}
  />;
}
