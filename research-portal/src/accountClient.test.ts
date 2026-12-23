import { expect, it, vi } from "vitest";
import { emailPotAlerts } from "./accountClient";

const rpc = vi.hoisted(() => vi.fn(async () => ({error:null})));
vi.mock("./supabase", () => ({supabase:{rpc}}));

for (const enabled of [false,true]) {
  it(`enabling study email preserves the machine subscription state (${enabled})`, async () => {
    const address = "member@example.invalid";
    const saved = await emailPotAlerts("project", address, {
      channel:"email", destination:address, enabled, event_types:["operation_failed","machine_fault"],
    });
    expect(saved.event_types).toEqual(enabled
      ? ["operation_failed","machine_fault","pot_moisture"] : ["operation_failed","pot_moisture"]);
    expect(rpc).toHaveBeenLastCalledWith("set_notification_preference", {
      selected_project_id:"project",selected_channel:"email",selected_enabled:true,
      selected_destination:address,selected_event_types:saved.event_types,
    });
  });
}
