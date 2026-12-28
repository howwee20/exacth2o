import { useCallback, useEffect, useRef, useState } from "react";
import { leaveOutOwnVisits } from "./analytics/ownVisits";
import { scheduleVisiblePolling } from "./visiblePolling";
import { WebsiteAnalyticsSummary, type WebsiteAnalyticsSummaryData as Summary } from "./WebsiteAnalyticsSummary";
import { preloadReports, requestSummary, summaryKey, websiteAnalyticsReportCache as cache, whenIdle } from "./websiteAnalyticsClient";

/** Home tile: the last seven days at a glance. The full page opens from it. */
export function WebsiteAnalyticsTile({ userId, onOpen }: { userId: string; onOpen: () => void }) {
  // The last summary this account saw is on screen at once; the current one replaces it when it arrives.
  const [summary, setSummary] = useState<Summary | null>(() => { cache.open(userId); return cache.peek(summaryKey) as Summary | null; });
  const [failed, setFailed] = useState(false);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    try {
      const data = await requestSummary<Summary>();
      if (mounted.current) { setSummary(data); setFailed(false); }
    } catch { if (mounted.current) setFailed(true); }
  }, []);
  useEffect(() => {
    mounted.current = true;
    leaveOutOwnVisits();
    // With the tile's own numbers in, the page behind it is fetched while the browser is idle.
    let cancelIdle = () => {};
    void (cache.get(summaryKey) ? Promise.resolve() : refresh()).then(() => {
      if (!mounted.current) return;
      cancelIdle = whenIdle(() => {
        void import("./analytics/WebsiteAnalyticsWorkspace").catch(() => {});
        void preloadReports(["30d"]);
      });
    });
    // Each read is an Edge invocation and the server caches for five minutes,
    // so match that cadence while visible.
    const stop = scheduleVisiblePolling(refresh, 5 * 60_000);
    return () => { mounted.current = false; cancelIdle(); stop(); };
  }, [refresh]);
  return <div className="portal-launch-card is-website-analytics">
    <WebsiteAnalyticsSummary summary={summary} failed={failed} onOpen={onOpen} />
  </div>;
}
