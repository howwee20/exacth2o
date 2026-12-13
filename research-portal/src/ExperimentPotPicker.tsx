import { useMemo, type CSSProperties } from "react";
import { Check } from "lucide-react";
import { groupTones, type ExperimentGroup } from "./experimentGroups";
import { PhysicalPotMap } from "./autocalibrate/PhysicalPotMap";
import { physicalPairings, physicalPotRows, type FieldMapRow } from "./autocalibrate/fieldMap";
import type { PotAvailability } from "./autocalibrate/selection";
import { heldLabel, listedPots, potHolders, type StudyHolds } from "../../supabase/functions/_shared/pot-availability.mjs";
import type { PairingRow } from "./types";

const noAvailability = new Map<string, PotAvailability>();
const noAdapters: readonly string[] = [];

/**
 * The pot map as a study picker. A pot is free under the shared availability rule: no running
 * study holds it, and one controller pairing identifies it. A held pot's label names its study.
 * A pot whose sensor is read through an adapter that is not answering is held back alone, with
 * the adapter named; the rest of the machine stays free.
 */
export function experimentFieldPots(
  fieldMap: readonly FieldMapRow[] | null,
  pairings: readonly PairingRow[],
  holds: StudyHolds,
  darkAdapters: readonly string[] = [],
) {
  if (!fieldMap) return null;
  const physical = physicalPairings(pairings, fieldMap);
  const rows = physicalPotRows(fieldMap, physical, noAvailability);
  const available = new Map<number, PairingRow | null>();
  const occupancy = new Map<number, string>();
  const assignable = new Set<string>();
  const potNumbers = new Map<string, number>();
  // Counted apart so a pot a live study holds, or a locked valve, is never shown as one waiting for AutoPair.
  const unpaired = new Set<number>();
  const locked = new Set<number>();
  const unconfirmed = new Set<number>();
  const sensorDown = new Set<number>();
  for (const { pot, field, owners } of rows) {
    for (const owner of owners) potNumbers.set(owner.name, pot);
    const held = heldLabel(potHolders(pot, holds, physical, fieldMap));
    if (held) { occupancy.set(pot, held); continue; }
    if (field?.status === "protected") { locked.add(pot); continue; }
    if (field?.status !== "verified") { unconfirmed.add(pot); continue; }
    // A verified valve route can be selected even before it has a controller pairing.
    if (!owners.length) { available.set(pot, null); unpaired.add(pot); continue; }
    // Pairings on one valve are one pot, offered once under the name that identifies it.
    const [listed] = listedPots(owners, holds);
    if (!listed.free) { occupancy.set(pot, listed.reason ?? "Unavailable"); continue; }
    const adapter = listed.pairing.sensor_key?.split(":")[0];
    if (adapter && darkAdapters.includes(adapter)) { occupancy.set(pot, `Sensor adapter ${adapter} not answering`); sensorDown.add(pot); continue; }
    available.set(pot, listed.pairing);
    assignable.add(listed.pairing.name);
  }
  return { fieldMap, available, occupancy, assignable, potNumbers, unpaired, locked, unconfirmed, sensorDown };
}

export function useExperimentFieldPots(
  fieldMap: readonly FieldMapRow[] | null,
  pairings: readonly PairingRow[],
  holds: StudyHolds,
  darkAdapters: readonly string[] = noAdapters,
) {
  return useMemo(() => experimentFieldPots(fieldMap, pairings, holds, darkAdapters), [fieldMap, holds, pairings, darkAdapters]);
}

type PickerProps = {
  model: NonNullable<ReturnType<typeof useExperimentFieldPots>>;
  selected: ReadonlySet<string>;
  unpairedPots: ReadonlySet<number>;
  onToggle: (pot: number) => void;
  onRemovePairing: (name: string) => void;
  groupFor: (name: string | null, pot: number | null) => ExperimentGroup | undefined;
  onRemovePending?: (pot:number)=>void;
};

export function ExperimentPotPicker({ model, selected, unpairedPots, onToggle, onRemovePairing, groupFor, onRemovePending }: PickerProps) {
  const selectedInOrder = [
    ...[...selected].map(name => ({ name, number: model.potNumbers.get(name) ?? null })),
    ...[...unpairedPots].map(number => ({ name: null, number })),
  ].sort((left, right) => (left.number ?? Infinity) - (right.number ?? Infinity));
  const groupStyle = (name: string | null, number: number | null) => {
    const group = groupFor(name, number);
    return group && { name: group.name.trim() || "Unnamed group", color: groupTones[group.tone] };
  };
  const selectedGroups = new Map(selectedInOrder.flatMap(({name, number}) => {
    const group = groupStyle(name, number);
    return number != null && group ? [[number, group] as const] : [];
  }));
  const selectedNumbers = new Set(selectedInOrder.flatMap(pot => pot.number == null ? [] : [pot.number]));
  const available = [...model.available.keys()].filter(pot => !selectedNumbers.has(pot));
  const unpairedLeft = available.filter(pot => model.unpaired.has(pot)).length;
  const counts = [
    `${selectedInOrder.length} selected`,
    `${available.length} available${unpairedLeft ? ` (${unpairedLeft} need AutoPair)` : ""}`,
    model.occupancy.size > model.sensorDown.size ? `${model.occupancy.size - model.sensorDown.size} in use` : "",
    model.sensorDown.size ? `${model.sensorDown.size} sensor not answering` : "",
    model.locked.size ? `${model.locked.size} locked` : "",
    model.unconfirmed.size ? `${model.unconfirmed.size} valve not confirmed` : "",
  ].filter(Boolean).join(" · ");
  // Every pot that cannot be picked says why, in the pot's own label.
  const reasons = new Map(model.occupancy);
  for (const pot of model.unconfirmed) reasons.set(pot, "Valve not confirmed");
  return (
    <div className="experiment-builder-pot-section experiment-builder-field-picker">
      <div className="experiment-builder-section-heading">
        <h3>Pots</h3>
        <span aria-live="polite">{counts}</span>
      </div>
      <PhysicalPotMap
        map={model.fieldMap}
        experimentPicker={{
          selected: selectedNumbers,
          groups: selectedGroups,
          isAvailable: pot => model.available.has(pot),
          occupancy: reasons,
          onToggle,
        }}
      />
      {/* The map is the picker. Chosen pots are listed once more only to show each one's group and what it still needs. */}
      {selectedInOrder.length ? <section aria-labelledby="selected-experiment-pots">
        <h4 id="selected-experiment-pots">Selected</h4>
        {(
          <div className="experiment-builder-pot-grid">
            {selectedInOrder.map(({ name, number }) => {
              const label = number == null ? name : "Pot " + number;
              const group = groupStyle(name, number);
              return <button style={group ? {"--group-color": group.color} as CSSProperties : undefined} type="button" key={name ?? number} className="is-selected xb-assigned-pot" aria-label={"Remove " + label + (group ? ", " + group.name : "")} onClick={() => {
                if (name !== null) onRemovePairing(name);
                else if (number !== null) (onRemovePending ?? onToggle)(number);
              }}>
                <span>{label}</span>
                {name === null || (number !== null && model.unpaired.has(number)) ? <small>{group?.name} · Autopair needed</small>
                  : !model.assignable.has(name) ? <small>Unavailable</small>
                    : <><small>{group?.name}</small><Check size={14} aria-hidden="true" /></>}
              </button>;
            })}
          </div>
        )}
      </section> : null}
    </div>
  );
}
