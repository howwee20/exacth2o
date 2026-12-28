import { useEffect, useMemo, useState } from "react";
import { FindPotDialog } from "../product/FindPotDialog";
import type { PortalExperiment } from "../experimentRegistry";
import { useOtherPotMachines, type PotSystem } from "../product/SystemsFindPot";
import { walkerStudyModel } from "../walkerExperiments";
import type { WalkerLiveSnapshot } from "../walkerObservation";
import { loadWalkerTraceSnapshot } from "../walkerTraceCache";
import { useWalkerOverview } from "../WalkerObservationView";
import { walkerFindPotData } from "./walkerFindPotData";

type Props = { onClose: () => void; userId?: string; color?: string | null; /** The other systems this account can open. */ systems?: readonly PotSystem[] };

/**
 * Find pot while Walker Pi is on screen. Walker's own sensors come first and offer no valve control,
 * because Walker has no valves. A pot of any other system is listed under that system and opens on its page.
 */
export function WalkerFindPot({ open, ...rest }: Props & { open: boolean }) {
  // Nothing is loaded or polled until the search is opened.
  return open ? <OpenWalkerFindPot {...rest} /> : null;
}

const none: readonly PotSystem[] = [];

function OpenWalkerFindPot({ onClose, userId, color = null, systems = none }: Props) {
  const open = true;
  const others = useOtherPotMachines(open, systems, userId);
  const [snapshot, setSnapshot] = useState<WalkerLiveSnapshot | null>(null);
  const { experiments: studies } = useWalkerOverview();
  useEffect(() => {
    let active = true;
    void loadWalkerTraceSnapshot(userId).then((next) => { if (active) setSnapshot(next); }).catch(() => {});
    return () => { active = false; };
  }, [userId]);
  const data = useMemo(() => walkerFindPotData(snapshot), [snapshot]);
  const experiments = useMemo<PortalExperiment[]>(
    () => studies.filter((study) => study.status !== "archived").map((study) => walkerStudyModel(study, data.pairings)),
    [studies, data.pairings],
  );
  return <FindPotDialog
    open={open}
    onClose={onClose}
    machineName="Walker Pi"
    machineColor={color}
    others={others}
    inspectHere
    wateringBlocked="No valves on this machine"
    pairings={data.pairings}
    sensorLabels={data.labels}
    experiments={experiments}
    readings={data.readings}
    routeFor={() => ({ view: "walker" })}
  />;
}
