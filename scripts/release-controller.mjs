// One update for every machine.
//   node scripts/release-controller.mjs                 build all machines and show what would be sent
//   node scripts/release-controller.mjs --send          send that one version to every ready machine
//   node scripts/release-controller.mjs --send rhee     send it to named machines only
// A machine with anything left under "confirm" in its file is built and checked, never sent.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadMachines } from "./controller-machines.mjs";

/** What happens to each machine. Nothing is sent unless every machine was built from the same saved version. */
export function planRelease(machines, builds, chosen, env = {}, sending = true) {
  const versions = new Set(Object.values(builds).map((build) => build.release));
  if (versions.size !== 1) throw new Error("The machines were not built from one version.");
  if (sending && Object.values(builds).some((build) => build.sourceDirty)) throw new Error("Save (commit) the controller changes first, so every machine gets a version that can be found again.");
  for (const name of chosen) if (!machines[name]) throw new Error(`There is no machine called ${name}.`);
  return Object.entries(machines).map(([name, machine]) => {
    if (chosen.length && !chosen.includes(name)) return { name, send: false, reason: "not chosen" };
    if (machine.confirm.length) return { name, send: false, reason: machine.confirm.join("; ") };
    if (machine.install.method === "docker" && !env[`EXACTH2O_${name.toUpperCase()}_SSH`]) return { name, send: false, reason: `EXACTH2O_${name.toUpperCase()}_SSH is not set` };
    return { name, send: true };
  });
}

export function sendCommands(name, machine, folder, env = {}) {
  if (machine.install.method === "balena") return [["balena", ["push", machine.install.fleet, "--source", folder, "--multi-dockerignore"]]];
  const host = env[`EXACTH2O_${name.toUpperCase()}_SSH`];
  const { directory } = machine.install;
  return [
    // The Pi keeps its own secrets file; everything else matches the version exactly.
    ["rsync", ["-a", "--delete", "--exclude", ".env", `${folder}/`, `${host}:${directory}/`]],
    ["ssh", [host, `cd ${directory} && test -s .env && docker compose build && docker compose up -d --remove-orphans`]],
  ];
}

async function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const send = process.argv.includes("--send");
  const chosen = process.argv.slice(2).filter((word) => !word.startsWith("--"));
  const machines = await loadMachines(root);
  const work = await mkdtemp(path.join(tmpdir(), "exacth2o-release-"));
  const builds = {};
  for (const name of Object.keys(machines)) {
    const folder = path.join(work, name);
    execFileSync(process.execPath, [path.join(root, "scripts/build-controller-release.mjs"), `machine-${name}`, folder], { stdio: "pipe" });
    builds[name] = { folder, ...JSON.parse(await readFile(path.join(folder, "source-manifest.json"), "utf8")) };
  }
  const plan = planRelease(machines, builds, chosen, process.env, send);
  console.log(`Version ${builds[Object.keys(builds)[0]].release}`);
  for (const step of plan) console.log(`${step.send ? "send" : "hold"}  ${machines[step.name].label}${step.reason ? `: ${step.reason}` : ""}`);
  if (!send) return;
  const failed = [];
  for (const { name } of plan.filter((step) => step.send)) {
    try {
      for (const [command, args] of sendCommands(name, machines[name], builds[name].folder, process.env)) execFileSync(command, args, { stdio: "inherit" });
    } catch { failed.push(machines[name].label); }
  }
  if (failed.length) throw new Error(`Not updated: ${failed.join(", ")}. The other machines have the new version.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
