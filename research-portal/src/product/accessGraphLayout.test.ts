import { describe, expect, it } from "vitest";
import { buildAccessGraph, layoutAccessGraph, type GraphMachineData } from "./accessGraphLayout";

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
    expect(ownerLinks(graph)).toEqual([
      "p:admin@example.invalid>e:rhee:calibration-test",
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
    expect(graph.edges.filter(edge => edge.kind === "access")).toHaveLength(2);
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

  it("describes people and studies in short labels", () => {
    const graph = buildAccessGraph([rhee, walker]);
    const detail = (id: string) => graph.nodes.find(node => node.id === id)?.detail;
    expect(detail("p:admin@example.invalid")).toBe("Administrator · 2 systems · owns 1");
    expect(detail("p:pan@example.invalid")).toBe("Researcher · 1 system · owns 1");
    expect(detail("p:left@example.invalid")).toBe("No system access · owns 1");
    expect(detail("e:rhee:calibration-test")).toBe("1 pot · Admins only");
    expect(detail("e:rhee:pan-drought")).toBe("12 pots");
    expect(detail("m:rhee")).toBe("3 experiments · 2 people");
  });

  it("keeps systems and experiments where they were and places an owner without access beside their study", () => {
    const withOwners = buildAccessGraph([rhee, walker]);
    const without = buildAccessGraph([{ ...rhee, owners: [] }, { ...walker, owners: [] }]);
    const a = layoutAccessGraph(withOwners.nodes, withOwners.edges), b = layoutAccessGraph(without.nodes, without.edges);
    for (const node of without.nodes.filter(node => node.kind !== "person")) expect(a.places.get(node.id)).toEqual(b.places.get(node.id));
    const people = withOwners.nodes.filter(node => node.kind === "person").map(node => a.places.get(node.id)!.y).sort((x, y) => x - y);
    for (let index = 1; index < people.length; index++) expect(people[index] - people[index - 1]).toBeGreaterThanOrEqual(48);
    expect(a.places.get("p:left@example.invalid")!.x).toBe(a.places.get("p:pan@example.invalid")!.x);
  });
});
