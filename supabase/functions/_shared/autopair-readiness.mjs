// Whether AutoPair may pulse valves on a machine right now, and every reason it may not.
// The same checks for every machine. The server refuses with these reasons and the portal shows them,
// so the ready badge can never say ready while the server would refuse.
//
// Only what stops the whole machine is a reason. A sensor adapter that is not answering stops the
// pots read through it and no others, so it is returned apart, in darkAdapters.
//
// connected says whether the controller can be reached at all. Creating an experiment waits on
// that alone; the rest of these reasons hold back a valve pulse, not a study.

export const EXECUTOR_REPORT_MS = 180_000;

const list = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item) : []);

/**
 * runtime: the machine's device_runtime_state row (controller_state, state_fresh_until, raw_status).
 * executor: its device_control_executor_status row (observed_at, local_api_reachable, dry_run).
 * @param {{ label?: string, runtime?: any, executor?: any, now?: number }} [input]
 * @returns {{ ready: boolean, reasons: string[], darkAdapters: string[], connected: boolean }}
 */
export function autopairReadiness(input = {}) {
  const { label, runtime, executor, now = Date.now() } = input;
  const name = label || 'This system';
  const reasons = [];
  if (!runtime) {
    reasons.push(`${name} has not reported yet.`);
  } else if (String(runtime.controller_state ?? '').toLowerCase() !== 'running') {
    reasons.push(`${name} controller is not running.`);
  } else if (!(Date.parse(runtime.state_fresh_until) > now)) {
    reasons.push(`${name} has not reported recently.`);
  }
  if (!executor || !(now - Date.parse(executor.observed_at) <= EXECUTOR_REPORT_MS)) {
    reasons.push(`${name} command program has not checked in recently.`);
  } else {
    if (!executor.local_api_reachable) reasons.push(`${name} command program cannot reach the controller.`);
  }
  const connected = reasons.length === 0;
  if (connected && executor.dry_run) reasons.push(`${name} command program is in practice mode.`);

  const status = runtime?.raw_status && typeof runtime.raw_status === 'object' ? runtime.raw_status : {};
  const lock = status.valve_lock;
  if (!lock || typeof lock !== 'object') {
    reasons.push(`${name} needs the current controller release.`);
  } else if (lock.locked) {
    // The controller clears this itself once every valve is confirmed closed.
    reasons.push(`Valves closing on ${name}: ${lock.reason || 'reason not given'}.`);
  } else if (!lock.checked) {
    reasons.push(`${name} could not check its valves${lock.reason ? `: ${lock.reason}` : ''}.`);
  }
  for (const board of list(status.relay_boards_missing)) reasons.push(`Relay board ${board} is not answering.`);
  // An adapter is reported silent when none of its sensors has a recent reading. A controller that
  // is not running takes no readings at all, so then the report says nothing about any adapter.
  const running = String(runtime?.controller_state ?? '').toLowerCase() === 'running';
  return { ready: reasons.length === 0, reasons, darkAdapters: running ? list(status.sensor_boards_dark) : [], connected };
}
