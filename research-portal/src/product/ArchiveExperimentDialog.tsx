import { useEffect, useRef } from "react";
import { ExperimentArchiveReview, type LifecycleAction } from "../ExperimentArchiveReview";

const titles: Record<LifecycleAction, string> = { archive: "Archive experiment", complete: "Complete experiment", stop: "Stop recording", restore: "Restore experiment" };

export function ArchiveExperimentDialog({ projectId, experiment, onClose, onArchived, action = "archive", record, facts }: {
  projectId: string; experiment: string; onClose: () => void; onArchived: () => Promise<void>; action?: LifecycleAction; record?: { id: string; name: string };
  facts?: readonly string[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => previous?.focus();
  }, []);
  return (
    <dialog ref={dialog} className="px-archive-dialog" aria-label={titles[action]} onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <ExperimentArchiveReview projectId={projectId} experiment={experiment} onClose={onClose} onArchived={onArchived} action={action} record={record} facts={facts} />
    </dialog>
  );
}
