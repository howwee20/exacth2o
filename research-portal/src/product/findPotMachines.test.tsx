import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PortalExperiment } from "../experimentRegistry";
import type { PairingRow } from "../types";
import { FindPotDialog } from "./FindPotDialog";
import { experimentColor, machineColors, potGroups, type PotMachine } from "./findPotMachines";

vi.mock("../supabase", () => ({ supabase: {} }));

const pot = (number: number) => ({ name: `Zone1-Pot${number}`, zone: 1, pot_number: number, sensor_key: `B:${number}` }) as unknown as PairingRow;
const study = (id: string, pots: number[], status = "active") => ({ id, name: `Study ${id}`, mode: "observation", status, startedAt: "2026-12-01T00:00:00Z", groupNames: [], assignments: [],
  pairingNames: pots.map((number) => `Zone1-Pot${number}`) }) as unknown as PortalExperiment;

describe("Find a pot colours", () => {
  it("keeps each system's own colour and gives the rest stand-ins unlike it", () => {
    const colors = machineColors([{ id: "a", color: "#3f9684" }, { id: "b", color: null }, { id: "c", color: null }]);
    expect(colors.get("a")).toBe("#3f9684");
    expect(new Set(colors.values()).size).toBe(3);
  });

  it("colours a system's experiments differently, starting from the system's colour", () => {
    expect(experimentColor("#3f9684", 0)).toMatch(/^hsl\(168 /);
    expect(new Set([0, 1, 2, 3, 4, 5].map((index) => experimentColor("#3f9684", index))).size).toBe(6);
    // A grey system has no hue to turn, so its experiments differ in lightness.
    expect(experimentColor("#8e8e93", 1)).not.toBe(experimentColor("#8e8e93", 0));
  });
});

describe("Find a pot groups", () => {
  it("puts every pot once, under the experiment using it now or under none", () => {
    const groups = potGroups({ pairings: [pot(10), pot(2), pot(1), pot(7), pot(8)], experiments: [study("one", [1, 2, 10]), study("old", [7], "archived"), study("two", [8])] }, "#3f9684", Date.parse("2026-12-27T00:00:00Z"));
    expect(groups.map((group) => [group.name, group.pairings.map((item) => item.pot_number)])).toEqual([["Study one", [1, 2, 10]], ["Study two", [8]], ["Not in an experiment", [7]]]);
    expect(new Set(groups.map((group) => group.color)).size).toBe(3);
  });
});

describe("Find a pot dialog", () => {
  const show = (others: PotMachine[]) => renderToStaticMarkup(<FindPotDialog open onClose={() => {}} machineId="a" machineName="Rhee Lab" machineColor="#3f9684" pairings={[pot(1)]} experiments={[study("one", [1])]}
    others={others} routeFor={(name) => ({ view: "pot", pot: name })} />);
  const other: PotMachine = { id: "b", name: "Testbed", color: null, pairings: [pot(4)], experiments: [], project: "b" };

  it("lists an account's only system without tabs", () => {
    const html = show([]);
    expect(html).not.toContain("All systems");
    expect(html).toContain("Pot 1, Study one, Rhee Lab");
  });

  it("gives every system a tab and opens another system's pot on that system's page", () => {
    const html = show([other]);
    expect(html).toContain("All systems");
    expect(html).toMatch(/href="\/portal\?pot=Zone1-Pot4&amp;project=b"[^>]*aria-label="Pot 4, Not in an experiment, Testbed"/);
  });

  it("says a system could not be read instead of showing it empty", () => {
    const html = show([{ ...other, pairings: [], state: "failed" }]);
    expect(html).toContain("Testbed could not be read");
    expect(html).not.toContain("No pots set up");
  });
});
