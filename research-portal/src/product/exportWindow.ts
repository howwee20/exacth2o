// The dates the export dialog opens on. Kept apart from the dialog so they can be checked without the backend.
const validTime = (ms: unknown): ms is number => typeof ms === "number" && Number.isFinite(ms) && Math.abs(ms) < 8.64e15;

/** A datetime-local value for the minute at or after this time. A value that is not a time falls back to now. */
export function minuteInputEnd(endMs: number) {
  return new Date(Math.ceil((validTime(endMs) ? endMs : Date.now()) / 60_000) * 60_000).toISOString().slice(0, 16);
}

/** The window to open the export on, or nothing when it is not a real span of time. */
export function usableWindow(window?: { startMs: number; endMs: number } | null) {
  return window && validTime(window.startMs) && validTime(window.endMs) && window.endMs > window.startMs ? window : undefined;
}
