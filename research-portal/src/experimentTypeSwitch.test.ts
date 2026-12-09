import { describe, expect, it } from "vitest";
import { keepTypeSwitchDraft, takeTypeSwitchDraft } from "./experimentTypeSwitch";

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  };
}

const draft = {
  name: "Drought trial", description: "Bench 2", start_date: "2026-12-10",
  groups: [{ id: "a", name: "Control", target: 35, tone: 0 }, { id: "b", name: "Drought", target: null, tone: 1 }],
};

describe("experiment type switch", () => {
  it("carries the name and groups to the other form once", () => {
    const storage = memory();
    keepTypeSwitchDraft("walker", draft, 1_000, storage);
    expect(takeTypeSwitchDraft("walker", 2_000, storage)).toEqual({
      ...draft, groups: [{ id: "g1", name: "Control", target: 35, tone: 0 }, { id: "g2", name: "Drought", target: null, tone: 1 }],
    });
    expect(takeTypeSwitchDraft("walker", 2_000, storage)).toBeNull();
  });

  it("drops a draft that is old or belongs to another system", () => {
    const storage = memory();
    keepTypeSwitchDraft("walker", draft, 1_000, storage);
    expect(takeTypeSwitchDraft("rhee", 2_000, storage)).toBeNull();
    keepTypeSwitchDraft("walker", draft, 1_000, storage);
    expect(takeTypeSwitchDraft("walker", 62_000, storage)).toBeNull();
  });

  it("opens the other form empty when the saved draft is malformed", () => {
    const storage = memory();
    storage.setItem("exacth2o:new-experiment-type-switch", JSON.stringify({ projectId: "walker", at: 1_000, name: "x", groups: [7] }));
    expect(takeTypeSwitchDraft("walker", 2_000, storage)).toBeNull();
    storage.setItem("exacth2o:new-experiment-type-switch", "{");
    expect(takeTypeSwitchDraft("walker", 2_000, storage)).toBeNull();
  });
});
