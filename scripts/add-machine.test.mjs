import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { addMachine, parseArgs, toConfirm } from "./add-machine.mjs";
import { main as checkFleet } from "./check-fleet.mjs";
import { checkMachine, loadMachines } from "./controller-machines.mjs";
import { planRelease } from "./release-controller.mjs";

const rhee = {
  label: "Rhee",
  projectId: "22222222-2222-4222-8222-222222222222",
  deviceId: "3100e37ee3205651fe3dd86dafd4dc0c",
  install: { method: "balena", fleet: "basyalbi/matt" },
  confirm: [],
  valves: { backend: "expand13", boards: ["0x20", "0x24"], resetGpios: [16] },
  probes: { valuesPerReading: 3, adapters: { mappings: [{ boardSerial: "RHEE0001", sensorAddresses: ["A", "B"] }], lastAssignedAddress: 0 } },
  pulse: { maxSeconds: 60, maxValveSeconds: 120 },
  health: { publicUrl: "https://rhee.example", controllerIpv4: "10.0.0.1", potMap: [{ pot: 1 }] },
  pairingHistory: { changes: [{ changedAt: "2026-07-26T18:08:26.000Z", mappings: [] }] },
};
const now = new Date("2026-12-05T01:02:03Z");
const balena = ["--name", "north-house", "--label", "North House", "--project", "44444444-4444-4444-8444-444444444441",
  "--device", "balena:0123456789abcdef", "--install", "balena", "--fleet", "exacth2o/north"];

function repo(base = rhee) {
  const root = mkdtempSync(path.join(tmpdir(), "exacth2o-add-machine-test-"));
  mkdirSync(path.join(root, "controller/machines"), { recursive: true });
  mkdirSync(path.join(root, "supabase/migrations"), { recursive: true });
  writeFileSync(path.join(root, "controller/machines/rhee.json"), JSON.stringify(base));
  writeFileSync(path.join(root, "supabase/migrations/20261204020000_fleet_match.sql"), "");
  return root;
}
const within = async (fn, base) => { const root = repo(base); try { await fn(root); } finally { rmSync(root, { recursive: true, force: true }); } };
const quiet = { log() {}, error() {} };

test("a balena machine is Rhee's settings with its own identity and no wiring", () => within(async (root) => {
  const result = await addMachine(parseArgs(balena), { root, now });
  const machine = JSON.parse(readFileSync(result.machineFile, "utf8"));
  assert.equal(result.machineFile, path.join(root, "controller/machines/north-house.json"));
  assert.deepEqual(machine, {
    ...rhee,
    label: "North House", projectId: "44444444-4444-4444-8444-444444444441", deviceId: "balena:0123456789abcdef",
    install: { method: "balena", fleet: "exacth2o/north" },
    confirm: toConfirm,
    valves: { backend: "expand13", boards: [], resetGpios: [] },
    probes: { valuesPerReading: 3, adapters: { mappings: [], lastAssignedAddress: 0 } },
    health: { publicUrl: "https://0123456789abcdef.balena-devices.com", controllerIpv4: "", potMap: [] },
    pairingHistory: { changes: [] },
  });
  assert.deepEqual(toConfirm, ["Relay board addresses and RESET pin", "Which valve waters which pot", "Sensor adapters and their addresses"]);
  // The shared checks accept it, it matches Rhee, and a release holds it until confirmed.
  assert.ok(checkMachine("north-house", machine));
  assert.equal(await checkFleet(root, quiet), 0);
  const machines = await loadMachines(root);
  const builds = Object.fromEntries(Object.keys(machines).map((name) => [name, { release: "v1" }]));
  assert.deepEqual(planRelease(machines, builds, []).find((step) => step.name === "north-house"),
    { name: "north-house", send: false, reason: toConfirm.join("; ") });
  assert.ok(result.next.length <= 4);
}));

test("the migration copies the shared settings from the reference row and adds nothing else", () => within(async (root) => {
  const { migrationFile } = await addMachine(parseArgs(["--label", "O'Brien House", ...balena.filter((_, i) => i > 3 || i < 2)]), { root, now });
  assert.equal(path.basename(migrationFile), "20261205010203_add_machine_north-house.sql");
  const sql = readFileSync(migrationFile, "utf8");
  assert.match(sql, /base\.pulse_seconds, base\.single_pulse_seconds, base\.default_curve\s+from public\.machine_installations base/);
  assert.match(sql, /where base\.reference;/);
  assert.match(sql, /'O''Brien House', false, 'Waiting for valve wiring\.', true,/);
  assert.match(sql, /p\.id = '44444444-4444-4444-8444-444444444441'::uuid/);
  assert.match(sql, /d\.id = 'balena:0123456789abcdef'/);
  assert.equal((sql.match(/insert into/g) ?? []).length, 1);
  assert.doesNotMatch(sql, /manual_valve_routes|update |delete /);
}));

test("a docker machine gets a directory and compose project", () => within(async (root) => {
  const args = ["--name", "bench", "--label", "Bench", "--project", "44444444-4444-4444-8444-444444444442", "--device", "bench-pi-0001",
    "--install", "docker", "--directory", "/opt/exacth2o-controller", "--compose-project", "exacth2o_bench"];
  const { machineFile } = await addMachine(parseArgs(args), { root, now });
  const machine = JSON.parse(readFileSync(machineFile, "utf8"));
  assert.deepEqual(machine.install, { method: "docker", directory: "/opt/exacth2o-controller", composeProject: "exacth2o_bench" });
  assert.equal(await checkFleet(root, quiet), 0);
}));

test("a balena machine gets its balena address", () => within(async (root) => {
  const { machineFile } = await addMachine(parseArgs(balena), { root, now });
  assert.equal(JSON.parse(readFileSync(machineFile, "utf8")).health.publicUrl, "https://0123456789abcdef.balena-devices.com");
  assert.equal(await checkFleet(root, quiet), 0);
}));

test("refuses bad or repeated names and ids, and writes nothing", async () => {
  const change = (flag, value) => { const args = [...balena]; args[args.indexOf(flag) + 1] = value; return parseArgs(args); };
  for (const [options, message] of [
    [change("--name", "North_House"), /--name must be/],
    [change("--name", "rhee"), /already a machine called rhee/],
    [change("--project", "not-a-uuid"), /--project must be/],
    [change("--project", rhee.projectId), /rhee already uses project/],
    [change("--device", rhee.deviceId), /rhee already uses device/],
    [change("--device", "x"), /deviceId is required/],
    [change("--install", "ssh"), /--install must be/],
    [change("--fleet", "no-slash"), /install needs/],
    [change("--label", "Bad $$ label"), /--label is required/],
  ]) {
    await within(async (root) => {
      await assert.rejects(addMachine(options, { root, now }), message);
      assert.deepEqual(readdirSync(path.join(root, "controller/machines")), ["rhee.json"]);
      assert.deepEqual(readdirSync(path.join(root, "supabase/migrations")), ["20261204020000_fleet_match.sql"]);
    });
  }
  await within(async (root) => {
    await addMachine(parseArgs(balena), { root, now });
    await assert.rejects(addMachine(parseArgs(balena), { root, now: new Date("2026-12-06T00:00:00Z") }), /already a machine called north-house/);
  });
  await within(async (root) => {
    await assert.rejects(addMachine(parseArgs(balena), { root, now: new Date("2026-12-01T00:00:00Z") }), /not after the newest migration/);
  });
  assert.throws(() => parseArgs(["--name"]), /Unexpected --name/);
});
