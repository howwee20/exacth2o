import { ArrowRight, ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { loadFinishedExperiments } from "../experimentClient";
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
export function MachineArchive({ name, load, reload = false }: {
  /** The system's name, for the control's accessible name. */
  name: string;
  load: () => Promise<ArchivedStudy[]>;
  /** A system other than the one in view opens its experiments with a fresh page, as its other rows do. */
  reload?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [studies, setStudies] = useState<ArchivedStudy[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setFailed(false);
    void load().then(found => { if (active) setStudies(found); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once each time the archive is opened.
  }, [open]);
  return <details className="px-machine-archive" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary aria-label={`${name} archive`}><span>Archive</span><ChevronDown size={15} aria-hidden="true" /></summary>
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
  return <MachineArchive name={name} reload={otherProject} load={async () => (await loadFinishedExperiments(projectId)).map(study => ({
    id: study.id, name: study.name, status: study.status, endedAt: study.endedAt, potCount: study.potCount,
    to: { view: "experiment", experiment: study.slug, tab: "pots", pot: null }, extra: otherProject ? { project: projectId } : undefined,
  }))} />;
}
