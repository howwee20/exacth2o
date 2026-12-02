import type { DeviceConfigState } from "./portalTypes";

/**
 * The machine a screen is showing. Find pot, the pot panels and every valve control take their
 * pots, readings and controller from this one machine, never from another one the account can open.
 */
export type MachineScope = {
  projectId: string;
  deviceId: string;
  name: string;
};

/** Whether valves may be operated from this machine's screens now, and the short reason when not. */
export type MachineWatering = {
  /** The machine has valves and this account may operate them. */
  offered: boolean;
  /** Short label shown in place of a valve control. Null when valves may be operated now. */
  blocked: string | null;
};

type ControllerConfig = Pick<DeviceConfigState, "project_id" | "device_id" | "pairings" | "valves" | "board_config">;

const listed = (value: unknown) => Array.isArray(value) && value.length > 0;

/** A machine has valves when its own controller reports a valve, a relay board or a paired valve. */
export function machineHasValves(config: ControllerConfig | null, projectId: string, deviceId: string) {
  if (!config || !projectId || !deviceId || config.project_id !== projectId || config.device_id !== deviceId) return false;
  return listed(config.valves) || listed(config.board_config) ||
    (Array.isArray(config.pairings) && config.pairings.some((pairing) => Boolean((pairing as { Valve?: unknown } | null)?.Valve)));
}

export function machineWatering(input: {
  canOperate: boolean;
  projectId: string;
  deviceId: string;
  config: ControllerConfig | null;
  /** The controller's presence as the portal shows it on Home; null while it is not known yet. */
  presence: "online" | "offline" | "never" | null;
}): MachineWatering {
  const offered = input.canOperate && machineHasValves(input.config, input.projectId, input.deviceId);
  const blocked = input.presence === "online" ? null
    : input.presence === "offline" ? "Controller offline"
    : input.presence === "never" ? "Controller not connected"
    : "Checking controller";
  return { offered, blocked: offered ? blocked : "No valves on this machine" };
}
