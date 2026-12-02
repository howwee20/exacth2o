type Command = {command_type?: string; commandType?: string; payload?: Record<string, unknown>};
export const ROUTE_COMMANDS: readonly string[];
export function commandTargets(commands: readonly Command[], pairings: unknown, options?: {settings?: boolean; skip?: readonly string[]}): {valves: string[]; unknown: string[]; repeated: string[]};
export function machineOutputs(config: unknown): Set<string>;
export function commandMachineRefusal(input: {commands: readonly Command[]; config: unknown}): string | null;
