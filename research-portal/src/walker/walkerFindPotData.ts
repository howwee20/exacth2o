import type { SensorReading } from "../types";
import { walkerPairings } from "../walkerExperiments";
import type { WalkerLiveSnapshot } from "../walkerObservation";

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
