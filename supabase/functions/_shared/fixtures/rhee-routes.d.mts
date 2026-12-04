import type {FieldMapRow} from '../installation-field-map.d.mts';
import type {Machine, MachineRouteRow} from '../machines.d.mts';
export const RHEE_PROJECT_ID: string;
export const RHEE_DEVICE_ID: string;
export const RHEE_PROTECTED_POTS: readonly number[];
export const RHEE_ROUTES: readonly MachineRouteRow[];
export function rheeMachine(env?: Record<string, string | undefined>): Machine;
export const RHEE_MAP: readonly FieldMapRow[];
