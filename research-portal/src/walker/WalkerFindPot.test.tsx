import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { searchPots } from "../potIdentity";
import { WateringBlocked } from "../product/FindPotDialog";
import type { WalkerLiveSnapshot } from "../walkerObservation";
import { walkerFindPotData } from "./walkerFindPotData";

vi.mock("../supabase", () => ({ supabase: {} }));

const at = "2026-12-02T12:37:52.000Z";
const sensor = (id: number, pot: number, address: string) => ({
  source_sensor_id: id, sensor_key: `D30GQN2F:${address}`, display_label: `${pot}-${address}`, source_pairing_name: `Walker-${pot}-${address}`,
  position_number: pot, board_serial_id: "D30GQN2F", sensor_address: address, latest_calibrated_value: -1.3, latest_reading_at: at, live_point_count: 2,
});
const snapshot = {
  sensors: [sensor(960, 96, "d"), sensor(950, 95, "e")],
  series: [{ source_sensor_id: 960, display_label: "96-d", source_pairing_name: "Walker-96-d", position_number: 96, board_serial_id: "D30GQN2F",
    points: [{ at, minimum: -1.3, maximum: -1.3, average: -1.3, sample_count: 1 }] }],
} as unknown as WalkerLiveSnapshot;

describe("Find pot on Walker Pi", () => {
  it("searches Walker's own sensors: pot 96 is sensor 96-d with its own readings", () => {
    const data = walkerFindPotData(snapshot);
    const [found] = searchPots("96", data.pairings, []);
    expect(found.pairing.pot_number).toBe(96);
    expect(found.pairing.sensor_key).toBe("D30GQN2F:d");
    expect(data.labels.get(found.pairing.name)).toBe("96-d");
    expect(data.readings.filter((reading) => reading.pairing_name === found.pairing.name).map((reading) => reading.calibrated_value)).toEqual([-1.3]);
  });

  it("has no valve to offer: Walker's pots carry no valve route at all", () => {
    const data = walkerFindPotData(snapshot);
    expect(data.pairings.every((pairing) => pairing.valve_key === "" && pairing.source_valve_id === null)).toBe(true);
    expect(JSON.stringify(data)).not.toMatch(/0x20|channel/);
  });

  it("is empty until Walker's snapshot has loaded, never another machine's pots", () => {
    expect(walkerFindPotData(null)).toEqual({ pairings: [], labels: new Map(), readings: [] });
  });

  it("shows why there is no valve control as a short label", () => {
    const html = renderToStaticMarkup(<WateringBlocked reason="No valves on this machine" />);
    expect(html).toContain("No valves on this machine");
    expect(html).not.toMatch(/button/);
  });
});
