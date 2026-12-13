import { useState } from "react";
import type { PairingRow } from "../types";

/** The recorded sensor of each chosen pot, read from this installation's inventory. Sends nothing to the controller. */
export function RecordedPairings({ pairings, names, unpaired, potNumbers }: {
  potNumbers?: ReadonlyMap<string,number>;
  pairings: readonly PairingRow[]; names: ReadonlySet<string>; unpaired: ReadonlySet<number>;
}) {
  const [open, setOpen] = useState(false);
  const numberOf = (pair: PairingRow) => potNumbers?.get(pair.name) ?? pair.pot_number;
  const selected = pairings.filter(pair => names.has(pair.name));
  const missing = [...names].filter(name => !selected.some(pair => pair.name === name));
  if (!names.size && !unpaired.size) return null;
  return <section className="xb-extra" aria-label="Sensor pairing">
    <button type="button" className="xb-extra-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>Sensors</button>
    {open && <div className="xb-extra-body">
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
