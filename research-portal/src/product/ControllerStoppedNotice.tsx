import { useState } from "react";
import type { DeviceRuntimeState } from "../portalTypes";
import { runtimeStateIsFresh } from "../portalFormat";

/** A settings change stops the controller for seconds. Longer than this is a machine left stopped. */
export const stoppedTooLongMs = 3 * 60_000;

/** When the controller has been stopped too long, the time it stopped; otherwise null. */
export function controllerStoppedSince(state: DeviceRuntimeState | null | undefined, nowMs: number): number | null {
  if (!state || state.pi_online === false || !runtimeStateIsFresh(state, nowMs) || state.controller_state.toLowerCase() !== "stopped") return null;
  const since = Date.parse(state.controller_state_updated_at ?? state.state_observed_at);
  return Number.isFinite(since) && nowMs - since >= stoppedTooLongMs ? since : null;
}

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Shown on every page of a machine whose controller was left stopped: no readings, no automatic watering. */
export function ControllerStoppedNotice({ machine, since, busy, error, onStart }: {
  machine: string; since: number; busy: boolean; error?: string | null; onStart?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return <p className="px-notice is-bad px-stopped" role="alert">
    <span><strong>{machine} controller stopped</strong> · since {when(since)} · no readings, no automatic watering{error ? ` · ${error}` : ""}</span>
    {onStart && (confirming ? <>
      <span>Starting {machine} can resume automatic watering.</span>
      <button type="button" className="px-button is-small" disabled={busy} onClick={() => setConfirming(false)}>Keep stopped</button>
      <button type="button" className="px-button is-small" disabled={busy} onClick={() => { setConfirming(false); onStart(); }}>Confirm start</button>
    </> : <button type="button" className="px-button is-small" disabled={busy} onClick={() => setConfirming(true)}>Start</button>)}
  </p>;
}
