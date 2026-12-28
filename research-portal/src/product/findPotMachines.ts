import { experimentIsCompleted, orderHomeExperiments } from "../experimentMeasurement";
import type { PortalExperiment } from "../experimentRegistry";
import { experimentsForPot } from "../potIdentity";
import type { PairingRow, SensorReading } from "../types";

/** One system in Find a pot. The first is the one on screen; only that one ever has a valve control. */
export type PotMachine = {
  id: string;
  name: string;
  /** The colour chosen for it on Home, if any. */
  color: string | null;
  pairings: readonly PairingRow[];
  experiments: readonly PortalExperiment[];
  /** The sensor label the system shows for each pairing ("96-d"). */
  labels?: ReadonlyMap<string, string>;
  readings?: readonly SensorReading[];
  state?: "loading" | "failed";
  /** Set when its pots belong to another project: opening one loads that project's page. */
  project?: string;
  /** A system without pot pages: its pots open inside the search. */
  inspect?: boolean;
};

export type PotGroup = { key: string; name: string; color: string; pairings: PairingRow[] };

type Hsl = [number, number, number];
const quiet = "#a1a1a6";

function hsl(hex: string): Hsl | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) return null;
  const [r, g, b] = match.slice(1).map((part) => parseInt(part, 16) / 255);
  const high = Math.max(r, g, b), low = Math.min(r, g, b), span = high - low, light = (high + low) / 2;
  if (!span) return [0, 0, light * 100];
  const hue = high === r ? ((g - b) / span) % 6 : high === g ? (b - r) / span + 2 : (r - g) / span + 4;
  return [(hue * 60 + 360) % 360, (span / (1 - Math.abs(2 * light - 1))) * 100, light * 100];
}
const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** Every system's colour: the one chosen on Home, or a stand-in unlike the others where none has been chosen. */
export function machineColors(machines: readonly Pick<PotMachine, "id" | "color">[]) {
  const taken = machines.flatMap((machine) => { const color = machine.color ? hsl(machine.color) : null; return color ? [color[0]] : []; });
  const spare = ["#3f9684", "#c27c33", "#5478c0", "#a5608f", "#7b8c3a", "#b55a4c"];
  return new Map(machines.map((machine) => {
    if (machine.color) return [machine.id, machine.color];
    const at = Math.max(0, spare.findIndex((color) => taken.every((hue) => apart(hue, hsl(color)![0]) > 25)));
    const [color] = spare.splice(at, 1);
    if (color) taken.push(hsl(color)![0]);
    return [machine.id, color ?? quiet];
  }));
}

// Small steps to either side of the system's own colour, so its experiments differ yet still read as that system.
const steps = [[0, 0], [26, -9], [-26, 9], [48, 5], [-48, -7], [12, 16]] as const;

/** The colour of a system's nth experiment. */
export function experimentColor(machineColor: string, index: number) {
  const base = hsl(machineColor);
  if (!base) return machineColor;
  const [turn, lift] = steps[index % steps.length];
  const light = Math.min(56, Math.max(36, base[2]));
  return `hsl(${Math.round((base[0] + turn + 360) % 360)} ${Math.round(base[1])}% ${Math.round(light + lift)}%)`;
}

const running = (experiment: PortalExperiment, nowMs: number) => experiment.status !== "archived" && !experimentIsCompleted(experiment, nowMs);

/** A system's pots by the experiment that is using them now, in Home's order, then the pots in none. */
export function potGroups(machine: Pick<PotMachine, "pairings" | "experiments">, color: string, nowMs = Date.now()): PotGroup[] {
  const groups = new Map<string, PotGroup>(orderHomeExperiments(machine.experiments.filter((experiment) => running(experiment, nowMs)), nowMs)
    .map((experiment, index) => [experiment.id, { key: experiment.id, name: experiment.name, color: experimentColor(color, index), pairings: [] }]));
  const free: PotGroup = { key: "", name: "Not in an experiment", color: quiet, pairings: [] };
  for (const pairing of machine.pairings) {
    const current = experimentsForPot(pairing.name, machine.experiments, nowMs, pairing.sensor_key).find((experiment) => groups.has(experiment.id));
    (current ? groups.get(current.id)! : free).pairings.push(pairing);
  }
  return [...groups.values(), free].filter((group) => group.pairings.length)
    .map((group) => ({ ...group, pairings: group.pairings.sort((a, b) => a.pot_number - b.pot_number || a.name.localeCompare(b.name, "en", { numeric: true })) }));
}
