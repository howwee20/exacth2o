// Every machine must match Rhee. Only its identity and physical wiring may differ.
//   node scripts/check-fleet.mjs        one line per difference, exit 1 if there is any
import { fileURLToPath } from "node:url";
import { loadMachines } from "./controller-machines.mjs";

export const reference = "rhee";

/** Keys that may differ: identity, install target and what is physically wired to this machine. */
export const wiring = [
  "label", "projectId", "deviceId",
  "install",
  "confirm",
  "valves",
  "probes.adapters",
  // The probe model plugged in decides how many values it sends (soilData.ts rejects any other count).
  "probes.valuesPerReading",
  "health.publicUrl", "health.controllerIpv4", "health.potMap",
  "pairingHistory",
];

const allowed = (key) => wiring.some((prefix) => key === prefix || key.startsWith(`${prefix}.`));

function leaves(value, prefix, out) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) leaves(child, prefix ? `${prefix}.${key}` : key, out);
  } else out.set(prefix, value);
  return out;
}

const show = (value) => {
  const text = value === undefined ? "missing" : JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
};

/** One line for each setting where `machine` differs from the reference machine. */
export function compareMachine(name, machine, base, baseLabel = "Rhee") {
  const ours = leaves(machine, "", new Map());
  const theirs = leaves(base, "", new Map());
  const keys = [...new Set([...theirs.keys(), ...ours.keys()])].filter((key) => !allowed(key)).sort();
  return keys
    .filter((key) => JSON.stringify(ours.get(key)) !== JSON.stringify(theirs.get(key)))
    .map((key) => `${name}: ${key} is ${show(ours.get(key))}, ${baseLabel} has ${show(theirs.get(key))}`);
}

export function checkFleet(machines, referenceName = reference) {
  const base = machines[referenceName];
  if (!base) return [`There is no ${referenceName}.json to compare with.`];
  return Object.entries(machines)
    .filter(([name]) => name !== referenceName)
    .flatMap(([name, machine]) => compareMachine(name, machine, base, base.label));
}

export async function main(root = fileURLToPath(new URL("..", import.meta.url)), log = console) {
  let machines;
  try { machines = await loadMachines(root); } catch (error) { log.error(error.message); return 1; }
  const differences = checkFleet(machines);
  for (const line of differences) log.error(line);
  if (differences.length) return 1;
  log.log(`All ${Object.keys(machines).length} machines match ${machines[reference].label}.`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
