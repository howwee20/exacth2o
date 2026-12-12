// Watering changes for one experiment: Start and Stop automatic watering, and the watering half of
// Pause, Resume and Stop. Each one is the experiment's own plan with only its watering changed, compiled
// into the same reviewed controller plan an experiment edit uses. Pure: nothing here reads or writes.

import { DEFAULT_VWC_WATERING_PULSE_SECONDS, WATERING_LIMITS, wateringOn } from "../_shared/watering-rule.mjs";

export const WATERING_ACTIONS = Object.freeze(["start_watering", "stop_watering", "pause", "resume", "stop"]);

export function wateringAction(value) {
  return WATERING_ACTIONS.includes(value) ? value : null;
}

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function finite(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * The experiment as a draft the plan compiler reads: its saved plan where it has one, and the controller's own
 * settings for pots the plan says nothing about. Cadence always comes from the controller, so a watering
 * plan never changes how often a pot is measured.
 */
export function studyDraft(experiment, spec, assignments, inventory) {
  const study = record(experiment);
  const saved = record(spec);
  const savedByName = new Map(
    (Array.isArray(saved.assignments) ? saved.assignments : []).map((item) => [record(item).pairing_name, record(item)]),
  );
  const inventoryByName = new Map((Array.isArray(inventory) ? inventory : []).map((item) => [item.name, item]));
  const start = typeof saved.start_date === "string" && Date.parse(saved.start_date) <= Date.now() ? saved.start_date : null;
  const rows = (Array.isArray(assignments) ? assignments : []).map(record)
    .sort((a, b) => (Number(a.zone) - Number(b.zone)) || (Number(a.pot_number) - Number(b.pot_number)) ||
      String(a.pairing_name).localeCompare(String(b.pairing_name)));
  return {
    name: String(study.name ?? ""),
    description: String(study.description ?? ""),
    mode: study.mode === "controlled" ? "controlled" : study.mode === "calibration" ? "calibration" : "observation",
    start_date: start,
    assignments: rows.map((row) => {
      const name = String(row.pairing_name ?? "");
      const plan = savedByName.get(name);
      const current = inventoryByName.get(name);
      const controllerOn = wateringOn(current);
      const text = (key) => (typeof plan?.[key] === "string" ? plan[key] : typeof row[key] === "string" ? row[key] : null);
      return {
        pairing_name: name,
        crop: text("crop"),
        treatment: text("treatment"),
        block: text("block"),
        substrate: text("substrate"),
        watering_enabled: plan ? plan.watering_enabled === true : controllerOn,
        target_vwc_percent: finite(plan?.target_vwc_percent) ?? finite(row.target_vwc_percent) ??
          (controllerOn ? current.wtc_percent_limit : null),
        // The controller's opening only when it is longer than 0; a 0 s opening is never raised to 1 s.
        valve_open_seconds: finite(plan?.valve_open_seconds) ??
          (finite(current?.valve_open_time_ms) > 0 ? Math.min(120, round(current.valve_open_time_ms / 1_000)) : null),
        measurement_interval_minutes: current
          ? round(current.measurement_interval_ms / 60_000)
          : finite(plan?.measurement_interval_minutes) ?? finite(row.measurement_interval_minutes),
        notes: text("notes"),
      };
    }),
    visibility_roles: ["admin", "researcher"],
    ...(study.mode === "calibration" && typeof saved.bench_calibration_name === "string" && saved.bench_calibration_name
      ? { bench_calibration_name: saved.bench_calibration_name } : {}),
    controller_changes_requested: false,
    questions: [],
  };
}

/** A pulse length the editors accept: 1 to 120 seconds in half-second steps. Anything else is no pulse. */
export function pulseSecondsOrNull(value) {
  const seconds = finite(value);
  return seconds !== null && seconds >= 1 && seconds <= WATERING_LIMITS.openSeconds.max && Number.isInteger(seconds * 2) ? seconds : null;
}

/** The pots a plan waters, with their targets. The same shape the database keeps while watering is paused. */
export function wateringPolicy(draft) {
  return (Array.isArray(record(draft).assignments) ? draft.assignments : [])
    .filter((item) => item.watering_enabled === true)
    .map((item) => ({
      pairing_name: item.pairing_name,
      target_vwc_percent: item.target_vwc_percent,
      valve_open_seconds: item.valve_open_seconds,
    }))
    .sort((a, b) => a.pairing_name.localeCompare(b.pairing_name));
}

/**
 * The same experiment with one watering change applied.
 * `targets` (Start only) maps a pot to its target, or to null to leave that pot off.
 * `pulseSeconds` (Start only) is how long each watering opens the valve, for every pot that waters.
 * `pausedPolicy` (Resume only) is what Pause kept.
 * @param {any} base
 * @param {string} action
 * @param {{targets?: Record<string, unknown> | null, pulseSeconds?: number | null, pausedPolicy?: unknown}} [options]
 */
export function wateringDraft(base, action, { targets = null, pulseSeconds = null, pausedPolicy = null } = {}) {
  const chosen = record(targets);
  const pulse = pulseSecondsOrNull(pulseSeconds);
  const kept = new Map((Array.isArray(pausedPolicy) ? pausedPolicy : []).map((item) => [record(item).pairing_name, record(item)]));
  return {
    ...base,
    assignments: base.assignments.map((assignment) => {
      if (action === "start_watering") {
        const target = Object.hasOwn(chosen, assignment.pairing_name)
          ? finite(chosen[assignment.pairing_name])
          : assignment.target_vwc_percent;
        return {
          ...assignment,
          watering_enabled: target !== null,
          target_vwc_percent: target ?? assignment.target_vwc_percent,
          valve_open_seconds: target === null
            ? assignment.valve_open_seconds
            : pulse ?? assignment.valve_open_seconds ?? DEFAULT_VWC_WATERING_PULSE_SECONDS,
        };
      }
      if (action === "resume") {
        const policy = kept.get(assignment.pairing_name);
        return policy
          ? {
            ...assignment,
            watering_enabled: true,
            target_vwc_percent: finite(policy.target_vwc_percent),
            valve_open_seconds: finite(policy.valve_open_seconds) ?? assignment.valve_open_seconds,
          }
          : { ...assignment, watering_enabled: false };
      }
      return { ...assignment, watering_enabled: false };
    }),
  };
}

/**
 * How each pot's sensor came to be on that pot, read from the system's saved AutoPair runs.
 *   matched       a saved run measured this sensor responding to this pot's valve
 *   by_order      a saved run covered this pot and recorded no measured match for it
 *   not_recorded  no saved run says anything about this pot and sensor
 */
export function sensorProvenance(pots, runs) {
  const result = new Map();
  const saved = (Array.isArray(runs) ? runs : []).map(record);
  for (const pot of Array.isArray(pots) ? pots : []) {
    const number = Number(pot.pot_number);
    const key = String(pot.sensor_key ?? "");
    let matched = false;
    let matchedOther = false;
    let covered = false;
    for (const run of saved) {
      const progress = record(run.progress);
      const continuation = record(run.field_continuation);
      const setup = record(run.setup);
      for (const match of Array.isArray(progress.matches) ? progress.matches : []) {
        if (Number(record(match).pot) !== number && record(match).name !== pot.pairing_name) continue;
        if (key && record(match).sensorKey === key) matched = true;
        else matchedOther = true;
      }
      for (const field of Array.isArray(continuation.field) ? continuation.field : []) {
        if (Number(record(field).pot) !== number) continue;
        if (key && record(field).key === key) matched = true;
        else matchedOther = true;
      }
      if ((Array.isArray(continuation.pots) ? continuation.pots : []).some((value) => Number(value) === number) ||
        (Array.isArray(setup.pots) ? setup.pots : []).some((value) => Number(record(value).pot) === number)) covered = true;
    }
    result.set(pot.pairing_name, matched ? "matched" : covered && !matchedOther ? "by_order" : "not_recorded");
  }
  return result;
}

const channelLabels = {
  CONTROLLER_COMMAND_CHANNEL_QUARANTINED: "Controller commands on hold",
  CONTROLLER_COMMAND_CHANNEL_UNAVAILABLE: "Controller not authorized",
  CONTROLLER_EXECUTOR_OFFLINE: "Controller offline",
  CONTROLLER_EXECUTOR_DRY_RUN: "Controller in check-only mode",
  CONTROLLER_EXECUTOR_NOT_READY: "Controller readback not set up",
  CONTROLLER_API_UNREACHABLE: "Controller unreachable",
  CONTROLLER_COMMAND_CHANNEL_UNKNOWN: "Controller status unknown",
};
export function channelLabel(code) {
  return channelLabels[code] ?? "Controller unavailable";
}

function samePolicy(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * What the person reviews before a watering change: every pot, what changes, and whether it can be applied.
 * `reason` is a short label, never a sentence.
 * @param {{action: string, experiment: unknown, base: any, next: any, plan: any, inventory: any[], provenance?: Map<string, string> | null, channelCode?: string | null, messages?: string[]}} input
 */
export function wateringReview({ action, experiment, base, next, plan, inventory, provenance, channelCode = null, messages = [] }) {
  const study = record(experiment);
  const inventoryByName = new Map((Array.isArray(inventory) ? inventory : []).map((item) => [item.name, item]));
  const changing = new Set((plan?.changes ?? []).flatMap((change) => change.pairing_names));
  const before = wateringPolicy(base);
  const after = wateringPolicy(next);
  const commandCount = plan?.commands?.length ?? 0;
  const controllerOn = [...inventoryByName.values()].some((item) =>
    next.assignments.some((assignment) => assignment.pairing_name === item.name) && wateringOn(item));
  const wateringChanges = commandCount > 0 || !samePolicy(before, after);
  const recordingStops = action === "stop" && study.recording_state !== "stopped";

  let reason = "";
  if (study.status === "completed" || study.status === "archived") reason = "Completed · read only";
  else if (study.status === "activating") reason = "Settings applying";
  else if (!["published_sensing", "active", "activation_failed"].includes(study.status)) reason = "Unavailable";
  else if (next.assignments.some((assignment) => !inventoryByName.has(assignment.pairing_name))) reason = "Pot missing on controller";
  else if (action === "start_watering" && study.mode === "observation") reason = "Sensing-only study";
  else if (action === "start_watering" && !after.length) reason = "Set a target";
  else if (action === "resume" && !study.watering_paused_at) reason = "Not paused";
  else if (action === "resume" && !after.length) reason = "Nothing to resume";
  else if (messages.length) reason = String(messages[0]);
  else if (action === "start_watering" && !wateringChanges) reason = "Watering already on";
  else if (action === "stop_watering" && !wateringChanges) reason = "Watering already off";
  else if (action === "pause" && !before.length && !controllerOn) reason = "Watering off";
  else if (action === "stop" && !wateringChanges && !recordingStops) reason = "Already stopped";
  else if (commandCount > 0 && channelCode) reason = channelLabel(channelCode);

  return {
    can_apply: !reason,
    reason,
    command_count: commandCount,
    // The controller is shared by every experiment on the system. It stops while settings are written.
    controller_pauses: commandCount > 0 && plan?.requires_controller_stop === true,
    watering_changes: wateringChanges,
    recording_stops: recordingStops,
    watering_after: after.length ? "on" : "off",
    pots: next.assignments.map((assignment, index) => {
      const current = inventoryByName.get(assignment.pairing_name);
      const on = wateringOn(current);
      return {
        pairing_name: assignment.pairing_name,
        pot_number: current?.pot_number ?? index + 1,
        watering_before: on,
        target_before: on ? current.wtc_percent_limit : null,
        watering_after: assignment.watering_enabled === true,
        target_after: assignment.watering_enabled === true ? assignment.target_vwc_percent : null,
        planned_target: assignment.target_vwc_percent,
        valve_open_seconds: assignment.valve_open_seconds,
        changes: changing.has(assignment.pairing_name),
        sensor: provenance?.get(assignment.pairing_name) ?? "not_recorded",
      };
    }),
  };
}

/**
 * Everything the review showed, as one string. The approval token is its hash, so a changed plan needs a new review.
 * @param {{action: string, experiment: unknown, configHash: string, next: any, plan: any, actorId: string}} input
 */
export function reviewedState({ action, experiment, configHash, next, plan, actorId }) {
  const study = record(experiment);
  return JSON.stringify({
    action,
    experiment_id: study.id,
    revision_id: study.current_revision_id,
    updated_at: study.updated_at,
    status: study.status,
    watering_state: study.watering_state,
    recording_state: study.recording_state,
    watering_paused_at: study.watering_paused_at ?? null,
    config_hash: configHash,
    policy: wateringPolicy(next),
    commands: (plan?.commands ?? []).map((command) => [command.command_type, command.payload]),
    actor_id: actorId,
  });
}

/**
 * A practice request is one the researcher describes as fake, practice, demo or test. The experiment's own
 * name never makes it one: "Calibration Test" is a real experiment.
 */
export function practiceContext(prompt, names = []) {
  let text = String(prompt ?? "");
  for (const name of names) {
    const value = typeof name === "string" ? name.trim() : "";
    if (value) text = text.replace(new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), " ");
  }
  return text;
}
