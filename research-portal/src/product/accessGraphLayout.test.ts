import { describe, expect, it } from "vitest";
import { accessTable, buildAccessGraph, labelWidth, layoutAccessGraph, nodeRadius, splitBySystem, type GraphMachineData, type GraphNode } from "./accessGraphLayout";

const rhee: GraphMachineData = {
  id: "rhee", name: "Rhee Lab",
  team: [{ email: "Admin@Example.invalid", role: "admin" }, { email: "pan@example.invalid", role: "researcher" }],
  studies: [
    { id: "pan-drought", key: "db-1", name: "Pan drought", count: 12 },
    { id: "calibration-test", key: "db-2", name: "Calibration Test", count: 1 },
    { id: "legacy", key: "db-3", name: "pan", count: 4 },
  ],
  owners: [
    { study_id: "db-1", owner_email: "pan@example.invalid", visible_to_roles: ["admin", "researcher"] },
    { study_id: "db-2", owner_email: "ADMIN@example.invalid", visible_to_roles: ["admin"] },
    { study_id: "db-3", owner_email: null, visible_to_roles: ["admin", "researcher"] },
  ],
};
const walker: GraphMachineData = {
  id: "walker", name: "Walker Pi",
  team: [{ email: "admin@example.invalid", role: "admin" }, { email: "hardaway@example.invalid", role: "researcher" }],
  studies: [{ id: "w-1", key: "w-1", name: "Hardaway_Switchgrass", count: 6 }, { id: "w-2", key: "w-2", name: "Test", count: 96 }],
  owners: [{ study_id: "w-1", owner_email: "hardaway@example.invalid" }, { study_id: "w-2", owner_email: "left@example.invalid" }],
};
const ownerLinks = (graph: ReturnType<typeof buildAccessGraph>) => graph.edges.filter(edge => edge.kind === "owner").map(edge => `${edge.from}>${edge.to}`).sort();

describe("access graph person-to-study links", () => {
  it("links each study to the account recorded as its owner", () => {
    const graph = buildAccessGraph([rhee, walker]);
    // An administrator is never drawn, even as the owner of a study.
    expect(ownerLinks(graph)).toEqual([
      "p:hardaway@example.invalid>e:walker:w-1",
      "p:left@example.invalid>e:walker:w-2",
      "p:pan@example.invalid>e:rhee:pan-drought",
    ]);
    expect(graph.gaps).toEqual([]);
    expect(graph.ownerGaps).toEqual([]);
  });

  it("never links by name: a study called after a person, with no owner on record, has no owner", () => {
    const graph = buildAccessGraph([rhee]);
    expect(graph.edges.filter(edge => edge.to === "e:rhee:legacy" || edge.from === "e:rhee:legacy")).toEqual([{ from: "e:rhee:legacy", to: "m:rhee", kind: "runs" }]);
  });

  it("does not turn system access into study links", () => {
    const graph = buildAccessGraph([{ ...rhee, owners: [] }]);
    expect(ownerLinks(graph)).toEqual([]);
    expect(graph.edges.filter(edge => edge.kind === "access")).toHaveLength(1);
  });

  it("matches owners on the study's database id within its own system", () => {
    // The same id under another system, or a slug that equals another study's key, links nothing.
    const graph = buildAccessGraph([{ ...rhee, owners: [{ study_id: "pan-drought", owner_email: "pan@example.invalid" }, { study_id: "w-1", owner_email: "pan@example.invalid" }] }, { ...walker, owners: [{ study_id: "db-1", owner_email: "hardaway@example.invalid" }] }]);
    expect(ownerLinks(graph)).toEqual([]);
  });

  it("says when owners could not be read and still draws the rest", () => {
    const graph = buildAccessGraph([{ ...rhee, owners: null }, walker]);
    expect(graph.ownerGaps).toEqual(["Rhee Lab"]);
    expect(graph.gaps).toEqual([]);
    expect(ownerLinks(graph)).toHaveLength(2);
    expect(graph.nodes.filter(node => node.kind === "experiment")).toHaveLength(5);
  });

  it("lists each system with its experiments and the people who are not administrators", () => {
    expect(accessTable([rhee, { ...walker, team: null }])).toEqual([
      { id: "rhee", name: "Rhee Lab", people: ["pan@example.invalid"],
        experiments: [{ name: "Pan drought", pots: 12 }, { name: "Calibration Test", pots: 1 }, { name: "pan", pots: 4 }] },
      { id: "walker", name: "Walker Pi", people: null, experiments: [{ name: "Hardaway_Switchgrass", pots: 6 }, { name: "Test", pots: 96 }] },
    ]);
  });

  it("describes people and studies in short labels", () => {
    const graph = buildAccessGraph([rhee, walker]);
    const detail = (id: string) => graph.nodes.find(node => node.id === id)?.detail;
    expect(detail("p:admin@example.invalid")).toBeUndefined();
    expect(detail("p:pan@example.invalid")).toBe("Researcher · 1 system · owns 1");
    expect(detail("p:left@example.invalid")).toBe("No system access · owns 1");
    expect(detail("e:rhee:calibration-test")).toBe("1 pot · Admins only");
    expect(detail("e:rhee:pan-drought")).toBe("12 pots");
    expect(detail("m:rhee")).toBe("3 experiments · 1 person");
  });

  const drawn = (machines: GraphMachineData[], columns?: number) => { const graph = splitBySystem(buildAccessGraph(machines)); return { graph, ...layoutAccessGraph(graph.nodes, graph.edges, columns) }; };

  it("draws each system on its own, with only its own people and experiments", () => {
    const graph = splitBySystem(buildAccessGraph([rhee, walker]));
    const of = (system: string) => graph.nodes.filter(node => node.system === system).map(node => `${node.kind} ${node.label}${node.kind === "person" ? `: ${node.detail}` : ""}`).sort();
    expect(of("m:rhee")).toEqual(["experiment Calibration Test", "experiment Pan drought", "experiment pan", "machine Rhee Lab",
      "person pan@example.invalid: Researcher · owns 1"]);
    // An owner who cannot open the system is still shown with their study.
    expect(of("m:walker")).toEqual(["experiment Hardaway_Switchgrass", "experiment Test", "machine Walker Pi",
      "person hardaway@example.invalid: Researcher · owns 1", "person left@example.invalid: No system access · owns 1"]);
    expect(graph.nodes.every(node => node.system)).toBe(true);
    expect(new Set(graph.nodes.map(node => node.id)).size).toBe(graph.nodes.length);
    // No line ever joins one system's picture to another's.
    const system = new Map(graph.nodes.map(node => [node.id, node.system]));
    for (const edge of graph.edges) expect(system.get(edge.from)).toBe(system.get(edge.to));
    expect(graph.edges.filter(edge => edge.kind === "owner")).toHaveLength(3);
    expect(graph.edges.filter(edge => edge.kind === "access")).toHaveLength(2);
    expect(graph.edges.some(edge => edge.from === "p:left@example.invalid@m:walker" && edge.kind === "access")).toBe(false);
  });

  it("draws the same picture every time, with no circle or name on top of another", () => {
    const a = drawn([rhee, walker]), b = drawn([rhee, walker]);
    expect([...a.places]).toEqual([...b.places]);
    expect(a.places.size).toBe(a.graph.nodes.length);
    const size = (kind: GraphNode["kind"]) => ({ w: labelWidth[kind], h: nodeRadius[kind] * 2 + 24 });
    for (const [i, first] of a.graph.nodes.entries()) for (const second of a.graph.nodes.slice(i + 1)) {
      const p = a.places.get(first.id)!, q = a.places.get(second.id)!, s = size(first.kind), u = size(second.kind);
      // The name hangs under the circle, so each box is measured from its own centre.
      const dy = Math.abs((p.y - nodeRadius[first.kind] + s.h / 2) - (q.y - nodeRadius[second.kind] + u.h / 2));
      expect(Math.abs(p.x - q.x) >= (s.w + u.w) / 2 || dy >= (s.h + u.h) / 2, `${first.label} and ${second.label}`).toBe(true);
    }
    for (const node of a.graph.nodes) {
      const p = a.places.get(node.id)!;
      expect(p.x - labelWidth[node.kind] / 2).toBeGreaterThanOrEqual(0); expect(p.x + labelWidth[node.kind] / 2).toBeLessThanOrEqual(a.width);
      expect(p.y - nodeRadius[node.kind]).toBeGreaterThanOrEqual(0); expect(p.y + nodeRadius[node.kind] + 24).toBeLessThanOrEqual(a.height);
    }
  });

  it("sets the systems side by side or in rows without changing any system's own picture", () => {
    const row = drawn([rhee, walker]), stacked = drawn([rhee, walker], 1);
    expect(stacked.height).toBeGreaterThan(row.height);
    expect(stacked.width).toBeLessThan(row.width);
    // Side by side, everything of Rhee's is left of everything of Walker's.
    const xs = (layout: typeof row, system: string) => layout.graph.nodes.filter(node => node.system === system).map(node => layout.places.get(node.id)!.x);
    expect(Math.max(...xs(row, "m:rhee"))).toBeLessThan(Math.min(...xs(row, "m:walker")));
    // Measured from its own system's corner, each circle is in the same place either way.
    for (const node of row.graph.nodes) {
      const a = row.places.get(node.id)!, b = stacked.places.get(node.id)!, ca = row.origins.get(node.id)!, cb = stacked.origins.get(node.id)!;
      expect({ x: a.x - ca.x, y: a.y - ca.y }).toEqual({ x: b.x - cb.x, y: b.y - cb.y });
    }
  });

  it("lays out one system, many people and nothing at all", () => {
    expect(layoutAccessGraph([], []).places.size).toBe(0);
    const one = drawn([{ ...walker, team: Array.from({ length: 30 }, (_, index) => ({ email: `person${index}@example.invalid`, role: "researcher" })) }]);
    expect(one.places.size).toBe(one.graph.nodes.length);
    for (const point of one.places.values()) { expect(Number.isFinite(point.x)).toBe(true); expect(Number.isFinite(point.y)).toBe(true); }
    expect(new Set([...one.places.values()].map(point => `${point.x},${point.y}`)).size).toBe(one.graph.nodes.length);
  });
});
