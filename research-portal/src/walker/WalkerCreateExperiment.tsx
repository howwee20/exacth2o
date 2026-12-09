import { useEffect, useRef, useState } from "react";
import { ExperimentBuilder } from "../ExperimentBuilder";
import { loadWalkerPotReservations, loadWalkerSensorOptions, saveWalkerPlan } from "../walkerExperimentClient";
import { walkerSetupPairings, walkerStudyModel, walkerStudyPlan, type WalkerPortalExperiment, type WalkerPotReservation } from "../walkerExperiments";
import { walkerProjectId, walkerDeviceId } from "../walkerObservation";
import type { PairingRow } from "../types";
import { BenchCalibration } from "../benchCalibration/BenchCalibration";
import { supabase } from "../supabase";
import { portalRouteHref } from "../portalRoute";

async function latestLoggedProbe(pair: PairingRow) {
  const {data, error} = await supabase.rpc("walker_latest_bench_reading", {probe_key: pair.sensor_key});
  if (error) throw error;
  return data?.[0] ?? null;
}

/** The type chosen on the watered form, which sends Calibration and Observation here. */
function requestedType() {
  const type = new URLSearchParams(window.location.search).get("type");
  return type === "calibration" || type === "observation" ? type : undefined;
}

type Props = {
  study?: WalkerPortalExperiment | null;
  duplicate?: boolean;
  /** "inline" is the New experiment page; the default is the editor opened over a study. */
  presentation?: "modal" | "inline";
  canOpenAutoPair: boolean; readinessReason: string | null;
  onClose: () => void;
  onSaved: (study: WalkerPortalExperiment) => void;
};

export function WalkerCreateExperiment({study, duplicate, presentation = "modal", canOpenAutoPair, readinessReason, onClose, onSaved}: Props) {
  const [pairings, setPairings] = useState<PairingRow[] | null>(null);
  const [reservations, setReservations] = useState<WalkerPotReservation[]>([]);
  const [error, setError] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());
  const saved = useRef<WalkerPortalExperiment | null>(null);
  useEffect(() => {
    let active = true;
    void Promise.all([loadWalkerSensorOptions(), loadWalkerPotReservations()]).then(([rows, holds]) => {
      if (!active) return;
      setReservations(holds);
      setPairings(walkerSetupPairings(rows, study, holds));
    }).catch(problem => {
      if (active) setError(problem instanceof Error ? problem.message : "Could not load the Walker sensor inventory.");
    });
    return () => { active = false; };
  }, [study]);
  const complete = !study || (pairings && study.sensor_ids.every(id => pairings.some(p => p.source_sensor_id === id)));
  if (!pairings || !complete) {
    const waiting = <><p role={error ? "alert" : "status"}>{error || (pairings ? "A sensor in this study is missing from the inventory." : "Loading Walker sensors…")}</p>
      <button className="px-button" onClick={onClose}>Close</button></>;
    return presentation === "inline" ? <div className="experiment-builder-inline"><section className="experiment-builder is-simple is-inline" aria-label="Experiment setup">{waiting}</section></div>
      : <div className="experiment-builder-backdrop"><section className="experiment-builder" role="dialog" aria-label="Experiment setup">{waiting}</section></div>;
  }
  const model = study ? walkerStudyModel(study, pairings) : null;
  return <ExperimentBuilder projectId={walkerProjectId} deviceId={walkerDeviceId} systemName="Walker Pi" presentation={presentation}
    pairings={pairings} inventoryUpdatedAt={null} config={null} experiment={duplicate ? null : model} template={duplicate ? model : null}
    renderBenchCalibration={(draft, choose) => <BenchCalibration choice={draft.bench_calibration_name ?? ""} choose={choose}
      projectId={walkerProjectId} deviceId={walkerDeviceId} experimentName={draft.name} pairings={pairings.filter(pairing => pairing.sensor_key)}
      targets={draft.assignments.map(row => row.pairing_name)} config={null} loggedReading={latestLoggedProbe}
      controllerState={null} commandBusy={false} commandError={null} progress={null} />}
    recording={{reservations, readinessReason, initialMode: study ? undefined : requestedType(),
      controlHref: !study && canOpenAutoPair ? portalRouteHref({view:"new-experiment"}, {project:walkerProjectId,setup:"controller",type:"control"}) : undefined,
      autoPairHref: canOpenAutoPair ? portalRouteHref({view:"new-experiment"}, {project:walkerProjectId,setup:"controller"}) : undefined,
      save: async draft => {
        const editing = study && !duplicate;
        try {
          saved.current = await saveWalkerPlan(editing ? study.id : requestId, editing ? study.plan_version ?? 0 : -1,
            draft.name, walkerStudyPlan(draft, pairings, true));
          return saved.current.id;
        } catch (problem) {
          const refreshed = await loadWalkerPotReservations().catch(() => null);
          if (refreshed) setReservations(refreshed);
          throw problem;
        }
      }}} onCreated={() => { if (saved.current) onSaved(saved.current); }} onClose={onClose} />;
}
