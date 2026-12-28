import { supabase } from "./supabase";
import { withSupabaseTimeout } from "./supabaseTimeout";

export type AnalyticsReportName = "overview" | "acquisition" | "journeys" | "demo" | "quote" | "experience" | "quality";
export type AnalyticsRange = { preset: "7d" | "30d" | "90d" } | { start: string; end: string };
export type AnalyticsDevice = "all" | "desktop" | "mobile" | "tablet";

export type ReportEnvelope<T> = {
  status: "ready" | "setup" | "collecting" | "unavailable";
  report: string;
  updatedAt?: string | null;
  stale?: boolean;
  /** Part of the report could not be computed; shown, but not stored by the server. */
  partial?: boolean;
  failure?: string;
  dashboardUrl?: string | null;
  timezone?: string;
  range?: {
    start: string;
    end: string;
    days: number;
    preset: string | null;
    includesToday: boolean;
    previousStart: string;
    previousEnd: string;
    device: AnalyticsDevice;
    timezone: string;
  };
} & Partial<T>;

export function reportKey(report: AnalyticsReportName, range: AnalyticsRange, device: AnalyticsDevice) {
  return JSON.stringify([report, "preset" in range ? range.preset : `${range.start}..${range.end}`, device]);
}

type Entry = { at: number; value: ReportEnvelope<unknown> };
type ReportStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const storageKey = "exacth2o.website-analytics.v1";
/** How long the server serves one stored report. */
const serverCacheMs = 5 * 60_000;
/** A stored report older than this is not worth showing while the current one loads. */
const keepMs = 7 * 86_400_000;

/**
 * Small bounded cache of report responses. Switching ranges back and forth does not refetch, and
 * the last reports are kept in this browser for the account that read them, so the next visit
 * opens on numbers instead of a wait. They hold totals only, never anything about a visitor.
 */
export class ReportCache {
  private entries = new Map<string, Entry>();
  private owner: string | null = null;
  constructor(private readonly limit = 24, private readonly maxAgeMs = 60_000, private readonly storage: () => ReportStorage | null = () => null) {}

  /** Whose reports these are. Opening for another account drops everything held for the last one. */
  open(userId: string) {
    if (this.owner === userId) return;
    this.entries.clear();
    this.owner = userId;
    try {
      const kept = JSON.parse(this.storage()?.getItem(storageKey) ?? "null") as { user?: string; entries?: Array<[string, Entry]> } | null;
      if (!kept) return;
      if (kept.user !== userId || !Array.isArray(kept.entries)) { this.storage()?.removeItem(storageKey); return; }
      for (const [key, entry] of kept.entries) {
        if (entry?.value?.status === "ready" && Date.now() - entry.at < keepMs) this.entries.set(key, entry);
      }
    } catch { /* Nothing kept, or not readable: the reports load as on a first visit. */ }
  }

  get account() {
    return this.owner;
  }

  /** A report the server would answer with again: just read, or still inside its five-minute life. */
  get(key: string, nowMs = Date.now()) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    const age = nowMs - entry.at;
    const computed = nowMs - Date.parse(entry.value.updatedAt ?? "");
    const current = age >= 0 && age < serverCacheMs && computed >= 0 && computed < serverCacheMs && !entry.value.stale;
    return age <= this.maxAgeMs && age >= 0 || current ? entry.value : null;
  }

  /** Last value regardless of age, for showing while a refresh runs. */
  peek(key: string) {
    return this.entries.get(key)?.value ?? null;
  }

  set(key: string, value: ReportEnvelope<unknown>, nowMs = Date.now()) {
    this.entries.delete(key);
    this.entries.set(key, { at: nowMs, value });
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    if (!this.owner) return;
    try { this.storage()?.setItem(storageKey, JSON.stringify({ user: this.owner, entries: [...this.entries] })); }
    catch { /* Full or blocked storage: this page still has them. */ }
  }

  get size() {
    return this.entries.size;
  }

  /** No session on this page: nothing is held in it. Reports kept for the account wait for its return. */
  close() {
    this.entries.clear();
    this.owner = null;
  }

  /** Sign-out: nothing is held here or kept in the browser. */
  clear() {
    this.close();
    try { this.storage()?.removeItem(storageKey); } catch { /* Blocked storage kept nothing. */ }
  }
}

/** One cache per page load; emptied on sign-out so reports never carry across accounts. */
export const websiteAnalyticsReportCache = new ReportCache(24, 60_000, () => {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
});

/**
 * Which of two answers for the same report to show. Responses can arrive out of order, and
 * while another request holds the server's refresh lease an answer may be "collecting" with no
 * rows: a stored report is never replaced by one without rows or by an older stored report.
 */
export function preferReport<T>(current: ReportEnvelope<T> | null, next: ReportEnvelope<T>) {
  if (!current || current.status !== "ready") return next;
  if (next.status !== "ready") return current;
  return (next.updatedAt ?? "") >= (current.updatedAt ?? "") ? next : current;
}

export async function fetchReport<T>(report: AnalyticsReportName, range: AnalyticsRange, device: AnalyticsDevice) {
  const response = await withSupabaseTimeout(
    (signal) => supabase.functions.invoke<ReportEnvelope<T>>("website-analytics", { body: { report, range, device }, signal }),
    30_000,
    "Website analytics",
  );
  if (response.error || !response.data?.status) throw response.error ?? new Error("Analytics unavailable");
  return checkReportVersion(report, response.data);
}

/**
 * The reports service echoes the report it computed. An older deployment of the function
 * ignores the request and returns the seven-day tile summary as "ready"; rendering that as a
 * workspace report would fail, so it is shown as a service that needs updating instead.
 */
export function checkReportVersion<T>(report: AnalyticsReportName, data: ReportEnvelope<T>): ReportEnvelope<T> {
  if (data.status === "ready" && data.report !== report) {
    return { status: "unavailable", report, failure: serviceOutdatedFailure, dashboardUrl: data.dashboardUrl ?? null } as ReportEnvelope<T>;
  }
  return data;
}

export const serviceOutdatedFailure = "service_outdated";

const inFlight = new Map<string, Promise<ReportEnvelope<unknown>>>();

/** One request per report at a time, whoever asks; a full answer is kept for the account that asked. */
function requestOnce<T>(key: string, ask: () => Promise<ReportEnvelope<T>>) {
  const cache = websiteAnalyticsReportCache, account = cache.account, flight = `${account}|${key}`;
  const running = inFlight.get(flight);
  if (running) return running as Promise<ReportEnvelope<T>>;
  const request = ask().then((data) => {
    // Only stored reports are cached; a "collecting" or partial answer is asked again next time.
    if (data.status === "ready" && !data.partial && cache.account === account) cache.set(key, preferReport(cache.peek(key) as ReportEnvelope<T> | null, data));
    return data;
  }).finally(() => inFlight.delete(flight));
  inFlight.set(flight, request);
  return request;
}

export function requestReport<T>(report: AnalyticsReportName, range: AnalyticsRange, device: AnalyticsDevice = "all") {
  return requestOnce(reportKey(report, range, device), () => fetchReport<T>(report, range, device));
}

export const summaryKey = "summary";

/** The home tile's seven-day summary, which the service answers when no report is named. */
export function requestSummary<T extends { status: string }>() {
  return requestOnce(summaryKey, async () => {
    const { data, error } = await withSupabaseTimeout(
      (signal) => supabase.functions.invoke<ReportEnvelope<unknown>>("website-analytics", { body: {}, signal }),
      30_000, "Website analytics",
    );
    if (error || !data?.status) throw error ?? new Error("Analytics unavailable");
    return data;
  }) as Promise<unknown> as Promise<T>;
}

/** Fetch the page's reports ahead of being asked for, one range at a time. Current ones are not asked for again. */
export async function preloadReports(presets: Array<"7d" | "30d" | "90d">) {
  const account = websiteAnalyticsReportCache.account;
  for (const preset of presets) {
    if (websiteAnalyticsReportCache.account !== account) return;
    await Promise.all((["overview", "acquisition"] as const)
      .filter((report) => !websiteAnalyticsReportCache.get(reportKey(report, { preset }, "all")))
      .map((report) => requestReport(report, { preset }).catch(() => null)));
  }
}

/** Run when the browser has nothing better to do. Returns a cancel. */
export function whenIdle(task: () => void) {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(task, { timeout: 3_000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(task, 400);
  return () => window.clearTimeout(id);
}
