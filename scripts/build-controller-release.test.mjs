import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkMachine, loadMachines, renderCompose } from "./controller-machines.mjs";
import { planRelease, sendCommands } from "./release-controller.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = path.join(root, "scripts/build-controller-release.mjs");

test("machine and executor packages use the maintained source and exclude build output", () => {
  const temporary = mkdtempSync(path.join(tmpdir(), "exacth2o-release-test-"));
  try {
    for (const recipe of ["machine-rhee", "control-executor"]) {
      const output = path.join(temporary, recipe);
      execFileSync(process.execPath, [script, recipe, output]);
      const manifest = JSON.parse(readFileSync(path.join(output, "source-manifest.json"), "utf8"));
      const relative = recipe === "machine-rhee" ? "control-executor/src/control-executor.mjs" : "src/control-executor.mjs";
      assert.deepEqual(readFileSync(path.join(output, relative)), readFileSync(path.join(root, "controller/control-executor/src/control-executor.mjs")));
      assert.ok(manifest.files[relative]);
      assert.ok(!Object.keys(manifest.files).some((name) => /(^|\/)(node_modules|dist|__pycache__)(\/|$)/.test(name)));
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("release generation refuses a nonempty destination without changing it", () => {
  const output = mkdtempSync(path.join(tmpdir(), "exacth2o-release-existing-"));
  try {
    writeFileSync(path.join(output, "keep.txt"), "keep");
    assert.throws(() => execFileSync(process.execPath, [script, "machine-rhee", output], { stdio: "pipe" }), /empty/);
    assert.equal(readFileSync(path.join(output, "keep.txt"), "utf8"), "keep");
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

const template = readFileSync(path.join(root, "controller/docker-compose.yml"), "utf8");
const serviceNames = (text) => [...text.slice(text.indexOf("\nservices:")).matchAll(/^ {2}(\w+):$/gm)].map((match) => match[1]);

test("every machine gets the same program and only its own identity", async () => {
  const machines = await loadMachines(root);
  assert.deepEqual(Object.keys(machines), ["rhee", "testbed", "walker"]);
  const rendered = Object.fromEntries(Object.entries(machines).map(([name, machine]) => [name, renderCompose(template, machine, "r1")]));
  for (const [name, text] of Object.entries(rendered)) {
    assert.ok(!/^[^#]*\$\{/m.test(text), `${name} has an unfilled value`);
    assert.ok(!text.includes("@only") && !text.includes("@end"));
    assert.ok(text.includes(`EXACTH2O_DEVICE_ID: "${machines[name].deviceId}"`));
    for (const [other, machine] of Object.entries(machines)) if (other !== name) {
      assert.ok(!text.includes(machine.deviceId.replace(/^balena:/, "")) && !text.includes(machine.projectId), `${name} carries ${other}'s identity`);
    }
    for (const service of serviceNames(rendered.rhee)) assert.ok(serviceNames(text).includes(service), `${name} is missing ${service}`);
  }
  assert.deepEqual(serviceNames(rendered.walker), serviceNames(rendered.rhee));
});

test("machine differences land where the programs read them", async () => {
  const { rhee, testbed, walker } = await loadMachines(root);
  const [a, b, c] = [rhee, testbed, walker].map((machine) => renderCompose(template, machine, "r1"));
  assert.match(a, /VALVE_WATCHDOG_RESET_GPIOS: "16"/);
  assert.match(a, /PI_EXPECTED_BOARDS: "0x20,0x24,0x26"/);
  assert.match(a, /"\/dev\/i2c-1:\/dev\/i2c-1"/);
  assert.ok(!a.includes("relay_guard") && !a.includes("env_file") && !a.includes("remote_access"));
  assert.match(b, /EXACTH2O_GPIO_RELAY_BOARD: "32"/);
  assert.match(b, /SDI12_VALUES_PER_READING: "2"/);
  assert.match(a, /io\.balena\.features\.procfs/);
  assert.doesNotMatch(a, /:\/host\/(sys|proc):ro/);
  assert.match(b, /\/proc:\/host\/proc:ro/);
  assert.match(b, /^name: exacth2o_testbed$/m);
  assert.ok(!b.includes("/dev/i2c-1") && b.includes("relay_guard:\n    env_file: [.env]"));
  // Walker's RESET pin is not known yet: no pin may be driven.
  assert.match(c, /VALVE_WATCHDOG_RESET_GPIOS: "none"/);
  for (const text of [a, b, c]) assert.ok(!text.includes("DRY_RUN:") && !text.includes("MANUAL_WATER_ENABLED:"));
});

test("bad or clashing machine files are refused", async () => {
  const { testbed, walker } = await loadMachines(root);
  assert.throws(() => checkMachine("x1", { ...testbed, valves: { ...testbed.valves, channels: 5 } }), /1-4 channels/);
  assert.throws(() => checkMachine("x1", { ...testbed, pulse: { maxSeconds: 60, maxValveSeconds: 120 }, valves: { ...testbed.valves, maxOpenSeconds: 10 } }), /relay timer/);
  assert.throws(() => checkMachine("x1", { ...walker, confirm: [] }), /cannot be ready/);
  assert.throws(() => checkMachine("x1", { ...testbed, deviceId: "" }), /deviceId/);
});

test("one release sends one version, and holds a machine that is not ready", async () => {
  const machines = await loadMachines(root);
  const builds = Object.fromEntries(Object.keys(machines).map((name) => [name, { release: "r1", sourceDirty: false }]));
  assert.deepEqual(planRelease(machines, builds, []).map(({ name, send }) => [name, send]), [["rhee", true], ["testbed", false], ["walker", false]]);
  const ready = Object.fromEntries(Object.entries(machines).map(([name, machine]) => [name, { ...machine, confirm: [] }]));
  assert.deepEqual(planRelease(ready, builds, [], { EXACTH2O_TESTBED_SSH: "pi" }).map(({ send }) => send), [true, true, true]);
  assert.equal(planRelease(ready, builds, [])[1].send, false);
  assert.throws(() => planRelease(machines, { ...builds, walker: { release: "r2" } }, []), /one version/);
  assert.throws(() => planRelease(machines, { ...builds, rhee: { release: "r1", sourceDirty: true } }, []), /commit/);
  assert.throws(() => planRelease(machines, builds, ["moon"]), /no machine/);
  const [copy, start] = sendCommands("testbed", machines.testbed, "/b", { EXACTH2O_TESTBED_SSH: "pi" });
  assert.ok(copy[1].join(" ").includes("--exclude .env") && start[1][1].includes("test -s .env"));
});
