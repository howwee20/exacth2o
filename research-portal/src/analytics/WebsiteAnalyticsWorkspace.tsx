import { PortalHomeButton } from "../product/PortalHomeButton";
import { useCallback, useEffect, useRef, useState } from "react";
import { scheduleVisiblePolling } from "../visiblePolling";
import "./analytics.css";
import { type AnalyticsRange, type AnalyticsReportName, preferReport, preloadReports, type ReportEnvelope, reportKey, requestReport, serviceOutdatedFailure, websiteAnalyticsReportCache, whenIdle } from "../websiteAnalyticsClient";
import { formatChange, formatRange, formatUpdated } from "./analyticsFormat";
import { ownVisitsLeftOut, setOwnVisitsLeftOut } from "./ownVisits";
import { AnalyticsCard, BarList, TrendCard } from "./AnalyticsParts";
import { type AcquisitionData, type Metric, type OutcomeRow, type OverviewData } from "./analyticsTypes";

// Matches the server's five-minute cache; a faster poll only re-reads it.
const refreshMs = 5 * 60_000;
const ranges = [["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"]] as const;
type Preset = typeof ranges[number][0];

const reportCache = websiteAnalyticsReportCache;

/**
 * One report for the range on screen. An answer is shown only if it is for that range, and never
 * replaces a stored report with an empty or older one; `loading` lasts exactly as long as a
 * request for this range is in flight.
 */
function useReport<T>(report: AnalyticsReportName, range: AnalyticsRange) {
  const key = reportKey(report, range, "all");
  const [state, setState] = useState<{ key: string; data: ReportEnvelope<T> | null; loading: boolean; error: boolean }>(
    () => ({ key, data: reportCache.peek(key) as ReportEnvelope<T> | null, loading: false, error: false }),
  );
  const keyRef = useRef(key);
  const pending = useRef(new Map<string, number>());
  useEffect(() => {
    keyRef.current = key;
  }, [key]);

  const load = useCallback(async (force = false) => {
    const fresh = reportCache.get(key);
    if (fresh && !force) {
      setState({ key, data: fresh as ReportEnvelope<T>, loading: false, error: false });
      return;
    }
    const inFlight = pending.current;
    inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
    const settle = () => {
      const remaining = (inFlight.get(key) ?? 1) - 1;
      if (remaining > 0) inFlight.set(key, remaining);
      else inFlight.delete(key);
      return remaining > 0;
    };
    setState((current) => ({ key, data: (current.key === key ? current.data : null) ?? (reportCache.peek(key) as ReportEnvelope<T> | null), loading: true, error: false }));
    try {
      const data = await requestReport<T>(report, range);
      const stillLoading = settle();
      if (keyRef.current !== key) return;
      setState((current) => ({ key, data: preferReport(current.key === key ? current.data : null, data), loading: stillLoading, error: false }));
    } catch {
      const stillLoading = settle();
      if (keyRef.current !== key) return;
      setState((current) => ({ ...current, key, loading: stillLoading, error: true }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    void load();
    return scheduleVisiblePolling(() => load(true), refreshMs);
  }, [load]);

  const current = state.key === key ? state : { key, data: reportCache.peek(key) as ReportEnvelope<T> | null, loading: true, error: false };
  return { ...current, reload: () => load(true) };
}

/** Why a report has nothing to draw, or null when it does. */
function hold(result: { data: ReportEnvelope<unknown> | null; loading: boolean; error: boolean }) {
  const { data } = result;
  if (data?.status === "ready") return null;
  if (result.error) return "Not loaded";
  if (data?.status === "setup") return "Not connected";
  if (data?.status === "unavailable") return data.failure === serviceOutdatedFailure ? "Server function out of date" : "Not computed";
  if (data?.status === "collecting") return "No results yet";
  return "Loading…";
}

const visits = (rows: OutcomeRow[]) => rows.map((row) => ({ key: row.key, value: row.sessions }));

/**
 * What the founders ask of the website: how many people come, how many write, where the rest stop
 * on the way, and where they came from.
 */
export default function WebsiteAnalyticsWorkspace({ userId, onBack }: { userId: string; onBack: () => void }) {
  // The last reports this account saw are drawn at once while the current ones load.
  useState(() => reportCache.open(userId));
  const [preset, setPreset] = useState<Preset>("30d");
  const [range, setRange] = useState<AnalyticsRange>({ preset: "30d" });
  const overview = useReport<OverviewData>("overview", range);
  const acquisition = useReport<AcquisitionData>("acquisition", range);
  const [leftOut, setLeftOut] = useState(ownVisitsLeftOut);
  const choose = (next: Preset) => {
    setPreset(next);
    setRange({ preset: next });
  };

  const data = overview.data?.status === "ready" ? (overview.data as ReportEnvelope<OverviewData> & OverviewData) : null;
  const sources = acquisition.data?.status === "ready" ? (acquisition.data as ReportEnvelope<AcquisitionData> & AcquisitionData) : null;
  const loading = overview.loading || acquisition.loading;
  const span = data?.range;
  const change = (metric: Metric | null | undefined) => {
    const percent = metric ? formatChange({ value: metric.value, previous: metric.previous, previousStart: span?.previousStart }) : null;
    return percent && span ? `${percent} on the ${span.days} days before` : null;
  };
  const updated = formatUpdated(data?.updatedAt);
  const behind = data?.stale || overview.error || acquisition.error;
  const days = data?.days ?? [];
  const series = (pick: (day: OverviewData["days"][number]) => number) => days.map((day) => ({ date: day.date, value: pick(day), partial: day.partial }));
  const inquiries = data ? data.acceptedInquiries ?? data.analyticsInquiries : null;
  const overviewHold = hold(overview);
  const sourcesHold = hold(acquisition);

  // With this range on screen, the other two are fetched ahead so choosing one is immediate.
  const ready = Boolean(data && sources) && !loading;
  useEffect(() => {
    if (!ready) return;
    return whenIdle(() => void preloadReports(ranges.map(([id]) => id)));
  }, [ready]);

  return (
    <section className="sales-support-main website-analytics-page analytics-workspace" aria-label="Web Analytics" aria-busy={loading}>
      <PortalHomeButton onClick={onBack} />
      <header className="an-head">
        <div>
          <h1 className="px-title">Website analytics</h1>
          <p className="an-status" role="status" aria-live="polite">
            {span ? <span>{formatRange(span.start, span.end)}</span> : null}
            {loading ? <span>{data ? "Refreshing…" : "Loading…"}</span> : updated ? <span>Updated {updated}{behind ? " · delayed" : ""}</span> : null}
            <button type="button" onClick={() => { overview.reload(); acquisition.reload(); }} disabled={loading}>Refresh</button>
          </p>
        </div>
        <div className="an-range" role="group" aria-label="Range">
          {ranges.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={preset === id} onClick={() => choose(id)}>{label}</button>
          ))}
        </div>
      </header>

      {data ? (
        <div className="an-grid">
          <TrendCard label="Visitors" total={data.visitors.value} change={change(data.visitors)} points={series((day) => day.visitors)} />
          <TrendCard label="Inquiries" kind="bars" total={inquiries?.value} change={change(inquiries)} points={series((day) => day.acceptedInquiries ?? day.inquiries)} />
          <AnalyticsCard label="From visit to inquiry">
            <BarList
              shareOf={data.sessions.value}
              rows={[
                { key: "Visits", value: data.sessions.value },
                { key: "Opened the quote page", value: data.quotePageSessions.value },
                { key: "Started the form", value: data.formStartSessions.value },
                { key: "Sent an inquiry", value: inquiries?.value ?? 0 },
              ]}
            />
          </AnalyticsCard>
          <AnalyticsCard label="Where visits come from">{sources ? <BarList limit={4} rows={visits(sources.referrers)} /> : <p className="an-empty">{sourcesHold}</p>}</AnalyticsCard>
        </div>
      ) : <p className="an-empty an-hold" role={overview.error ? "alert" : undefined}>{overviewHold}</p>}
      <p className="an-own">
        Visits from this browser are {leftOut ? "not counted" : "counted"}.
        <button type="button" onClick={() => { if (setOwnVisitsLeftOut(!leftOut)) setLeftOut(!leftOut); }}>{leftOut ? "Count them" : "Leave them out"}</button>
      </p>
    </section>
  );
}
