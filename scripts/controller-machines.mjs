// Every machine runs the same controller program. The only difference is its file in
// controller/machines, checked here and written into that machine's copy at build time.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const services = ["api_svc", "ui_svc", "cron_svc", "database_svc", "redis_svc", "health_svc", "control_executor", "supabase_publisher", "valve_watchdog"];
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function checkMachine(name, machine) {
  const wrong = (message) => { throw new Error(`${name}: ${message}`); };
  const whole = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) wrong("bad file name");
  if (!machine.label || !uuid.test(machine.projectId ?? "")) wrong("label and projectId are required");
  if (!/^[A-Za-z0-9:_-]{8,120}$/.test(machine.deviceId ?? "")) wrong("deviceId is required");
  const { install = {}, valves = {}, probes = {}, pulse = {}, health = {} } = machine;
  if (install.method === "balena" ? !/^[\w-]+\/[\w-]+$/.test(install.fleet ?? "")
    : install.method === "docker" ? !install.directory?.startsWith("/") || !/^[a-z0-9_-]+$/.test(install.composeProject ?? "")
    : true) wrong("install needs a balena fleet or a docker directory and project");
  if (!Array.isArray(machine.confirm) || machine.confirm.some((item) => typeof item !== "string" || !item)) wrong("confirm must list what is still unchecked");
  if (!Array.isArray(valves.boards) || valves.boards.some((board) => !/^0x[0-9a-f]{2}$/.test(board))) wrong("valves.boards must be hex addresses");
  if (valves.backend === "expand13") {
    if (!Array.isArray(valves.resetGpios) || valves.resetGpios.some((pin) => !whole(pin, 0, 27))) wrong("valves.resetGpios must be GPIO numbers");
    // No board or no RESET pin means the safety watchdog cannot act, so it must be listed as unchecked.
    if ((!valves.boards.length || !valves.resetGpios.length) && !machine.confirm.length) wrong("valves without boards or a RESET pin cannot be ready");
  } else if (valves.backend === "gpio_relay") {
    if (valves.boards.length !== 1 || !whole(valves.channels, 1, 4) || !whole(valves.maxOpenSeconds, 1, 180)) wrong("gpio_relay needs one board, 1-4 channels and a longest opening of 1-180 seconds");
    if (pulse.maxSeconds > valves.maxOpenSeconds) wrong("a pulse cannot be longer than the relay timer");
  } else wrong("unknown valve backend");
  if (![2, 3].includes(probes.valuesPerReading)) wrong("probes.valuesPerReading must be 2 or 3");
  const mappings = probes.adapters?.mappings;
  // A machine still waiting for its wiring (see confirm) may have no sensor adapters yet.
  if (!Array.isArray(mappings) || (!mappings.length && !machine.confirm?.length) || !Number.isInteger(probes.adapters.lastAssignedAddress)) wrong("probes.adapters is required");
  for (const { boardSerial, sensorAddresses } of mappings) {
    if (!boardSerial || !sensorAddresses?.length || sensorAddresses.some((address) => !/^[0-9A-Za-z]$/.test(address)) || new Set(sensorAddresses).size !== sensorAddresses.length) wrong(`adapter ${boardSerial} has a bad address list`);
  }
  if (!whole(pulse.maxSeconds, 1, 60) || !whole(pulse.maxValveSeconds, pulse.maxSeconds, 120)) wrong("pulse limits are out of range");
  // Every machine reports its health the same way; there is no per-machine choice.
  if ("report" in health) wrong("health.report no longer exists: every machine reports the same way");
  if (health.publicUrl && !/^https:\/\//.test(health.publicUrl)) wrong("health.publicUrl must be https");
  if (health.potMap !== null && !Array.isArray(health.potMap)) wrong("health.potMap must be a list or null");
  if (!Array.isArray(machine.pairingHistory?.changes)) wrong("pairingHistory.changes is required");
  return machine;
}

export async function loadMachines(root) {
  const directory = path.join(root, "controller/machines");
  const machines = {};
  for (const file of (await readdir(directory)).filter((entry) => entry.endsWith(".json")).sort()) {
    const name = file.slice(0, -5);
    machines[name] = checkMachine(name, JSON.parse(await readFile(path.join(directory, file), "utf8")));
  }
  // Two machines sharing an id or a sensor adapter would send one machine's data as the other's.
  for (const [what, read] of [
    ["deviceId", (machine) => [machine.deviceId]],
    ["projectId", (machine) => [machine.projectId]],
    ["sensor adapter", (machine) => machine.probes.adapters.mappings.map((mapping) => mapping.boardSerial)],
  ]) {
    const all = Object.values(machines).flatMap(read);
    if (new Set(all).size !== all.length) throw new Error(`Two machines share a ${what}`);
  }
  return machines;
}

export function renderCompose(template, machine, release) {
  const { valves, probes, pulse, health, install } = machine;
  const gpio = valves.backend === "gpio_relay";
  const tags = new Set([valves.backend, install.method]);
  const values = {
    PROJECT_ID: machine.projectId, DEVICE_ID: machine.deviceId, RELEASE: release,
    PUBLIC_URL: health.publicUrl, CONTROLLER_IPV4: health.controllerIpv4,
    VALVE_BACKEND: valves.backend, VALVE_BOARDS: valves.boards.join(","),
    RESET_GPIOS: gpio || !valves.resetGpios.length ? "none" : valves.resetGpios.join(","),
    GPIO_BOARD: gpio ? Number(valves.boards[0]) : "", GPIO_CHANNELS: valves.channels ?? "", GPIO_MAX_OPEN_MS: gpio ? valves.maxOpenSeconds * 1000 : "",
    PROBE_VALUES: probes.valuesPerReading, PULSE_MAX_SECONDS: pulse.maxSeconds, PULSE_MAX_VALVE_SECONDS: pulse.maxValveSeconds,
    EXPECTED_SERVICES: [...services, ...(gpio ? ["relay_guard"] : []), ...(install.method === "docker" ? ["remote_access"] : [])].join(","),
  };
  const lines = [];
  let keep = true;
  for (const line of template.split("\n")) {
    const only = line.match(/^\s*# @only (\w+)\s*$/);
    if (only) { if (!keep) throw new Error("@only blocks cannot be nested"); keep = tags.has(only[1]); continue; }
    if (/^\s*# @end\s*$/.test(line)) { keep = true; continue; }
    if (keep) lines.push(line);
  }
  if (!keep) throw new Error("an @only block has no @end");
  let text = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  text = text.split("\n").map((line) => /^\s*#/.test(line) ? line : line.replace(/\$\{([A-Z0-9_]+)\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`docker-compose.yml asks for unknown value ${key}`);
    return String(values[key]);
  })).join("\n");
  if (install.method === "docker") {
    // balena hands secrets to every service by itself; plain docker reads them from this file.
    text = text.replace(/^ {2}(\w+):\n(?= {4}(?:build|image):)/gm, (whole) => `${whole}    env_file: [.env]\n`);
    text = `name: ${install.composeProject}\n${text}`;
  }
  return text;
}
