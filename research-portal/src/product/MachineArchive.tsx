import { ArrowRight, ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { countFinishedExperiments, loadFinishedExperiments } from "../experimentClient";
import { archiveMeta } from "../experimentState";
import type { PortalRoute } from "../portalRoute";
import { PortalLink } from "./PortalLink";

export type ArchivedStudy = {
  id: string; name: string; status: "completed" | "archived"; endedAt: string | null; potCount: number;
  to: PortalRoute; extra?: Record<string, string | null>;
};
/**
 * One system's completed and archived experiments, on its Home card. Each row opens the record, read only, where
 * Export is. The list is read when it is opened, so Home loads nothing extra.
 */
export function MachineArchive({ name, load, count, countKey, reload = false }: {
  /** The system's name, for the control's accessible name. */
  name: string;
  load: () => Promise<ArchivedStudy[]>; count:()=>Promise<number>; countKey:string;
  /** A system other than the one in view opens its experiments with a fresh page, as its other rows do. */
  reload?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [studies, setStudies] = useState<ArchivedStudy[] | null>(null);
  const [total,setTotal]=useState<number|null>(null);
  useEffect(()=>{let active=true;setTotal(null);void count().then(n=>{if(active)setTotal(n)}).catch(()=>{if(active)setTotal(null)});return ()=>{active=false};
    // eslint-disable-next-line react-hooks/exhaustive-deps -- countKey identifies the machine and its recorded-study revision.
  },[countKey]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setFailed(false);
    void load().then(found => { if (active) {setStudies([...found].sort((a,b)=>Number(a.status==="archived")-Number(b.status==="archived") || (Date.parse(b.endedAt??"")||0)-(Date.parse(a.endedAt??"")||0) || a.name.localeCompare(b.name)));setTotal(found.length)} }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once each time the archive is opened.
  }, [open]);
  if(total===0)return null;
  return <details className="px-machine-archive" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary aria-label={`${name} archive`}><span>Archive{total==null?"":` · ${total}`}</span><ChevronDown size={15} aria-hidden="true" /></summary>
    <div className="px-study-list" role="group" aria-label={`${name} completed and archived experiments`}>
      {failed ? <p className="px-study-row px-study-note" role="alert">Archive unavailable</p>
        : !studies ? <p className="px-study-row px-study-note" role="status">Loading…</p>
        : !studies.length ? <p className="px-study-row px-study-note">No completed experiments</p>
        : studies.map(study => <PortalLink key={study.id} className="px-study-row" to={study.to} extra={study.extra} reloadDocument={reload}
          aria-label={`${study.name}, ${archiveMeta(study)}`}>
          <span className="px-study-text"><strong>{study.name}</strong></span>
          <span className="px-study-meta">{archiveMeta(study)}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </PortalLink>)}
    </div>
  </details>;
}

/** The archive of a system whose experiments live in the experiment catalog (every system with a controller). */
export function ProjectArchive({ projectId, name, otherProject = false }: { projectId: string; name: string; otherProject?: boolean }) {
  return <MachineArchive countKey={projectId} count={()=>countFinishedExperiments(projectId)} name={name} reload={otherProject} load={async () => (await loadFinishedExperiments(projectId)).map(study => ({
    id: study.id, name: study.name, status: study.status, endedAt: study.endedAt, potCount: study.potCount,
    to: { view: "experiment", experiment: study.slug, tab: "pots", pot: null }, extra: otherProject ? { project: projectId } : undefined,
  }))} />;
}
