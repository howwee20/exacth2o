import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { checkFleet, compareMachine, main } from "./check-fleet.mjs";

// Fixtures are written here, so the test never depends on what the live machine files say today.
function sampleMachine(overrides = {}) {
  return {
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
    ...overrides,
  };
}

const wiredDifferently = () => sampleMachine({
  label: "Walker Pi",
  projectId: "33333333-3333-4333-8333-333333333331",
  deviceId: "balena:a1c4ace2b367fbee8521f1aff6a6329b",
  install: { method: "docker", directory: "/opt/exacth2o-controller", composeProject: "walker" },
  confirm: ["Relay board addresses and RESET pin"],
  valves: { backend: "gpio_relay", boards: ["0x20"], channels: 4, maxOpenSeconds: 120 },
  probes: { valuesPerReading: 2, adapters: { mappings: [{ boardSerial: "WALK0001", sensorAddresses: ["1"] }], lastAssignedAddress: 4 } },
  health: { publicUrl: "", controllerIpv4: "", potMap: null },
  pairingHistory: { changes: [] },
});

function fleetFolder(machines) {
  const root = mkdtempSync(path.join(tmpdir(), "exacth2o-fleet-test-"));
  mkdirSync(path.join(root, "controller/machines"), { recursive: true });
  for (const [name, machine] of Object.entries(machines)) writeFileSync(path.join(root, "controller/machines", `${name}.json`), JSON.stringify(machine));
  return root;
}

const quiet = () => { const lines = []; return { lines, log: (line) => lines.push(line), error: (line) => lines.push(line) }; };

test("identity, install and wiring may differ", () => {
  assert.deepEqual(compareMachine("walker", wiredDifferently(), sampleMachine()), []);
});

test("every other setting must match, one short line each", () => {
  const drifted = wiredDifferently();
  drifted.probes.extraDelayMs = 5;
  drifted.pulse.maxSeconds = 30;
  drifted.extra = { mode: "fast" };
  assert.deepEqual(compareMachine("walker", drifted, sampleMachine()), [
    'walker: extra.mode is "fast", Rhee has missing',
    "walker: probes.extraDelayMs is 5, Rhee has missing",
    "walker: pulse.maxSeconds is 30, Rhee has 60",
  ]);
  const missing = wiredDifferently();
  delete missing.pulse;
  assert.deepEqual(compareMachine("walker", missing, sampleMachine()), [
    "walker: pulse.maxSeconds is missing, Rhee has 60",
    "walker: pulse.maxValveSeconds is missing, Rhee has 120",
  ]);
});

test("a fleet without the reference machine fails", () => {
  assert.deepEqual(checkFleet({ walker: wiredDifferently() }), ["There is no rhee.json to compare with."]);
});

test("the command passes a matching fleet and fails a drifted one", async () => {
  let root = fleetFolder({ rhee: sampleMachine(), walker: wiredDifferently() });
  try {
    const out = quiet();
    assert.equal(await main(root, out), 0);
    assert.deepEqual(out.lines, ["All 2 machines match Rhee."]);
  } finally { rmSync(root, { recursive: true, force: true }); }

  const drifted = wiredDifferently();
  drifted.pulse.maxValveSeconds = 90;
  root = fleetFolder({ rhee: sampleMachine(), walker: drifted });
  try {
    const out = quiet();
    assert.equal(await main(root, out), 1);
    assert.deepEqual(out.lines, ["walker: pulse.maxValveSeconds is 90, Rhee has 120"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a machine file the shared checks refuse fails the command", async () => {
  const root = fleetFolder({ rhee: sampleMachine(), walker: { ...wiredDifferently(), deviceId: "" } });
  try {
    const out = quiet();
    assert.equal(await main(root, out), 1);
    assert.deepEqual(out.lines, ["walker: deviceId is required"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
