import { useMemo } from "react";
import { supabase } from "./supabase";
import { withSupabaseTimeout } from "./supabaseTimeout";
import { supabaseQueryTimeoutMs } from "./portalConstants";
import { machineIdentity, machineIdentityReady, restoreMachineIdentity, setMachineIdentity, useMachineIdentities } from "./machineIdentityStore";
import type { MachineIdentityEdit } from "./product/MachineTile";

/** Save a machine's name or colour for everyone on it. The card shows the change at once and takes it back if it fails. */
export async function saveMachineIdentity(projectId: string, patch: { name?: string; color?: string }) {
  const previous = machineIdentity(projectId);
  setMachineIdentity(projectId, patch);
  try {
    const response = await withSupabaseTimeout(
      supabase.rpc("set_machine_identity", { target_project_id: projectId, new_name: patch.name ?? null, new_color: patch.color ?? null }),
      supabaseQueryTimeoutMs, "Machine name and colour",
    );
    if (response.error) throw response.error;
    const row = (response.data as { name?: string | null; accent_color?: string | null }[] | null)?.[0];
    if (row) setMachineIdentity(projectId, { name: row.name?.trim() || undefined, color: row.accent_color ?? null });
  } catch (error) {
    restoreMachineIdentity(projectId, previous);
    throw error;
  }
}

/** A Home card's name, colour and, for someone who may change them, the way to save. */
export function useMachineCard(projectId: string, fallbackName: string, canEdit: boolean): { name: string; color: string | null; identity?: MachineIdentityEdit } {
  useMachineIdentities();
  const known = machineIdentity(projectId);
  const editable = canEdit && machineIdentityReady();
  const identity = useMemo<MachineIdentityEdit | undefined>(
    () => editable ? { save: patch => saveMachineIdentity(projectId, patch) } : undefined, [editable, projectId]);
  // Until the backend holds names that can be changed, a card keeps the name it was given.
  return { name: machineIdentityReady() ? known?.name ?? fallbackName : fallbackName, color: known?.color ?? null, identity };
}
