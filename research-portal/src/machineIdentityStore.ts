import { useSyncExternalStore } from "react";

// What a machine is called and the colour of the bar on its Home card. Loaded with the project list and kept here
// so a change made on one card shows everywhere on the page at once. This file imports nothing from the backend.
export type MachineIdentity = { name?: string; color?: string | null };

const identities = new Map<string, MachineIdentity>();
const listeners = new Set<() => void>();
let version = 0;
let ready = false;

function changed() {
  version += 1;
  listeners.forEach(listener => listener());
}

/** Replace what is known from a fresh project list. `supported` is false until the backend holds a colour. */
export function seedMachineIdentities(rows: readonly { id: string; name?: string | null; color?: string | null }[], supported: boolean) {
  ready = supported;
  for (const row of rows) identities.set(row.id, { name: row.name?.trim() || undefined, color: row.color ?? null });
  changed();
}

export function setMachineIdentity(id: string, patch: MachineIdentity) {
  identities.set(id, { ...identities.get(id), ...patch });
  changed();
}

export function restoreMachineIdentity(id: string, previous: MachineIdentity | undefined) {
  if (previous) identities.set(id, previous); else identities.delete(id);
  changed();
}

export function machineIdentity(id: string): MachineIdentity | undefined { return identities.get(id); }
export function machineIdentityReady() { return ready; }

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Re-render whenever any machine's name or colour changes. */
export function useMachineIdentities() { return useSyncExternalStore(subscribe, () => version, () => version); }
