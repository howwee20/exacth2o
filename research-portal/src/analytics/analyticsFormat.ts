/** Formatting for website analytics. At ExactH2O's traffic levels the counts are the finding. */

export const collectionStartDate = "2026-10-01";

export function formatCount(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "—" : Math.round(value).toLocaleString("en-US");
}

/** "25%", "2.5%"; nothing when there is no whole to take a share of. */
export function formatPercent(part: number, whole: number) {
  if (!whole) return null;
  const percent = (part / whole) * 100;
  return `${percent.toFixed(percent > 0 && percent < 10 ? 1 : 0)}%`;
}

/**
 * Change against the period before, as "+50%". A zero baseline has no percentage change, and a
 * baseline that starts before collection began is not a baseline: both show nothing.
 */
export function formatChange(input: { value: number; previous: number | null; previousStart?: string | null }) {
  if (input.previousStart && input.previousStart < collectionStartDate) return null;
  if (!input.previous) return null;
  const percent = Math.round(((input.value - input.previous) / input.previous) * 100);
  return `${percent > 0 ? "+" : ""}${percent}%`;
}

export function formatDay(date: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

export function formatRange(start: string, end: string) {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${formatDay(start, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })} – ${formatDay(end, { month: "short", day: "numeric", year: "numeric" })}`;
}

/** A round axis top at or above the largest value, never below 4 so a quiet week is not drawn as a cliff. */
export function axisTop(max: number) {
  if (max <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(max));
  for (const multiple of [1, 2, 4, 5, 10]) if (max <= multiple * step) return multiple * step;
  return 10 * step;
}

/** "3:12 PM" for today, "Dec 26, 3:12 PM" for any other day; null without a usable time. */
export function formatUpdated(iso: string | null | undefined, now = new Date()) {
  const at = new Date(iso ?? "");
  if (!iso || !Number.isFinite(at.getTime())) return null;
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === now.toDateString() ? time : `${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}
