import type {FieldMapRow} from './installation-field-map.d.mts';

export type PotHolder = {id: string; name: string};
export type HeldAssignment = {
  pairing_name?: string | null;
  sensor_key_snapshot?: string | null;
  valve_key_snapshot?: string | null;
  pot_number?: number | null;
};
export type HoldingStudy = {
  id?: string | null;
  name?: string | null;
  status?: string | null;
  pairing_names?: readonly string[] | null;
  assignments?: readonly HeldAssignment[] | null;
};
export type HeldPairing = {
  name: string;
  sensor_key?: string | null;
  valve_key?: string | null;
  wtc_percent_limit?: number | null;
  valve_open_time_ms?: number | null;
};
export type StudyHolds = {
  names: Map<string, PotHolder[]>;
  sensors: Map<string, PotHolder[]>;
  valves: Map<string, PotHolder[]>;
  labels: Map<number, PotHolder[]>;
};
export type ListedPot<P extends HeldPairing> = {
  /** The name this pot is shown and selected under. */
  pairing: P;
  /** Every controller pairing on this pot's valve, `pairing` included. */
  aliases: P[];
  holders: PotHolder[];
  free: boolean;
  reason: string | null;
};
export type SelectionConflict = {pairing_name: string; experiment_id: string; experiment_name: string};

export const HOLDING_STATUSES: readonly string[];
export function valveIdentity(value: unknown): string;
export function studyHolds(studies: readonly HoldingStudy[] | null | undefined, options?: {exceptStudyId?: string}): StudyHolds;
export function aliasesOf<P extends HeldPairing>(pairing: P, pairings: readonly P[]): P[];
export function pairingHolders(pairing: HeldPairing, holds: StudyHolds, pairings?: readonly HeldPairing[]): PotHolder[];
export function potHolders(pot: number, holds: StudyHolds, pairings?: readonly HeldPairing[], map?: readonly FieldMapRow[] | null): PotHolder[];
export function heldLabel(holders: readonly PotHolder[] | null | undefined): string | null;
export function listedPots<P extends HeldPairing>(pairings: readonly P[], holds: StudyHolds, options?: {keep?: Iterable<string>}): ListedPot<P>[];
export function selectionConflicts(input: {
  studies: readonly HoldingStudy[] | null | undefined;
  pairings: readonly HeldPairing[] | null | undefined;
  selectedNames: readonly unknown[] | null | undefined;
  exceptStudyId?: string;
}): SelectionConflict[];
export function heldValveReason(input: {
  studies: readonly HoldingStudy[] | null | undefined;
  pairings: readonly HeldPairing[] | null | undefined;
  valveKeys: readonly unknown[];
  map?: readonly FieldMapRow[] | null;
  exceptStudyId?: string;
}): string | null;
export function reportedPairings(raw: unknown): HeldPairing[];
export const UNNAMED_STUDY: string;
export function shownStudyName(study: {name?: string | null; visible_to_roles?: readonly string[] | null}, role?: string): string;
// deno-lint-ignore no-explicit-any
export function loadHoldingStudies(db: any, projectId: string, options?: {role?: string}): Promise<HoldingStudy[]>;
