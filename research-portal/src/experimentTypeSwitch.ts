import type { ExperimentGroup } from "./experimentGroups";

/**
 * On a system whose watered and recording-only experiments are set up on different forms, choosing
 * the other type opens the other form. What was already typed goes with it, once, on the same tab.
 */
export type TypeSwitchDraft = { name: string; description: string; start_date: string | null; groups: ExperimentGroup[] };

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const key = "exacth2o:new-experiment-type-switch";
const lifetimeMs = 60_000;

function store(): Store | null {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}

function group(value: unknown, index: number): ExperimentGroup | null {
  if (!value || typeof value !== "object") return null;
  const { name, target, tone } = value as Record<string, unknown>;
  if (typeof name !== "string" || name.length > 120) return null;
  return {
    id: `g${index + 1}`, name,
    target: typeof target === "number" && Number.isFinite(target) ? target : null,
    tone: typeof tone === "number" && Number.isInteger(tone) && tone >= 0 ? tone : index,
  };
}

export function keepTypeSwitchDraft(projectId: string, draft: TypeSwitchDraft, now = Date.now(), storage = store()) {
  try {
    storage?.setItem(key, JSON.stringify({
      projectId, at: now, name: draft.name, description: draft.description, start_date: draft.start_date,
      groups: draft.groups.map(({ name, target, tone }) => ({ name, target, tone })),
    }));
  } catch { /* Without storage the other form simply opens empty. */ }
}

/** The draft carried from the other form, read once. Anything old, malformed or for another system is dropped. */
export function takeTypeSwitchDraft(projectId: string, now = Date.now(), storage = store()): TypeSwitchDraft | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    storage?.removeItem(key);
    const saved = JSON.parse(raw) as Record<string, unknown>;
    if (saved.projectId !== projectId || typeof saved.at !== "number" || now - saved.at > lifetimeMs || now < saved.at) return null;
    const groups = Array.isArray(saved.groups) ? saved.groups.slice(0, 12).map(group) : [];
    if (groups.some((item) => !item)) return null;
    return {
      name: typeof saved.name === "string" ? saved.name.slice(0, 120) : "",
      description: typeof saved.description === "string" ? saved.description.slice(0, 2000) : "",
      start_date: typeof saved.start_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(saved.start_date) ? saved.start_date : null,
      groups: groups as ExperimentGroup[],
    };
  } catch { return null; }
}
