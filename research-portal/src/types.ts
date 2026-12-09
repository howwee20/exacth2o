export type PairingRow = {
  id: number;
  name: string;
  zone: number;
  pot_number: number;
  planning_probe?: { board: string; address: string; serial: string };
  group_name?: string | null;
  group?: string | null;
  group_label?: string | null;
  source_sensor_id: number;
  sensor_key: string;
  source_valve_id: number | null;
  valve_key: string;
  wtc_percent_limit: number;
  valve_open_time_ms: number;
  measurement_interval_ms: number;
  calibration_name?: string | null;
  calibration?: string | null;
  calibration_label?: string | null;
  calibration_id?: string | number | null;
};

export type LatestState = {
  device_id: string;
  last_seen_at: string;
  health_status: string;
  latest_payload: Record<string, unknown>;
  updated_at: string;
};

export type SensorReading = {
  /** Protocol-level classification from the immutable sample's quality metadata. */
  sensor_frame?: string | null;
  id: number;
  event_id: string;
  pairing_name: string;
  /** Original recorded label when the portal resolves a subsequent controller rename. */
  recorded_pairing_name?: string;
  also_recorded_as?: string[];
  sensor_key: string;
  raw_value: number;
  calibrated_value: number;
  temperature: number | null;
  electrical_conductivity: number | null;
  device_recorded_at: string;
  server_received_at: string;
};

export type ValveEvent = {
  id: number;
  organization_id: string;
  project_id: string;
  device_id: string;
  event_id: string;
  source_valve_id: number | null;
  pairing_name: string;
  valve_key: string;
  action: "open" | "close";
  duration_ms: number | null;
  device_recorded_at: string;
  server_received_at: string;
};
