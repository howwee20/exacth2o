// Adds a machine as a copy of Rhee. Only its identity and install target are new; its wiring starts
// empty and is listed under "confirm", so release-controller.mjs holds it until someone fills it in.
//   node scripts/add-machine.mjs --name <slug> --label "<label>" --project <uuid> --device <id> --install balena --fleet <org/fleet>
//   node scripts/add-machine.mjs --name <slug> --label "<label>" --project <uuid> --device <id> --install docker --directory /opt/... --compose-project <name>
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkMachine, loadMachines } from "./controller-machines.mjs";
import { compareMachine, reference } from "./check-fleet.mjs";

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const toConfirm = ["Relay board addresses and RESET pin", "Which valve waters which pot", "Sensor adapters and their addresses"];

export function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!flag.startsWith("--") || index + 1 >= argv.length) throw new Error(`Unexpected ${flag}`);
    options[flag.slice(2).replace(/-(\w)/g, (_, letter) => letter.toUpperCase())] = argv[index += 1];
  }
  return options;
}

/** The new machine's file: Rhee's settings, its own identity and install, no wiring yet. */
export function newMachine(base, { name, label, project, device, install, fleet, directory, composeProject }) {
  if (!/^[a-z0-9-]+$/.test(name ?? "")) throw new Error("--name must be lowercase letters, digits and dashes");
  if (!/^[^\u0000-\u001f$]{1,60}$/.test(label ?? "")) throw new Error("--label is required: one line, at most 60 characters, no $");
  if (!uuid.test(project ?? "")) throw new Error("--project must be a lowercase uuid");
  if (!device) throw new Error("--device is required");
  const machine = structuredClone(base);
  Object.assign(machine, { label, projectId: project, deviceId: device, confirm: [...toConfirm] });
  machine.install = install === "balena" ? { method: "balena", fleet }
    : install === "docker" ? { method: "docker", directory, composeProject }
    : (() => { throw new Error("--install must be balena or docker"); })();
  machine.valves = { backend: base.valves.backend, boards: [], resetGpios: [] };
  // No sensor adapters until it is wired; confirm holds it from release until then.
  machine.probes.adapters = { mappings: [], lastAssignedAddress: 0 };
  // A balena machine has a public address; a docker machine sends its current address with its health.
  machine.health = { ...machine.health, controllerIpv4: "", potMap: [],
    publicUrl: install === "balena" ? `https://${device.replace(/^balena:/, "")}.balena-devices.com` : "" };
  machine.pairingHistory = { changes: [] };
  return checkMachine(name, machine);
}

const quote = (text) => `'${text.replaceAll("'", "''")}'`;

/** Its database record, with every shared setting copied from the reference row so it cannot drift. */
export function machineMigration({ label, projectId, deviceId }) {
  return `-- Adds ${label} as a copy of the reference machine. Written by scripts/add-machine.mjs.
-- Pulse lengths and default curve come from the reference row. Calibration stays off until the
-- valves are wired and confirmed. Its project and device must exist first. Forward-only.
do $add_machine$
declare added integer;
begin
  if not exists (select 1 from public.machine_installations where reference) then
    raise exception 'There is no reference machine to copy';
  end if;
  insert into public.machine_installations
    (project_id, device_id, label, calibration_enabled, disabled_reason, reports_address,
     pulse_seconds, single_pulse_seconds, default_curve)
  select p.id, d.id, ${quote(label)}, false, 'Waiting for valve wiring.', true,
         base.pulse_seconds, base.single_pulse_seconds, base.default_curve
  from public.machine_installations base
  join public.projects p on p.id = ${quote(projectId)}::uuid
  join public.devices d on d.id = ${quote(deviceId)} and d.project_id = p.id
  where base.reference;
  get diagnostics added = row_count;
  if added <> 1 then
    raise exception 'Create project ${projectId} and device ${deviceId} before adding this machine';
  end if;
end $add_machine$;
`;
}

const stamp = (date) => date.toISOString().replace(/\D/g, "").slice(0, 14);

export async function addMachine(options, { root, now = new Date() }) {
  const name = options.name ?? "";
  const machinesDir = path.join(root, "controller/machines");
  const migrationsDir = path.join(root, "supabase/migrations");
  const existing = await loadMachines(root);
  const base = existing[reference];
  if (!base) throw new Error(`There is no ${reference}.json to copy`);
  if (existing[name] || existsSync(path.join(machinesDir, `${name}.json`))) throw new Error(`There is already a machine called ${name}`);
  for (const [other, machine] of Object.entries(existing)) {
    if (machine.projectId === options.project) throw new Error(`${other} already uses project ${options.project}`);
    if (machine.deviceId === options.device) throw new Error(`${other} already uses device ${options.device}`);
  }
  const machine = newMachine(base, options);
  const drift = compareMachine(name, machine, base, base.label);
  if (drift.length) throw new Error(drift.join("\n"));

  const migrations = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort();
  if (migrations.some((file) => file.endsWith(`_add_machine_${name}.sql`))) throw new Error(`A migration already adds ${name}`);
  const version = stamp(now);
  const newest = migrations.at(-1)?.slice(0, 14) ?? "";
  if (version <= newest) throw new Error(`The clock (${version}) is not after the newest migration (${newest})`);

  const machineFile = path.join(machinesDir, `${name}.json`);
  const migrationFile = path.join(migrationsDir, `${version}_add_machine_${name}.sql`);
  await writeFile(machineFile, `${JSON.stringify(machine, null, 2)}\n`, { flag: "wx" });
  await writeFile(migrationFile, machineMigration(machine), { flag: "wx" });
  return {
    machineFile, migrationFile,
    next: [
      `Wrote ${path.relative(root, machineFile)} and ${path.relative(root, migrationFile)}.`,
      "1. Create its project and device in the database, then apply the migration.",
      "2. Fill in relay boards, RESET pin, valve-to-pot list and sensor adapters; then empty \"confirm\".",
      `3. node scripts/check-fleet.mjs, then node scripts/release-controller.mjs --send ${name}`,
    ],
  };
}

async function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const result = await addMachine(parseArgs(process.argv.slice(2)), { root });
  console.log(result.next.join("\n"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
