import { ArrowRight } from "lucide-react";
import { formatUpdated } from "./analytics/analyticsFormat";

export type WebsiteAnalyticsSummaryData = {
  status: "ready" | "setup" | "collecting" | "unavailable";
  dashboardUrl: string | null;
  visitors?: number;
  demoClicks?: number;
  quoteClicks?: number;
  inquiries?: number;
  inquirySource?: "server" | "analytics";
  updatedAt?: string | null;
  stale?: boolean;
};

/** What the tile shows. Does not fetch data. */
export function WebsiteAnalyticsSummary({ summary, failed = false, onOpen }: {
  summary: WebsiteAnalyticsSummaryData | null;
  failed?: boolean;
  onOpen: () => void;
}) {
  const ready = summary?.status === "ready";
  const status = failed || summary?.status === "unavailable" ? "Not loaded" : summary?.status === "setup" ? "Not connected" : summary ? "No data yet" : "Loading…";
  const metrics = [
    // One or two short words each: they share a tile as narrow as 320px.
    { label: "Visitors", value: summary?.visitors },
    { label: "Quote clicks", value: summary?.quoteClicks },
    { label: "Inquiries", value: summary?.inquiries },
  ];
  return <button type="button" className="website-analytics-summary" onClick={onOpen} aria-label="Open website analytics">
    <span className="website-analytics-intro">
      <span className="website-analytics-title">Website analytics</span>
      <span className="website-analytics-period-label">
        Last 7 days{summary?.stale || (failed && ready) ? " · delayed" : ""}
        {formatUpdated(summary?.updatedAt) && summary?.updatedAt ? <> · Updated <time dateTime={summary.updatedAt}>{formatUpdated(summary.updatedAt)}</time></> : null}
      </span>
    </span>
    {ready ? <>
      <span className="website-analytics-basic-stats">
        {metrics.map(metric => <span className="website-analytics-basic-stat" key={metric.label}>
          <strong>{metric.value == null ? "—" : metric.value.toLocaleString()}</strong>
          <span>{metric.label}</span>
        </span>)}
      </span>
    </> : <span className="website-analytics-status" role="status">{status}</span>}
    <ArrowRight className="website-analytics-open" size={18} aria-hidden="true" />
  </button>;
}
