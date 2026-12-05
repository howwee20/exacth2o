// Whether AutoPair may pulse valves on a machine right now, and every reason it may not.
// The same checks for every machine. The server refuses with these reasons and the portal shows them,
// so the ready badge can never say ready while the server would refuse.

export const EXECUTOR_REPORT_MS = 180_000;

const list = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item) : []);

/**
 * runtime: the machine's device_runtime_state row (controller_state, state_fresh_until, raw_status).
 * executor: its device_control_executor_status row (observed_at, local_api_reachable, dry_run).
 * @param {{ label?: string, runtime?: any, executor?: any, now?: number }} [input]
 * @returns {{ ready: boolean, reasons: string[] }}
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
    if (executor.dry_run) reasons.push(`${name} command program is in practice mode.`);
  }

  const status = runtime?.raw_status && typeof runtime.raw_status === 'object' ? runtime.raw_status : {};
  const lock = status.valve_lock;
  if (!lock || typeof lock !== 'object') {
    reasons.push(`${name} does not report its valve lock. Install the current controller release.`);
  } else if (lock.locked) {
    reasons.push(`Valves are locked on ${name}: ${lock.reason || 'reason not given'}. Check every outlet, then clear the lock.`);
  } else if (!lock.checked) {
    reasons.push(`${name} could not check its valve lock${lock.reason ? `: ${lock.reason}` : ''}.`);
  }
  for (const board of list(status.relay_boards_missing)) reasons.push(`Relay board ${board} is not answering.`);
  for (const board of list(status.sensor_boards_dark)) reasons.push(`Sensor adapter ${board} is not answering.`);
  return { ready: reasons.length === 0, reasons };
}
