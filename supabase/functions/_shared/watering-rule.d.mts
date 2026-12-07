export type StoredPot = {
  wtc_percent_limit?: number | null;
  valve_open_time_ms?: number | null;
  measurement_interval_ms?: number | null;
};
export declare const WATERING_OFF_TARGET: -999999;
export declare const DEFAULT_VWC_WATERING_PULSE_SECONDS: 5;
export declare const WATERING_LIMITS: Readonly<{
  targetPercent: { min: number; max: number };
  openSeconds: { min: number; max: number };
  intervalSeconds: { min: number; max: number };
}>;
export declare function wateringOn(pot: StoredPot | null | undefined): boolean;
export declare function wateringFields(pot: StoredPot | null | undefined): {
  on: boolean;
  targetPercent: number | null;
  openSeconds: number | null;
  intervalSeconds: number | null;
};
export type WateringFieldInput = {
  targetPercent?: number | string | null;
  openSeconds?: number | string | null;
  intervalSeconds?: number | string | null;
};
export declare function wateringFieldErrors(input?: WateringFieldInput): Partial<Record<keyof WateringFieldInput, string>>;
