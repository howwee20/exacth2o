import { PortalHomeButton } from "../product/PortalHomeButton";
import { useCallback, useEffect, useRef, useState } from "react";
import { scheduleVisiblePolling } from "../visiblePolling";
import "./analytics.css";
import { type AnalyticsRange, type AnalyticsReportName, fetchReport, preferReport, type ReportEnvelope, reportKey, serviceOutdatedFailure, websiteAnalyticsReportCache } from "../websiteAnalyticsClient";
import { formatChange, formatRange } from "./analyticsFormat";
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
      const data = await fetchReport<T>(report, range, "all");
      // Only stored reports are cached; a "collecting" answer is asked again next time.
      if (data.status === "ready" && !data.partial) reportCache.set(key, preferReport(reportCache.peek(key) as ReportEnvelope<T> | null, data));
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

const sessions = (rows: OutcomeRow[]) => rows.map((row) => ({ key: row.key, value: row.sessions }));
const titled = (rows: OutcomeRow[]) => rows.map((row) => ({ key: row.key.charAt(0).toUpperCase() + row.key.slice(1), value: row.sessions }));

export default function WebsiteAnalyticsWorkspace({ onBack }: { onBack: () => void }) {
  const [preset, setPreset] = useState<Preset>("30d");
  const [range, setRange] = useState<AnalyticsRange>({ preset: "30d" });
  const overview = useReport<OverviewData>("overview", range);
  const acquisition = useReport<AcquisitionData>("acquisition", range);
  const choose = (next: Preset) => {
    setPreset(next);
    setRange({ preset: next });
  };

  const data = overview.data?.status === "ready" ? (overview.data as ReportEnvelope<OverviewData> & OverviewData) : null;
  const sources = acquisition.data?.status === "ready" ? (acquisition.data as ReportEnvelope<AcquisitionData> & AcquisitionData) : null;
  const loading = overview.loading || acquisition.loading;
  const span = data?.range;
  const change = (metric: Metric | null | undefined) => metric ? formatChange({ value: metric.value, previous: metric.previous, previousStart: span?.previousStart }) : null;
  const updated = data?.updatedAt ? new Date(data.updatedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : null;
  const days = data?.days ?? [];
  const series = (pick: (day: OverviewData["days"][number]) => number) => days.map((day) => ({ date: day.date, value: pick(day), partial: day.partial }));
  const inquiries = data ? data.acceptedInquiries ?? data.analyticsInquiries : null;
  const overviewHold = hold(overview);
  const sourcesHold = hold(acquisition);

  return (
    <section className="sales-support-main website-analytics-page analytics-workspace" aria-label="Web Analytics" aria-busy={loading}>
      <PortalHomeButton onClick={onBack} />
      <header className="an-head">
        <div>
          <h1 className="px-title">Website analytics</h1>
          <p className="an-status" role="status" aria-live="polite">
            {span ? <span>{formatRange(span.start, span.end)}</span> : null}
            {loading ? <span>{data ? "Refreshing…" : "Loading…"}</span> : updated ? <span>Updated {updated}{data?.stale ? " · delayed" : ""}</span> : null}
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
          <TrendCard label="Sessions" total={data.sessions.value} change={change(data.sessions)} points={series((day) => day.sessions)} />
          <TrendCard label="Page views" total={data.pageviews.value} change={change(data.pageviews)} points={series((day) => day.pageviews)} />
          <TrendCard label="Inquiries" kind="bars" total={inquiries?.value} change={change(inquiries)} points={series((day) => day.acceptedInquiries ?? day.inquiries)} />
          <AnalyticsCard label="Funnel">
            <BarList
              shareOf={data.sessions.value}
              rows={[
                { key: "Sessions", value: data.sessions.value },
                { key: "Engaged", value: data.engagedSessions.value },
                { key: "Used the demo", value: data.demoInteractionSessions.value },
                { key: "Quote page", value: data.quotePageSessions.value },
                { key: "Started the form", value: data.formStartSessions.value },
                { key: "Inquiries", value: inquiries?.value ?? 0 },
              ]}
            />
          </AnalyticsCard>
          <AnalyticsCard label="Sources">{sources ? <BarList rows={sessions(sources.referrers)} /> : <p className="an-empty">{sourcesHold}</p>}</AnalyticsCard>
          <AnalyticsCard label="First page">{sources ? <BarList rows={sessions(sources.landingPages)} /> : <p className="an-empty">{sourcesHold}</p>}</AnalyticsCard>
          <AnalyticsCard label="Devices">{sources ? <BarList rows={titled(sources.devices)} /> : <p className="an-empty">{sourcesHold}</p>}</AnalyticsCard>
        </div>
      ) : <p className="an-empty an-hold" role={overview.error ? "alert" : undefined}>{overviewHold}</p>}
    </section>
  );
}
