import { useEffect, useState } from "react";
import { navigatePortal, usePortalQueryValue } from "../portalRoute";
import { cachedWalkerExperiment, loadWalkerTraceExperiment, loadWalkerTraceSnapshot } from "../walkerTraceCache";
import type { WalkerPortalExperiment } from "../walkerExperiments";
import { WalkerExperimentView } from "./WalkerExperimentView";
import { PortalHomeButton } from "../product/PortalHomeButton";
import { useWalkerOverview } from "../WalkerObservationView";
import { ExperimentPage } from "../product/ExperimentPage";
import { WalkerCreateExperiment } from "./WalkerCreateExperiment";

export function WalkerExperimentPage({ onBack, userId }: { onBack: () => void; userId?: string }) {
  const id = usePortalQueryValue("study");
  const creating = usePortalQueryValue("view") === "walker-new-experiment";
  const [record, setRecord] = useState<WalkerPortalExperiment | null>(() => id ? cachedWalkerExperiment(userId, id) : null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState(false);
  const { experiments } = useWalkerOverview();
  useEffect(() => {
    let active = true;
    setRecord(id ? cachedWalkerExperiment(userId, id) : null); setError(false);
    // On a direct link, start both reads together instead of waiting for the record first.
    void loadWalkerTraceSnapshot(userId).catch(() => {});
    if (id) void loadWalkerTraceExperiment(userId, id).then(data => { if (active) setRecord(data); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [id, userId]);
  if (id && (!record || record.id !== id)) return <section className="px-page">
    <PortalHomeButton onClick={onBack} />
    <p role={error ? "alert" : "status"}>{error ? "This Walker experiment is unavailable." : "Loading experiment…"}</p>
  </section>;
  const choices = record && !experiments.some(experiment => experiment.id === record.id) ? [...experiments, record] : experiments;
  const all = { id: "all-readings", name: "Walker Pi" };
  return <>
    <ExperimentPage experiment={id && record ? record : all} experiments={[all, ...choices]} tab="pots"
      exceptions={[]} recordAvailable={false}
      shareRoute={{route: {view: "walker"}, extra: {study: id}}}
      onExperimentChange={value => navigatePortal({view: "walker"}, {extra: {study: value === all.id ? null : value}})}
      onExport={id ? () => setExporting(true) : undefined}
      actions={id ? <button className="px-button is-small" onClick={() => setExporting(true)}>Export</button> : undefined}
      secondaryActions={<button onClick={() => navigatePortal({view: "walker-new-experiment"}, {extra: {study: id}})} aria-label="Create experiment on Walker Pi">New experiment</button>}>
      <div className="px-pots-tab"><div className="px-pot-chart" aria-label="Pot traces">
        <WalkerExperimentView key={id ?? all.id} userId={userId} experiment={id ? record : null} exporting={exporting} closeExport={() => setExporting(false)} />
      </div></div>
    </ExperimentPage>
    {creating ? <WalkerCreateExperiment onClose={() => navigatePortal({ view: "walker" }, { extra: { study: id } })} onCreated={experiment => {
      navigatePortal({ view: "walker" }, { extra: { study: experiment.id } });
    }} /> : null}
  </>;
}
