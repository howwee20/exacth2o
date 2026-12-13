import {useEffect, useMemo, useState, type CSSProperties} from 'react';
import type {PairingRow} from '../types';
import type {PotAvailability} from './selection';
import {physicalPotRows, type FieldMapRow} from './fieldMap';
import {potRangeSummary} from '../aerialLayout';
import './physicalPotMap.css';

type ExperimentMapSelection = {
  selected: ReadonlySet<number>;
  groups?: ReadonlyMap<number, {name:string; color:string}>;
  isAvailable: (pot: number) => boolean;
  occupancy: ReadonlyMap<number, string>;
  onToggle: (pot: number) => void;
};

const noPairings: readonly PairingRow[] = [];
const noAvailability = new Map<string, PotAvailability>();

export type PhysicalPotMapProps = {
  map: readonly FieldMapRow[] | null;
} & ({
  pairings: readonly PairingRow[];
  availability: ReadonlyMap<string, PotAvailability>;
  selected: ReadonlySet<string>;
  onToggle?: (name: string) => void;
  focusName?: string | null;
  states?: ReadonlyMap<string, {status?: string; detail?: string}>;
  experimentPicker?: never;
} | {
  experimentPicker: ExperimentMapSelection;
  pairings?: never;
  availability?: never;
  selected?: never;
  onToggle?: never;
  focusName?: never;
  states?: never;
});

export function PhysicalPotMap({map, pairings = noPairings, availability = noAvailability, selected, onToggle, focusName, states, experimentPicker}: PhysicalPotMapProps) {
  // Nothing is inspected until a pot is chosen; no machine's pot number is assumed.
  const [active, setActive] = useState<number | null>(null);
  const rows = useMemo(() => physicalPotRows(map, pairings, availability), [map, pairings, availability]);
  // This machine's own unconfirmed valves, e.g. "63, 87–90" on Rhee.
  const excluded = potRangeSummary((map ?? []).filter(row => row.status === 'unresolved').map(row => row.pot));
  useEffect(() => {
    if (!focusName) return;
    const row = rows.find(item => item.pairing?.name === focusName);
    if (row) setActive(row.pot);
  }, [focusName, rows]);
  const current = rows.find(row => row.pot === active);
  const route = current?.field?.output != null
    ? `output ${current.field.output} · 0x${current.field.relayAddress!.toString(16)}:${current.field.channel}`
    : current?.valve?.relayAddress != null ? `0x${current.valve.relayAddress.toString(16)}:${current.valve.channel}` : 'route unresolved';
  // A locked pot names the study that holds it, on any machine.
  const heldBy = (row: typeof rows[number]) => experimentPicker ? experimentPicker.occupancy.get(row.pot) ?? null
    : row.owners.map(owner => availability.get(owner.name)?.reason).find(reason => reason?.startsWith('In use by')) ?? null;
  const reasonFor = (row: typeof rows[number]) => row.field?.status === 'unresolved' ? experimentPicker?.occupancy.get(row.pot) ?? 'Route unresolved'
    : row.field?.status === 'protected' ? heldBy(row) ?? 'Locked'
    : experimentPicker ? experimentPicker.occupancy.get(row.pot) ?? experimentPicker.groups?.get(row.pot)?.name ?? 'Available'
    : row.pairing ? availability.get(row.pairing.name)?.reason ?? (row.ready ? 'Ready' : 'Not ready')
    : 'Sensor not linked';
  const detail = current?.pairing && !experimentPicker && current.field?.status !== 'protected'
    ? `Sensor ${current.pairing.sensor_key || 'not linked'}${current.ready ? '' : ` · ${reasonFor(current)}`}`
    : current && reasonFor(current);
  const measured = current?.pairing ? states?.get(current.pairing.name) : null;
  return (
    <section className={`ac-physical-map${experimentPicker ? ' is-experiment-picker' : ''}`} aria-label="Physical pot map">
      <div className="ac-map-detail" aria-live="polite">
        {current ? <>
          <strong>Pot {current.pot}{experimentPicker ? '' : ` → ${route}`}</strong>
          <span>{measured?.detail || detail}</span>
        </> : <span>Choose pots on the map.</span>}
      </div>
      <div className="ac-map-grid" role="group" aria-label={`Physical pots 1–${rows.length}`}>
        {rows.map(row => {
          const unavailable = row.field?.status === 'unresolved';
          // A pot a running study holds is drawn as locked, like a pot the machine protects.
          const held = unavailable ? null : heldBy(row);
          const protectedPot = row.field?.status === 'protected' || held != null;
          const ready = experimentPicker ? experimentPicker.isAvailable(row.pot) : row.ready;
          const included = experimentPicker ? experimentPicker.selected.has(row.pot) : Boolean(row.pairing && selected?.has(row.pairing.name));
          const measuredState = row.pairing ? states?.get(row.pairing.name)?.status : null;
          const reason = unavailable ? 'excluded, route unresolved' : protectedPot ? held ?? 'locked'
            : experimentPicker ? reasonFor(row)
            : row.pairing ? availability.get(row.pairing.name)?.reason ?? 'ready' : 'sensor not linked';
          const output = row.field?.output != null ? `, output ${row.field.output}, 0x${row.field.relayAddress!.toString(16)}:${row.field.channel}` : '';
          const group = included && ready ? experimentPicker?.groups?.get(row.pot) : undefined;
          return <button style={group ? {"--group-color":group.color} as CSSProperties : undefined} data-group={group?.name} key={row.pot} type="button" data-pot={row.pot} className={`ac-map-pot${unavailable ? ' is-excluded' : ''}${protectedPot ? ' is-protected' : ''}${included ? ' is-selected' : ''}${row.pot === active ? ' is-inspected' : ''}${measuredState ? ` result-${measuredState}` : ''}`}
            aria-label={`Pot ${row.pot}${experimentPicker ? '' : output}, ${reason}${included ? ', selected' : ''}`} aria-pressed={included}
            aria-disabled={!ready || undefined}
            tabIndex={experimentPicker && !ready ? -1 : undefined}
            title={experimentPicker ? reasonFor(row) : undefined}
            onClick={() => {
              setActive(row.pot);
              if (!ready) return;
              if (experimentPicker) experimentPicker.onToggle(row.pot);
              else if (row.pairing) onToggle?.(row.pairing.name);
            }}>
            {row.pot}
          </button>;
        })}
      </div>
      <div className="ac-map-legend" aria-label="Map legend">
        <span><i className="is-mapped" />{experimentPicker ? 'Available' : 'Mapped'}</span>
        {map ? <span><i className="is-protected" />Locked</span> : null}
        {map && (experimentPicker || excluded) ? <span><i className="is-excluded" />{experimentPicker ? 'Unavailable' : `${excluded} excluded`}</span> : null}
        {experimentPicker?.groups?.size ? [...new Map([...experimentPicker.groups.values()].map(g => [g.color,g])).values()].map(g =>
          <span key={g.color}><i style={{background:g.color}} />{g.name}</span>) : <span><i className="is-selected" />Selected</span>}
      </div>
    </section>
  );
}
