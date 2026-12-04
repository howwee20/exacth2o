export type FieldMapRow = Readonly<{pot: number; output: number | null; relayAddress: number | null; channel: number | null; status: 'verified' | 'protected' | 'unresolved'; requiresBinding?: boolean}>;
export function normalizedValveKey(value: unknown): string | null;
export function assertAutocalibrationRoutes(input: {commands: readonly {command_type?: string; commandType?: string; payload: Record<string, unknown>}[]; pairings: readonly Record<string, unknown>[]; blockReason: (valveKey: unknown) => string | null}): void;
