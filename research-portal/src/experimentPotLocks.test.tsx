import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PhysicalPotMap } from "./autocalibrate/PhysicalPotMap";
import type { FieldMapRow } from "./autocalibrate/fieldMap";
import { useExperimentFieldPots } from "./ExperimentPotPicker";
import { studyHolds, type StudyHolds } from "../../supabase/functions/_shared/pot-availability.mjs";
import type { PairingRow } from "./types";

// The four-pot testbed: its own map, its own pairings, and one study of its own holding all four pots.
const row = (pot: number, status: string) => ({ pot, output: pot, relayAddress: 32, channel: pot, status }) as unknown as FieldMapRow;
const pairings: PairingRow[] = [1, 2, 3, 4].map(pot => ({ id: pot, name: `Bench-Pot${pot}`, zone: 1, pot_number: pot, source_sensor_id: pot, sensor_key: `Q1:${pot}`,
  source_valve_id: pot, valve_key: `0x20:${pot}`, wtc_percent_limit: -1000, valve_open_time_ms: 3000, measurement_interval_ms: 600000 }));
const heldBy = (names: string[], study: string) => studyHolds([{ id: "t", name: study, status: "active", pairing_names: names }]);

function Picker({ map, occupied }: { map: FieldMapRow[]; occupied: StudyHolds }) {
  const model = useExperimentFieldPots(map, pairings, occupied)!;
  return <PhysicalPotMap map={model.fieldMap} experimentPicker={{ selected: new Set(), isAvailable: pot => model.available.has(pot), occupancy: model.occupancy, onToggle: () => {} }} />;
}

describe("pot locks name the local study", () => {
  it("says which testbed study holds each pot, and never Pan", () => {
    const html = renderToStaticMarkup(<Picker map={[1, 2, 3, 4].map(pot => row(pot, "verified"))} occupied={heldBy(pairings.map(p => p.name), "Four-Pot Testbed")} />);
    expect(html).toContain('aria-label="Pot 1, In use by Four-Pot Testbed"');
    expect(html).toContain('title="In use by Four-Pot Testbed"');
    expect(html).toContain("Locked");
    expect(html).not.toMatch(/Pan/);
  });
  it("names the study on a protected pot too, and keeps it unavailable", () => {
    const html = renderToStaticMarkup(<Picker map={[row(1, "protected"), row(2, "verified")]} occupied={heldBy(["Bench-Pot1"], "Drought trial")} />);
    expect(html).toMatch(/data-pot="1"[^>]*aria-label="Pot 1, In use by Drought trial"[^>]*aria-disabled="true"/);
    expect(html).toMatch(/data-pot="2"[^>]*aria-label="Pot 2, Available"/);
    expect(html).not.toMatch(/Pan/);
  });
  it("says locked, without a name, when no study on this system is known to hold a protected pot", () => {
    const html = renderToStaticMarkup(<Picker map={[row(1, "protected")]} occupied={studyHolds([])} />);
    expect(html).toContain('aria-label="Pot 1, locked"');
    expect(html).toContain('title="Locked"');
    expect(html).not.toMatch(/Pan/);
  });
});
