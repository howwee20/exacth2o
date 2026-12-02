import { describe, expect, it, vi } from "vitest";

import { machineHasValves, machineWatering } from "./machineScope";
import { potDestination } from "./manualWaterApi";

vi.mock("./supabase", () => ({ supabase: {}, functionUrl: (name: string) => name, anonKey: "test" }));

const rhee = { project: "22222222-2222-4222-8222-222222222222", device: "3100e37ee3205651fe3dd86dafd4dc0c" };
const testbed = { project: "ef09cfa5-2efe-49bb-b628-3272300092f7", device: "a3aff410ae08406cbf6a3545df4c7472" };
const walker = { project: "33333333-3333-4333-8333-333333333331", device: "balena:a1c4ace2b367fbee8521f1aff6a6329b" };
const config = (machine: { project: string; device: string }, valves: unknown[]) =>
  ({ project_id: machine.project, device_id: machine.device, pairings: [], valves, board_config: [] });
const valves = [{ relayAddress: "0x20", address: "1" }];

describe("valve controls follow the machine on screen", () => {
  it("offers Water on any machine whose own controller reports valves, not on one named in code", () => {
    for (const machine of [rhee, testbed]) {
      expect(machineWatering({ canOperate: true, projectId: machine.project, deviceId: machine.device, config: config(machine, valves), presence: "online" }))
        .toEqual({ offered: true, blocked: null });
    }
  });

  it("disables it with a short reason while that machine's controller is offline", () => {
    expect(machineWatering({ canOperate: true, projectId: testbed.project, deviceId: testbed.device, config: config(testbed, valves), presence: "offline" }))
      .toEqual({ offered: true, blocked: "Controller offline" });
    expect(machineWatering({ canOperate: true, projectId: rhee.project, deviceId: rhee.device, config: config(rhee, valves), presence: null }).blocked).toBe("Checking controller");
    expect(machineWatering({ canOperate: true, projectId: rhee.project, deviceId: rhee.device, config: config(rhee, valves), presence: "never" }).blocked).toBe("Controller not connected");
  });

  it("offers nothing on a machine without valves, or to an account that may not operate them", () => {
    expect(machineWatering({ canOperate: true, projectId: walker.project, deviceId: walker.device, config: config(walker, []), presence: "online" }))
      .toEqual({ offered: false, blocked: "No valves on this machine" });
    expect(machineWatering({ canOperate: true, projectId: walker.project, deviceId: walker.device, config: null, presence: "online" }).offered).toBe(false);
    expect(machineWatering({ canOperate: false, projectId: rhee.project, deviceId: rhee.device, config: config(rhee, valves), presence: "online" }).offered).toBe(false);
  });

  it("never reads another machine's controller configuration as this machine's", () => {
    expect(machineHasValves(config(rhee, valves), walker.project, walker.device)).toBe(false);
    expect(machineHasValves(config(rhee, valves), rhee.project, walker.device)).toBe(false);
    expect(machineHasValves(config(rhee, valves), rhee.project, rhee.device)).toBe(true);
  });
});

describe("a hold names the route the operator was shown", () => {
  it("carries the pot's valve route, so the server can refuse a different one", () => {
    expect(potDestination(65, { relayAddress: 32, channel: 17 })).toEqual({ kind: "pot", potNumber: 65, expected: { relayAddress: 32, channel: 17 } });
    expect(potDestination(65, null)).toEqual({ kind: "pot", potNumber: 65 });
    expect(potDestination(65, { relayAddress: 32 })).toEqual({ kind: "pot", potNumber: 65 });
  });
});
