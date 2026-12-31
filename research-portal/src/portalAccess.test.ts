import { describe, expect, it } from "vitest";

import {
  hasExperimentSettingsAccess,
  hasProjectDataReadAccess,
  hasSalesSupportAccess,
  parsePortalRole,
  resolveSalesSupportProject,
} from "./portalAccess";

describe("portal role authorization", () => {
  it("requires separate inbox approval even for admins and respects demotion", () => {
    expect(hasSalesSupportAccess("admin", true)).toBe(true);
    for (const approval of [false, undefined, null, "true", 1]) {
      expect(hasSalesSupportAccess("admin", approval)).toBe(false);
    }
    for (const role of ["researcher", "viewer", null] as const) {
      expect(hasSalesSupportAccess(role, true)).toBe(false);
    }
    expect(hasProjectDataReadAccess("admin")).toBe(true);
    expect(hasExperimentSettingsAccess("admin")).toBe(true);
  });
  it("preserves every database portal role without widening unknown values", () => {
    expect(parsePortalRole("admin")).toBe("admin");
    expect(parsePortalRole("researcher")).toBe("researcher");
    expect(parsePortalRole("viewer")).toBe("viewer");
    expect(parsePortalRole("owner")).toBeNull();
    expect(parsePortalRole("member")).toBeNull();
    expect(parsePortalRole(null)).toBeNull();
  });

  it("keeps viewer access read-only while preserving researcher settings", () => {
    expect(hasExperimentSettingsAccess("admin")).toBe(true);
    expect(hasExperimentSettingsAccess("researcher")).toBe(true);
    expect(hasExperimentSettingsAccess("viewer")).toBe(false);
    expect(hasExperimentSettingsAccess(null)).toBe(false);
  });

  it("allows every portal member to read project data without widening anonymous access", () => {
    expect(hasProjectDataReadAccess("admin")).toBe(true);
    expect(hasProjectDataReadAccess("researcher")).toBe(true);
    expect(hasProjectDataReadAccess("viewer")).toBe(true);
    expect(hasProjectDataReadAccess(null)).toBe(false);
  });
});

describe("Sales & Support workspace", () => {
  const rows = [
    { project_id: "viewer-machine", role: "viewer" },
    { project_id: "other-machine", role: "admin" },
    { project_id: "inbox", role: "admin" },
    { project_id: "another-machine", role: "admin" },
  ];

  it("uses the first staff-approved membership and stops checking once it finds it", async () => {
    const checked: string[] = [];
    const result = await resolveSalesSupportProject(rows, async id => {
      checked.push(id);
      return id === "inbox";
    });
    expect(result).toBe("inbox");
    expect(checked).toEqual(["other-machine", "inbox"]);
  });

  it("requires explicit staff approval and admin membership on the same project", async () => {
    for (const role of ["researcher", "viewer", "unknown"]) {
      const demoted = rows.map(row => row.project_id === "inbox" ? { ...row, role } : row);
      expect(await resolveSalesSupportProject(demoted, async id => id === "inbox")).toBeNull();
    }
    expect(await resolveSalesSupportProject([], async () => true)).toBeNull();
    expect(await resolveSalesSupportProject(rows, async () => "true")).toBeNull();
    expect(await resolveSalesSupportProject(rows, async () => { throw new Error("offline"); })).toBeNull();
  });

  it("can still find an approved inbox if a different machine's check failed", async () => {
    expect(await resolveSalesSupportProject(rows, async id => {
      if (id === "other-machine") throw new Error("timeout");
      return id === "inbox";
    })).toBe("inbox");
  });
});
