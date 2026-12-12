import { useEffect, useRef, useState, type ReactNode } from "react";
import { lifecycleItems, wateringControl, type LifecycleChoice, type StudyState } from "../experimentState";

/** The lifecycle actions for the experiment's More menu. The same actions, in the same order, on every system. */
export function LifecycleMenuItems({ state, onChoose, canDelete = false }: { state: StudyState; onChoose: (choice: LifecycleChoice) => void; /** An administrator may delete an archived record. */ canDelete?: boolean }) {
  return <>{lifecycleItems(state, { canDelete }).map(item => (
    <button key={item.choice} type="button" disabled={item.disabled} onClick={() => onChoose(item.choice)}>
      {item.label}{item.hint ? <small className="px-menu-hint"> · {item.hint}</small> : null}
    </button>
  ))}</>;
}

/** Start or Stop automatic watering: the one watering control on the experiment page. */
export function WateringButton({ state, onChoose }: { state: StudyState; onChoose: (action: "start_watering" | "stop_watering") => void }) {
  const control = wateringControl(state);
  if (!control) return null;
  return <button type="button" className="px-button is-small px-watering-button" disabled={control.disabled} onClick={() => onChoose(control.action)}>
    {control.label}{control.hint ? <small className="px-menu-hint"> · {control.hint}</small> : null}
  </button>;
}

/**
 * A confirmation that states the experiment's actual state and what the action does, as short labels.
 * It stays open while the change is saved, says when it failed, and closes once it is saved.
 */
export function ConfirmDialog({ title, name, facts, confirmLabel, busyLabel = "Saving…", onConfirm, onClose, children }: {
  title: string; name: string; facts: readonly string[]; confirmLabel: string; busyLabel?: string;
  onConfirm: () => Promise<void>; onClose: () => void; children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => previous?.focus();
  }, []);
  const confirm = async () => {
    if (saving) return;
    setSaving(true); setProblem(null);
    try { await onConfirm(); onClose(); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : "Not saved."); setSaving(false); }
  };
  return <dialog ref={dialog} className="px-archive-dialog px-confirm-dialog" aria-label={title} onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <form method="dialog" onSubmit={event => { event.preventDefault(); void confirm(); }}>
      <h2>{title}</h2>
      <p className="px-confirm-name">{name}</p>
      <ul className="px-fact-list">{facts.map(fact => <li key={fact}>{fact}</li>)}</ul>
      {children}
      {problem ? <p className="px-notice is-bad" role="alert"><span>{problem}</span></p> : null}
      <div className="px-confirm-actions">
        <button type="button" className="px-button is-small" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" className="px-button is-small is-primary" disabled={saving} aria-busy={saving}>{saving ? busyLabel : confirmLabel}</button>
      </div>
    </form>
  </dialog>;
}
