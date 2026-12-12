import { useEffect, useState } from "react";
import { navigatePortal, usePortalQueryValue } from "../portalRoute";
import { cachedWalkerExperiment, loadWalkerTraceExperiment, loadWalkerTraceSnapshot, rememberWalkerStudy } from "../walkerTraceCache";
import type { WalkerPortalExperiment } from "../walkerExperiments";
import { deleteFacts, stateLabels, stateLine, studyState, type LifecycleChoice } from "../experimentState";
import { ConfirmDialog, LifecycleMenuItems, WateringButton } from "../product/LifecycleMenu";
import { WalkerExperimentView, type WalkerController } from "./WalkerExperimentView";
import { PortalHomeButton } from "../product/PortalHomeButton";
import { PortalLink } from "../product/PortalLink";
import { useWalkerOverview } from "../WalkerObservationView";
import { ExperimentPage } from "../product/ExperimentPage";
import { WalkerStudyHistory } from "./WalkerStudyHistory";
import { deleteWalkerStudy, loadWalkerSetupAccess, loadWalkerWateringStatus, setWalkerStudyState, type WalkerStudyAction, type WalkerWateringStatus } from "../walkerExperimentClient";
import { WateringReviewDialog } from "../product/WateringReviewDialog";
import { scheduleVisiblePolling } from "../visiblePolling";
import { supabase } from "../supabase";
import { WalkerWateringRules } from "./WalkerWateringRules";
import { WalkerAutoPairReplay } from "./WalkerAutoPairReplay";
import {walkerProjectId} from "../walkerObservation";
import { WalkerCreateExperiment } from "./WalkerCreateExperiment";

export function WalkerExperimentPage({ onBack, userId, creating = false, controller }: { onBack: () => void; userId?: string; creating?: boolean; controller?: WalkerController }) {
  const view = usePortalQueryValue("view");
  const setup = usePortalQueryValue("setup");
  const openingSetup = creating || view === "walker-new-experiment";
  if (openingSetup && setup === "rules") return <WalkerWateringRules key={userId} />;
  return <WalkerStudyPage onBack={onBack} userId={userId} creating={openingSetup} controller={controller} />;
}
function WalkerStudyPage({onBack,userId,creating,controller}:{onBack:()=>void;userId?:string;creating:boolean;controller?:WalkerController}) {
  const id = usePortalQueryValue("study");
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
  const [control, setControl] = useState<{ id: string; status: WalkerWateringStatus } | null>(null);
  const [wateringDialog, setWateringDialog] = useState<{ id: string; action: "start_watering" | "stop_watering"; settings?: boolean } | null>(null);
  const watering = control?.id === id ? control?.status : undefined;
  useEffect(() => {
    if (!id || creating) return;
    let current = true;
    let request = 0;
    const refresh = async () => {
      const sequence = ++request;
      try {
        const status = await loadWalkerWateringStatus(id);
        if (current && request === sequence) setControl({ id, status });
      } catch { /* Retain the last confirmed controller state during a brief reconnect. */ }
    };
    void refresh();
    const stop = scheduleVisiblePolling(refresh, 10_000);
    return () => { current = false; stop(); };
  }, [id, creating, userId]);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState(false);
  const [asking, setAsking] = useState<WalkerStudyAction | "delete" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { experiments } = useWalkerOverview();
  useEffect(() => {
    let active = true;
    setRecord(id ? cachedWalkerExperiment(userId, id) : null); setError(false);
    // On a direct link, start both reads together instead of waiting for the record first.
    void loadWalkerTraceSnapshot(userId).catch(() => {});
    if (id) void loadWalkerTraceExperiment(userId, id).then(data => { if (active) setRecord(data); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [id, userId]);
  const [rulesAdmin,setRulesAdmin]=useState<string|null>(null);
  useEffect(()=>{let live=true;if(creating&&userId)void supabase.rpc("walker_water_rules_admin").then(({data})=>{if(live)setRulesAdmin(data===true?userId:null)});return()=>{live=false}},[creating,userId]);
  const setupAccess = { canOpenAutoPair: access?.can_open_autopair ?? false, readinessReason: access?.reason ?? null };
  // Published experiment setup has no simulation link. Saved engineering links require Walker admin access.
  if (creating && action === "replay" && userId && rulesAdmin === userId) return <WalkerAutoPairReplay />;
  // New experiment opens as its own page, as it does on every system.
  if (creating) return <section className="px-page px-new-experiment-page">
    <PortalLink className="px-home-button" to={{ view: "home" }}>← Home</PortalLink>
    <WalkerCreateExperiment key="new" study={null} presentation="inline" {...setupAccess}
      onClose={() => navigatePortal({ view: "home" })} onSaved={study => { rememberWalkerStudy(userId, study); navigatePortal({ view: "walker" }, { extra: { study: study.id } }); }} />
  </section>;
  if (id && (!record || record.id !== id)) return <section className="px-page">
    <PortalHomeButton onClick={onBack} />
    <p role={error ? "alert" : "status"}>{error ? "This Walker experiment is unavailable." : "Loading experiment…"}</p>
  </section>;
  const listed = experiments.filter(experiment => experiment.status !== "archived");
  const choices = record && !listed.some(experiment => experiment.id === record.id) ? [...listed, record] : listed;
  const all = { id: "all-readings", name: "Walker Pi" };
  const owns = Boolean(record && userId && (record.created_by === userId || access?.can_edit_any));
  const status = record?.status ?? "active";
  // A completed or archived study is a record: it can be read, exported and copied, not changed.
  const canEdit = owns && status === "active";
  const state = studyState({ status, wateringState: "off", recordingState: record?.recording_state, recordingPauses: record?.recording_pauses,
    recordingStoppedAt: record?.recording_stopped_at ?? undefined, endedAt: record?.ended_at ?? undefined }, { valves: false, unavailableReason: "Unavailable in portal" });
  const wateringState = studyState({
    status: watering?.status === "activating" && status === "active" ? "activating" : status,
    wateringState: watering?.watering_state ?? "off", recordingState: record?.recording_state,
    endedAt: record?.ended_at ?? undefined,
  }, { valves: Boolean(watering?.experiment_id), unavailableReason: "Unavailable in portal" });
  const open = (study: string | null, setup?:string) => navigatePortal({view:"walker"}, {extra:{study,setup:setup ?? null}});
  const remember = (study: WalkerPortalExperiment) => { rememberWalkerStudy(userId,study); setRecord(study); };
  // Pausing and resuming recording take effect at once, with a line that says it is saving and one that says it failed.
  const change = async (action: WalkerStudyAction) => {
    if (!record || saving) return;
    setProblem(null); setSaving(true);
    try { remember(await setWalkerStudyState(record.id, action)); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : "The study was not changed."); }
    finally { setSaving(false); }
  };
  // Pointer, touch and keyboard all arrive here from the same menu buttons.
  const choose = (choice: LifecycleChoice) => {
    if (choice === "pause_recording" || choice === "resume_recording") void change(choice === "pause_recording" ? "pause" : "resume");
    else if (choice === "stop" || choice === "stop_recording") setAsking("stop");
    else if (choice === "complete" || choice === "archive" || choice === "restore" || choice === "delete") setAsking(choice);
  };
  const confirmations: Partial<Record<WalkerStudyAction | "delete", { title: string; button: string; facts: readonly string[] }>> = {
    delete: { title: "Delete experiment", button: "Delete", facts: deleteFacts },
    stop: { title: "Stop", button: "Stop", facts: ["Recording stops", "Cannot be resumed"] },
    complete: { title: "Complete experiment", button: "Complete", facts: ["Recording ends", "Record kept, read only", "No more edits"] },
    archive: { title: "Archive experiment", button: "Archive", facts: ["Leaves Home", "Record kept, read only", "Found in the system's Archive"] },
    restore: { title: "Restore experiment", button: "Restore", facts: ["Returns to completed history", "Completion time kept", "Read only"] },
  };
  const confirmation = asking ? confirmations[asking] : undefined;
  return <>
    <ExperimentPage experiment={id && record ? record : all} experiments={[all, ...choices.map(choice => choice.id === record?.id ? record : choice)]} tab={history && id ? "record" : "pots"}
      tabRoute={tab => ({ to: { view: "walker" }, extra: { study: id, tab: tab === "record" ? "record" : null } })}
      notice={record && id ? <>
        {stateLine(state) ? <p className="px-notice" role="status"><span>{stateLine(state)}</span></p> : null}
        {saving ? <p className="px-notice" role="status"><span>Saving…</span></p> : null}
        {problem ? <p className="px-notice is-bad" role="alert"><span>{problem}</span></p> : null}
      </> : undefined}
      exceptions={[]} recordAvailable={Boolean(id)} shareRoute={{route:{view:"walker"},extra:{study:id,tab:history ? "record" : null}}}
      onExperimentChange={value => open(value === all.id ? null : value)}
      onExport={id ? () => setExporting(true) : undefined}
      actions={id ? <>{watering?.can_operate || (owns && !watering) ? <WateringButton state={wateringState} onChoose={action => {
        if (watering?.experiment_id) setWateringDialog({ id, action });
      }} /> : null}
        <button className="px-button is-small" onClick={() => setExporting(true)}>Export</button></> : undefined}
      secondaryActions={<>
        {record?.continues_study_id && <PortalLink to={{view:"walker"}} extra={{study:record.continues_study_id}}>Open original experiment</PortalLink>}
        {record && experiments.filter(x=>x.continues_study_id===record.id&&x.status!=="archived").map(x=><PortalLink key={x.id} to={{view:"walker"}} extra={{study:x.id}}>Open {x.name}</PortalLink>)}
        <button onClick={() => open(id,"create")}>Create experiment</button>
        {id && canEdit && <button onClick={() => open(id,"edit")}>Edit experiment</button>}
        {id && watering?.experiment_id && watering.can_operate && wateringState.watering === "on" && <button onClick={() => setWateringDialog({ id, action: "start_watering", settings: true })}>Watering settings</button>}
        {id && <button onClick={() => open(id,"duplicate")}>Duplicate experiment</button>}
        {id && owns && <LifecycleMenuItems state={state} onChoose={choose} canDelete={Boolean(access?.can_edit_any)} />}
      </>}>
      {history && record && id ? <WalkerStudyHistory key={[record.id, record.plan_version, record.status, record.recording_state, record.recording_pauses?.length].join(":")}
        study={record} userId={userId} exporting={exporting} closeExport={() => setExporting(false)} /> :
        <div className="px-pots-tab"><div className="px-pot-chart" aria-label="Pot traces">
          <WalkerExperimentView key={String(userId) + ":" + (id ?? all.id)} userId={userId} experiment={id ? record : null}
            watering={watering} controller={controller} onWateringChanged={async () => { if (id) setControl({ id, status: await loadWalkerWateringStatus(id) }); }} canEdit={canEdit && !watering?.experiment_id} onEdit={() => open(id,"edit")} onSaved={remember} exporting={exporting} closeExport={() => setExporting(false)} />
        </div></div>}
    </ExperimentPage>
    {(action === "create" || (record && ((action === "edit" && canEdit) || action === "duplicate"))) &&
      <WalkerCreateExperiment key={action === "create" ? "new" : id + String(action)} study={action === "create" ? null : record} duplicate={action === "duplicate"}
        {...setupAccess}
        onClose={() => open(id)} onSaved={study => { remember(study); open(study.id); }} />}
    {id && watering?.experiment_id && wateringDialog?.id === id &&
      <WateringReviewDialog projectId={walkerProjectId} experimentId={watering.experiment_id} action={wateringDialog.action} settings={wateringDialog.settings}
        onClose={() => setWateringDialog(null)} onApplied={async () => {
          const status = await loadWalkerWateringStatus(id);
          setControl({ id, status });
        }} />}
    {record && asking && confirmation ? <ConfirmDialog title={confirmation.title} name={`${record.name} · ${stateLabels(state).join(" · ")}`}
      facts={confirmation.facts} confirmLabel={confirmation.button} busyLabel={asking === "delete" ? "Deleting…" : undefined} onClose={() => setAsking(null)}
      onConfirm={async () => {
        if (asking === "delete") { await deleteWalkerStudy(record.id); navigatePortal({ view: "home" }); }
        else remember(await setWalkerStudyState(record.id, asking));
      }} /> : null}
  </>;
}
