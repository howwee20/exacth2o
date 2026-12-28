import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase", () => ({ supabase: {} }));
const { checkReportVersion, preferReport, ReportCache, reportKey, serviceOutdatedFailure } = await import("./websiteAnalyticsClient");
type Envelope = import("./websiteAnalyticsClient").ReportEnvelope<unknown>;

const ready = (updatedAt: string): Envelope => ({ status: "ready", report: "overview", updatedAt });
const answer = (status: Envelope["status"]): Envelope => ({ status, report: "overview" });

describe("website analytics client", () => {
  it("never replaces a stored report with an empty or older answer", () => {
    const stored = ready("2026-10-07T16:05:00Z");
    // Another request held the refresh lease: no rows were stored yet when this answer was made.
    expect(preferReport(stored, answer("collecting"))).toBe(stored);
    expect(preferReport(stored, answer("unavailable"))).toBe(stored);
    expect(preferReport(stored, ready("2026-10-07T16:00:00Z"))).toBe(stored);
    const newer = ready("2026-10-07T16:10:00Z");
    expect(preferReport(stored, newer)).toBe(newer);
    const collecting = answer("collecting");
    expect(preferReport(collecting, stored)).toBe(stored);
    expect(preferReport(null, collecting)).toBe(collecting);
  });

  it("keys reports by name, range and device, and expires cached answers", () => {
    expect(reportKey("overview", { preset: "7d" }, "all")).not.toBe(reportKey("overview", { preset: "7d" }, "mobile"));
    const cache = new ReportCache(2, 60_000);
    cache.set("a", ready("x"), 0);
    expect(cache.get("a", 30_000)).not.toBeNull();
    expect(cache.get("a", 61_000)).toBeNull();
    expect(cache.peek("a")).not.toBeNull();
    cache.set("b", ready("x"), 0);
    cache.set("c", ready("x"), 0);
    expect(cache.size).toBe(2);
  });

  it("treats the old tile-only service's answer as an outdated service, not a report", () => {
    // The function at 14bab83 ignores the request body and returns the tile summary as "ready".
    const old = { status: "ready", visitors: 12, demoClicks: 1, quoteClicks: 2, inquiries: 1, days: [] } as unknown as Envelope;
    const checked = checkReportVersion("overview", old);
    expect(checked.status).toBe("unavailable");
    expect(checked.failure).toBe(serviceOutdatedFailure);
    const current = { status: "ready", report: "overview" } as Envelope;
    expect(checkReportVersion("overview", current)).toBe(current);
    const collecting = answer("collecting");
    expect(checkReportVersion("overview", collecting)).toBe(collecting);
  });

  it("keeps reports in the browser for one account, and drops them on sign-out", () => {
    const disk = new Map<string, string>();
    const storage = { getItem: (key: string) => disk.get(key) ?? null, setItem: (key: string, value: string) => void disk.set(key, value), removeItem: (key: string) => void disk.delete(key) };
    const page = () => new ReportCache(24, 60_000, () => storage);
    const first = page();
    first.set("a", ready("x"));
    expect(disk.size).toBe(0); // Nothing is kept before an account is known.
    first.open("ana");
    first.set("a", ready("x"));
    const next = page();
    next.close(); // A page load starts without a session; that must not cost the account its reports.
    next.open("ana");
    expect(next.peek("a")).not.toBeNull();
    const other = page();
    other.open("ben");
    expect(other.peek("a")).toBeNull();
    expect(disk.size).toBe(0);
    next.set("a", ready("x"));
    next.clear();
    expect(next.peek("a")).toBeNull();
    expect(disk.size).toBe(0);
  });

  it("does not ask again for a report the server would answer unchanged", () => {
    const start = Date.parse("2026-12-27T12:00:00Z");
    const cache = new ReportCache(24, 60_000);
    cache.set("a", ready("2026-12-27T11:59:00Z"), start);
    expect(cache.get("a", start + 3 * 60_000)).not.toBeNull();
    expect(cache.get("a", start + 4.5 * 60_000)).toBeNull();
    cache.set("b", { ...ready("2026-12-27T11:59:00Z"), stale: true }, start);
    expect(cache.get("b", start + 2 * 60_000)).toBeNull();
  });
});
