export declare const EXECUTOR_REPORT_MS: number;
export type Readiness = { ready: boolean; reasons: string[] };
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
