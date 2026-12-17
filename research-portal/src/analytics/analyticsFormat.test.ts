import { describe, expect, it } from "vitest";
import { axisTop, formatChange, formatCount, formatPercent, formatRange } from "./analyticsFormat";

describe("analytics formatting", () => {
  it("shows a count, and a dash when there is none", () => {
    expect(formatCount(1234)).toBe("1,234");
    expect(formatCount(null)).toBe("—");
  });

  it("gives a share only when there is a whole", () => {
    expect(formatPercent(3, 12)).toBe("25%");
    expect(formatPercent(1, 40)).toBe("2.5%");
    expect(formatPercent(0, 0)).toBeNull();
  });

  it("never reports growth from a zero baseline or a baseline before collection began", () => {
    expect(formatChange({ value: 6, previous: 4 })).toBe("+50%");
    expect(formatChange({ value: 3, previous: 4 })).toBe("-25%");
    expect(formatChange({ value: 5, previous: 0 })).toBeNull();
    expect(formatChange({ value: 5, previous: null })).toBeNull();
    expect(formatChange({ value: 6, previous: 4, previousStart: "2026-09-08" })).toBeNull();
  });

  it("formats date ranges in calendar terms", () => {
    expect(formatRange("2026-10-01", "2026-10-07")).toBe("Oct 1 – Oct 7, 2026");
    expect(formatRange("2026-12-20", "2027-01-05")).toBe("Dec 20, 2026 – Jan 5, 2027");
  });

  it("tops the axis at a round number at or above the largest day", () => {
    expect(axisTop(0)).toBe(4);
    expect(axisTop(3)).toBe(4);
    expect(axisTop(7)).toBe(10);
    expect(axisTop(18)).toBe(20);
    expect(axisTop(34)).toBe(40);
    expect(axisTop(100)).toBe(100);
    expect(axisTop(260)).toBe(400);
  });
});
