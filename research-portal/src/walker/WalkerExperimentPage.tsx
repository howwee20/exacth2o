import { useEffect, useState } from "react";
import { navigatePortal, usePortalQueryValue } from "../portalRoute";
import { cachedWalkerExperiment, loadWalkerTraceExperiment, loadWalkerTraceSnapshot, rememberWalkerStudy } from "../walkerTraceCache";
import type { WalkerPortalExperiment } from "../walkerExperiments";
import { WalkerExperimentView } from "./WalkerExperimentView";
import { PortalHomeButton } from "../product/PortalHomeButton";
import { useWalkerOverview } from "../WalkerObservationView";
import { ExperimentPage } from "../product/ExperimentPage";
import { WalkerStudyHistory } from "./WalkerStudyHistory";
import { loadWalkerSetupAccess } from "../walkerExperimentClient";
import { WalkerCreateExperiment } from "./WalkerCreateExperiment";

export function WalkerExperimentPage({ onBack, userId }: { onBack: () => void; userId?: string }) {
  const id = usePortalQueryValue("study");
  const creating = usePortalQueryValue("view") === "walker-new-experiment";
  const action = usePortalQueryValue("setup");
  const history = usePortalQueryValue("tab") === "record";
  const [access, setAccess] = useState<Awaited<ReturnType<typeof loadWalkerSetupAccess>> | null>(null);
  useEffect(() => {
    let active = true;
    setAccess(null);
    void loadWalkerSetupAccess().then(data => { if (active) setAccess(data); }).catch(() => {});
    return () => { active = false; };
  }, [userId]);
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
  const canEdit = Boolean(record && userId && (record.created_by === userId || access?.can_edit_any));
  const open = (study: string | null, setup?:string) => navigatePortal({view:"walker"}, {extra:{study,setup:setup ?? null}});
  const remember = (study: WalkerPortalExperiment) => { rememberWalkerStudy(userId,study); setRecord(study); };
  return <>
    <ExperimentPage experiment={id && record ? record : all} experiments={[all, ...choices.map(choice => choice.id === record?.id ? record : choice)]} tab="pots"
      exceptions={[]} recordAvailable={false} shareRoute={{route:{view:"walker"},extra:{study:id,tab:history ? "record" : null}}}
      onExperimentChange={value => open(value === all.id ? null : value)}
      onExport={id && !history ? () => setExporting(true) : undefined}
      actions={history ? <button className="px-button is-small" onClick={() => open(id)}>Back to traces</button> :
        id ? <button className="px-button is-small" onClick={() => setExporting(true)}>Export</button> : undefined}
      secondaryActions={<>
        {id && !history && <button onClick={() => navigatePortal({view:"walker"}, {extra:{study:id,tab:"record"}})}>Experiment history</button>}
        {id && canEdit && <button onClick={() => open(id,"edit")}>Edit experiment</button>}
        {id && <button onClick={() => open(id,"duplicate")}>Duplicate experiment</button>}
        <button aria-label="Create experiment on Walker Pi" onClick={() => navigatePortal({view:"walker-new-experiment"}, {extra:{study:id}})}>New experiment</button>
      </>}>
      {history && record ? <WalkerStudyHistory key={record.id} study={record} /> :
        <div className="px-pots-tab"><div className="px-pot-chart" aria-label="Pot traces">
          <WalkerExperimentView key={String(userId) + ":" + (id ?? all.id)} userId={userId} experiment={id ? record : null}
            canEdit={canEdit} onEdit={() => open(id,"edit")} onSaved={remember} exporting={exporting} closeExport={() => setExporting(false)} />
        </div></div>}
    </ExperimentPage>
    {(creating || (record && ((action === "edit" && canEdit) || action === "duplicate"))) &&
      <WalkerCreateExperiment key={creating ? "new" : id + String(action)} study={creating ? null : record} duplicate={action === "duplicate"}
        autoPairReady={access?.autopair_ready ?? false} reason={access?.reason ?? (access?.autopair_ready ? "AutoPair is available in controller setup." : "AutoPair readiness could not be verified.")}
        onClose={() => open(id)} onSaved={study => { remember(study); open(study.id); }} />}
  </>;
}
