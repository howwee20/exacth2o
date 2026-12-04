import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FleetTable, matchText, type FleetRow } from "./FleetStatus";

vi.mock("../supabase", () => ({ supabase: {} }));

const row = (label: string, differences: string[] | null, release: string | null = "exacth2o-control-executor/0.5.0+r7", reported_at: string | null = "2026-12-04T05:38:00Z"): FleetRow =>
  ({ label, project_id: `${label}-project`, device_id: `${label}-device`, release, reported_at, differences });

const cells = (html: string) => [...html.matchAll(/<t[dh](?:\s[^>]*)?>(.*?)<\/t[dh]>/g)].map(match => match[1]);

describe("machines table", () => {
  it("says Yes for a machine that matches Rhee", () => {
    const html = renderToStaticMarkup(<FleetTable rows={[row("Rhee", []), row("Walker Pi", null)]} />);
    const all = cells(html);
    expect(all.slice(0, 4)).toEqual(["Machine", "Version", "Last report", "Match"]);
    expect(all[4]).toBe("Rhee");
    expect(all[5]).toBe("0.5.0+r7");
    expect(all[7]).toBe("Yes");
    expect(all[8]).toBe("Walker Pi");
    expect(all[11]).toBe("Yes");
  });
  it("lists short names for what differs, and shows a machine that never reported", () => {
    const html = renderToStaticMarkup(<FleetTable rows={[row("North House", ["pulse_seconds", "default_curve", "release"], null, null)]} />);
    expect(cells(html).slice(4)).toEqual(["North House", "None", "Never", "Pulse, Curve, Version"]);
    expect(matchText(["single_pulse_seconds"])).toBe("Single pulse");
  });
});
