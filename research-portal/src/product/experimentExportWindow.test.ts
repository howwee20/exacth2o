import { describe, expect, it } from "vitest";
import { minuteInputEnd, usableWindow } from "./exportWindow";

// A completed experiment with no start on record once handed the export a window that was not a real span of
// time, and building a date from it stopped the page.
describe("export window", () => {
  it("keeps a real span of time", () => {
    const window = { startMs: Date.parse("2026-07-01T00:00:00Z"), endMs: Date.parse("2026-07-23T14:46:00Z") };
    expect(usableWindow(window)).toBe(window);
  });
  it("drops a window that is not a real span", () => {
    for (const window of [{ startMs: Number.NaN, endMs: 1 }, { startMs: -Infinity, endMs: Date.now() }, { startMs: 5, endMs: 5 }, { startMs: 9, endMs: 3 }, null, undefined]) {
      expect(usableWindow(window)).toBeUndefined();
    }
  });
  it("never fails on an end that is not a time", () => {
    expect(minuteInputEnd(Number.NaN)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(minuteInputEnd(Date.parse("2026-07-23T14:46:34Z"))).toBe("2026-07-23T14:47");
  });
});
