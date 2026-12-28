import { useEffect, useMemo, useState } from "react";
import { loadPortalExperimentCatalog } from "../experimentClient";
import { supabaseQueryTimeoutMs } from "../portalConstants";
import { pairingsFromDeviceConfigState, visibleExperimentPairings } from "../portalData";
import { supabase } from "../supabase";
import { withSupabaseTimeout } from "../supabaseTimeout";
import { loadWalkerExperiments } from "../walkerExperimentClient";
import { walkerStudyModel } from "../walkerExperiments";
import { loadWalkerTraceSnapshot } from "../walkerTraceCache";
import { walkerFindPotData } from "../walker/walkerFindPotData";
import type { PotMachine } from "./findPotMachines";
import { FindPotDialog } from "./FindPotDialog";

/** A system this account can open that is not the one on screen. */
export type PotSystem = { id: string; name: string; color: string | null; walker?: boolean };
type Loaded = Pick<PotMachine, "pairings" | "experiments" | "labels" | "readings">;

async function loadProject(id: string): Promise<Loaded> {
  const [config, experiments] = await Promise.all([
    withSupabaseTimeout(supabase.from("device_config_state").select("pairings,groups,updated_at")
      .eq("project_id", id).order("updated_at", { ascending: false }).limit(1), supabaseQueryTimeoutMs, "System pots"),
    loadPortalExperimentCatalog(id),
  ]);
  if (config.error) throw config.error;
  const row = config.data?.[0];
  return { pairings: visibleExperimentPairings(pairingsFromDeviceConfigState(row?.pairings, row?.groups)), experiments };
}

async function loadWalker(userId: string | undefined): Promise<Loaded> {
  const [snapshot, studies] = await Promise.all([loadWalkerTraceSnapshot(userId), loadWalkerExperiments()]);
  const { pairings, labels, readings } = walkerFindPotData(snapshot);
  return { pairings, labels, readings, experiments: studies.filter((study) => study.status !== "archived").map((study) => walkerStudyModel(study, pairings)) };
}

/** The other systems' pots and experiments, read once each time the search opens. Nothing here can reach a valve. */
export function useOtherPotMachines(open: boolean, systems: readonly PotSystem[], userId?: string): PotMachine[] {
  const [loaded, setLoaded] = useState<Record<string, Loaded | "failed">>({});
  const key = systems.map((system) => `${system.id}:${system.walker ? 1 : 0}`).join("|");
  const shown = JSON.stringify(systems);
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    for (const system of systems) {
      void (system.walker ? loadWalker(userId) : loadProject(system.id)).then(
        (value) => { if (active) setLoaded((old) => ({ ...old, [system.id]: value })); },
        // What an earlier opening read is still the best list there is.
        () => { if (active) setLoaded((old) => old[system.id] && old[system.id] !== "failed" ? old : { ...old, [system.id]: "failed" }); },
      );
    }
    return () => { active = false; };
  }, [open, key, userId]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => systems.map((system) => {
    const value = loaded[system.id];
    const place = system.walker ? { inspect: true } : { project: system.id };
    const base = { id: system.id, name: system.name, color: system.color, ...place };
    return value && value !== "failed" ? { ...base, ...value }
      : { ...base, pairings: [], experiments: [], state: value ? "failed" as const : "loading" as const };
  }), [loaded, shown]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Find a pot on the system on screen, with every other system this account can open beside it. */
export function SystemsFindPot({ systems, userId, ...dialog }: Omit<Parameters<typeof FindPotDialog>[0], "others"> & { systems: readonly PotSystem[]; userId?: string }) {
  const others = useOtherPotMachines(dialog.open, systems, userId);
  return <FindPotDialog {...dialog} others={others} />;
}
