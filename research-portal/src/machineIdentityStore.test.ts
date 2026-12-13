import { describe, expect, it } from "vitest";
import { machineIdentity, machineIdentityReady, restoreMachineIdentity, seedMachineIdentities, setMachineIdentity } from "./machineIdentityStore";
import { portalSystemName } from "./portalProjectContext";

describe("machine name and colour", () => {
  it("uses a name changed on this page at once and takes a refused change back", () => {
    seedMachineIdentities([{ id: "bench", name: "4 Pot Testbed", color: null }], true);
    expect(machineIdentityReady()).toBe(true);
    expect(portalSystemName("bench", "4 Pot Testbed")).toBe("4 Pot Testbed");
    const before = machineIdentity("bench");
    setMachineIdentity("bench", { name: "Greenhouse 2" });
    expect(portalSystemName("bench", "4 Pot Testbed")).toBe("Greenhouse 2");
    expect(machineIdentity("bench")?.color).toBeNull();
    setMachineIdentity("bench", { color: "#ff9500" });
    expect(machineIdentity("bench")).toEqual({ name: "Greenhouse 2", color: "#ff9500" });
    restoreMachineIdentity("bench", before);
    expect(portalSystemName("bench", "4 Pot Testbed")).toBe("4 Pot Testbed");
  });

  it("is off until the backend holds a colour", () => {
    seedMachineIdentities([{ id: "bench", name: "4 Pot Testbed" }], false);
    expect(machineIdentityReady()).toBe(false);
  });
});
