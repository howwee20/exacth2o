import { useState } from "react";
import type { PairingRow } from "../types";

/** Resolve selected pots against this installation's reported inventory without issuing controller commands. */
export function RecordedPairings({ pairings, names, unpaired, potNumbers, range, rangeExample = "1–4 or 1, 7", setRange, addMatches, group, ready }: {
  potNumbers?: ReadonlyMap<string,number>; rangeExample?: string; range: string; setRange: (value: string) => void;
  addMatches: () => void; group: string; ready: boolean;
  pairings: readonly PairingRow[]; names: ReadonlySet<string>; unpaired: ReadonlySet<number>;
}) {
  const [open, setOpen] = useState(false);
  const numberOf = (pair: PairingRow) => potNumbers?.get(pair.name) ?? pair.pot_number;
  const selected = pairings.filter(pair => names.has(pair.name));
  const missing = [...names].filter(name => !selected.some(pair => pair.name === name));
  return <section className="xb-section" aria-label="Sensor pairing">
    <div className="xb-heading"><h3>Sensor pairing</h3>
      <button type="button" className="xb-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide recorded matches" : "Match from sensor inventory"}
      </button>
    </div>
    {open && <div>
      <div className="xb-range"><label>Pot numbers to match<input value={range} placeholder={rangeExample}
        onChange={event => setRange(event.target.value)} /></label>
        <button type="button" className="is-secondary" disabled={!ready || !range.trim()} onClick={addMatches}>Add matches to {group}</button></div>
      {!names.size && !unpaired.size ? <p>Select pots to look up their sensors.</p> : <p>Recorded pot assignments · no watering</p>}
      <ul>{selected.map(pair => {
        const matches = pairings.filter(row => row.sensor_key === pair.sensor_key || numberOf(row) === numberOf(pair));
        const unique = pair.sensor_key && matches.every(row => row.sensor_key === pair.sensor_key && numberOf(row) === numberOf(pair));
        return <li key={pair.name}>Pot {numberOf(pair)} · {unique ? pair.sensor_key : pair.sensor_key ? "Needs verification" : "Awaiting probe ID"}</li>;
      })}
      {missing.map(name => <li key={name}>{name} · Assignment unavailable</li>)}
      {[...unpaired].sort((a,b)=>a-b).map(pot => <li key={pot}>Pot {pot} · No recorded sensor</li>)}</ul>
    </div>}
  </section>;
}
