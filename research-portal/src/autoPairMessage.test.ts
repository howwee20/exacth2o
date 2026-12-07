import {describe,expect,it} from "vitest";
import {autoPairMessage} from "./autoPairMessage";
describe("researcher AutoPair status",()=>{
  for(const lab of ["Rhee","4 Pot Testbed","Walker Pi","Another installation"]){
    it("keeps long controller instructions off the setup and progress screens for "+lab,()=>{
      const raw="Valves are locked on "+lab+": valve watchdog: cron_svc unresponsive. Check every outlet, then clear the lock.";
      expect(autoPairMessage(raw)).toBe("Watering unavailable.");
      expect(autoPairMessage("Pulse not confirmed. "+raw+" Valve may have opened.")).toBe("Pulse not confirmed. Watering unavailable. Valve may have opened.");
      expect(autoPairMessage(lab+" does not report its valve lock. Install the current controller release.")).toBe("Watering unavailable.");
      expect(autoPairMessage(lab+" could not check its valve lock: watchdog unavailable.")).toBe("Watering unavailable.");
    });
  }
  it("preserves sensor and timing holds",()=>expect(autoPairMessage("Missing reading. Held pot 46.")).toBe("Missing reading. Held pot 46."));
});
