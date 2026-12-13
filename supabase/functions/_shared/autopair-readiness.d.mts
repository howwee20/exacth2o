export declare const EXECUTOR_REPORT_MS: number;
/**
 * darkAdapters: sensor adapters that are not answering. They stop their own pots, never the machine.
 * connected: the controller and its command program are reporting; false is the one thing a new experiment waits on.
 */
export type Readiness = { ready: boolean; reasons: string[]; darkAdapters: string[]; connected: boolean };
export declare function autopairReadiness(input?: {
  label?: string;
  runtime?: {
    controller_state?: string | null;
    state_fresh_until?: string | null;
    raw_status?: Record<string, unknown> | null;
  } | null;
  executor?: {
    observed_at?: string | null;
    local_api_reachable?: boolean | null;
    dry_run?: boolean | null;
  } | null;
  now?: number;
}): Readiness;
