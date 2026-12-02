// A finished Autopair run is a record. Whoever may read a machine's open run may read its
// finished ones; nothing here can start, pulse or change a run.
export const OPEN_STATUSES = ["running", "review", "applying", "ready"] as const;
export const SAVED_STATUSES = ["closed", "failed", "parked"] as const;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const isRunId = (value: unknown): value is string =>
  typeof value === "string" && uuid.test(value);
export const isSavedStatus = (status: unknown) =>
  (SAVED_STATUSES as readonly unknown[]).includes(status);

type Shown = {
  status: string;
  owner?: boolean;
  canClose?: boolean;
  trace?: unknown;
  scan?: unknown;
  soakUntil?: unknown;
  preview?: unknown[];
  watch?: Record<string, unknown>;
  continuation?: Record<string, unknown>;
};

/**
 * The read-only view of a finished run: its setup, matches and evidence as they were saved.
 * Every flag the portal uses to offer an action is off, whoever is asking.
 */
export function savedRecord<T extends Shown>(
  shown: T,
  closedAt: string | null,
  tracedPots: readonly number[],
) {
  const {
    owner: _owner,
    canClose: _canClose,
    trace: _trace,
    scan: _scan,
    soakUntil: _soakUntil,
    preview: _preview,
    watch,
    continuation,
    ...kept
  } = shown;
  return {
    ...kept,
    readOnly: true as const,
    closedAt,
    tracedPots: [...new Set(tracedPots)].sort((a, b) => a - b),
    owner: false as const,
    canClose: false as const,
    preview: [] as unknown[],
    watch: watch
      ? { ...(watch as NonNullable<T["watch"]>), live: false as const }
      : undefined,
    continuation: continuation
      ? { ...(continuation as NonNullable<T["continuation"]>), canStart: false as const }
      : undefined,
  };
}
