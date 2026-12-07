export const noConfirmedOutlets: string;
import type {FieldMapRow} from './installation-field-map.d.mts';

export type MachineRecord = {
  device_id?: string;
  label?: string | null;
  calibration_enabled?: boolean | null;
  disabled_reason?: string | null;
  single_probe_pattern?: string | null;
  pulse_seconds?: number | null;
  single_pulse_seconds?: number | null;
  protected_pots?: number[] | null;
  reader_base_url?: string | null;
  reader_secret?: string | null;
  hold_secret?: string | null;
  default_curve?: string | null;
  reports_address?: boolean | null;
  output_limit?: number | null;
};
export type MachineRouteRow = {pot_number: number; status: string; relay_address: number | null; channel: number | null; requires_binding?: boolean | null};
export type Machine = Readonly<{
  projectId: string;
  deviceId: string;
  registered: boolean;
  readerProtocol?: 1|2;
  enabled: boolean;
  label: string;
  reason: string | null;
  map: readonly FieldMapRow[];
  singleProbePattern: RegExp | null;
  pulseSeconds: number;
  singlePulseSeconds: number;
  controllerBase: string | null;
  reader: Readonly<{baseUrl: string; user: string; password: string}> | null;
  holdSecret: string | null;
  defaultCurve: string | null;
  quiet: boolean;
  outputLimit: number | null;
}>;
export type ShownMachine = {
  projectId: string;
  deviceId: string;
  label: string;
  calibration: boolean;
  reason: string | null;
  map: readonly FieldMapRow[];
  pulseSeconds: number;
  singlePulseSeconds: number;
  singleProbe: boolean;
  defaultCurve: string | null;
};
export function isProjectId(value: unknown): value is string;
export function reportedAddress(state: unknown, now?: number): string | null;
export function buildMachine(input: {projectId: string; deviceId: string; record?: MachineRecord | null; routes?: readonly MachineRouteRow[]; env?: Record<string, string | undefined>; reported?: string | null}): Machine;
// deno-lint-ignore no-explicit-any
export function machineDevice(db: any, projectId: string): Promise<string | null>;
// deno-lint-ignore no-explicit-any
export function loadMachine(db: any, projectId: string, deviceId: string, env?: Record<string, string | undefined>): Promise<Machine>;
export function machinePotForValve(map: readonly FieldMapRow[], value: unknown): FieldMapRow | null;
export function machineValveBlockReason(map: readonly FieldMapRow[], value: unknown): string | null;
export function machineRoute(map: readonly FieldMapRow[], pot: number): {key: string; name: string};
export function shownMachine(machine: Machine): ShownMachine;
