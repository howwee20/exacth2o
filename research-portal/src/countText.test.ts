import { describe, expect, it } from "vitest";
import { countText, fixed, plural } from "./countText";

describe("counts and values", () => {
  it("uses the singular noun for exactly one", () => {
    expect(countText(1, "reading")).toBe("1 reading");
    expect(countText(0, "reading")).toBe("0 readings");
    expect(countText(39852, "reading")).toBe("39,852 readings");
    expect(countText(1, "person", "people")).toBe("1 person");
    expect(countText(8, "person", "people")).toBe("8 people");
    expect(plural(1, "pot")).toBe("pot");
    expect(plural(12, "pot")).toBe("pots");
  });

  it("never writes negative zero", () => {
    expect(fixed(-0.04)).toBe("0.0");
    expect(fixed(-0)).toBe("0.0");
    expect(fixed(-0.004, 2)).toBe("0.00");
    expect(fixed(-0.06)).toBe("-0.1");
    expect(fixed(31.25)).toBe((31.25).toFixed(1));
    expect(fixed(-12.34, 2)).toBe("-12.34");
    expect(fixed(0.4, 0)).toBe("0");
    expect(fixed(-0.4, 0)).toBe("0");
  });
});
