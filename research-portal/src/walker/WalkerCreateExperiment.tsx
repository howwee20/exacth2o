import { useEffect, useRef, useState } from "react";
import { ExperimentBuilder } from "../ExperimentBuilder";
import { loadWalkerSensorOptions, saveWalkerPlan } from "../walkerExperimentClient";
import { walkerPairings, walkerStudyModel, walkerStudyPlan, type WalkerPortalExperiment } from "../walkerExperiments";
import { walkerProjectId, walkerDeviceId } from "../walkerObservation";
import type { PairingRow } from "../types";
import { portalRouteHref } from "../portalRoute";

type Props = {
  study?: WalkerPortalExperiment | null;
  duplicate?: boolean;
  /** "inline" is the New experiment page; the default is the editor opened over a study. */
  presentation?: "modal" | "inline";
  autoPairReady: boolean;
  reason: string;
  onClose: () => void;
  onSaved: (study: WalkerPortalExperiment) => void;
};

export function WalkerCreateExperiment({study, duplicate, presentation = "modal", autoPairReady, reason, onClose, onSaved}: Props) {
  const [pairings, setPairings] = useState<PairingRow[] | null>(null);
  const [error, setError] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());
  const saved = useRef<WalkerPortalExperiment | null>(null);
  useEffect(() => {
    let active = true;
    void loadWalkerSensorOptions().then(rows => { if (active) setPairings(walkerPairings(rows)); })
      .catch(() => { if (active) setError("Could not load the Walker sensor inventory."); });
    return () => { active = false; };
  }, []);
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
    recording={{autoPairReason: reason, autoPairHref: autoPairReady ? portalRouteHref({view:"new-experiment"}, {project:walkerProjectId}) : undefined,
      save: async draft => {
        const editing = study && !duplicate;
        saved.current = await saveWalkerPlan(editing ? study.id : requestId, editing ? study.plan_version ?? 0 : -1,
          draft.name, walkerStudyPlan(draft, pairings));
        return saved.current.id;
      }}} onCreated={() => { if (saved.current) onSaved(saved.current); }} onClose={onClose} />;
}
