import { useEffect, useState } from "react";
import { AlertTriangle, Archive, Check, Loader2, X } from "lucide-react";
import {
  applyExperimentLifecycle,
  archiveExperiment,
  preflightExperimentArchive,
  preflightExperimentLifecycle,
  setExperimentRecording,
} from "./experimentClient";

type ExperimentArchiveReviewProps = {
  projectId: string;
  experiment: string;
  onClose: () => void;
  onArchived: () => Promise<void>;
  /** Archive takes the experiment off Home. Complete ends it and frees its pots, and it stays on Home as a record. */
  action?: LifecycleAction;
  /** The experiment's database id and name. Stop recording needs them because it has no server-side review step. */
  record?: { id: string; name: string };
};
export type LifecycleAction = "archive" | "complete" | "stop" | "restore";

type Review = { experiment_id: string; experiment_slug: string; experiment_name: string; review_token: string; can_archive: boolean; reason: string };
const words = {
  archive: { title: "Archive experiment", confirm: "Archive this experiment. Keep its readings and history.", button: "Archive", done: "archived", failed: "Could not archive the experiment." },
  complete: { title: "Complete experiment", confirm: "Complete this experiment. Its pots become available and its record is kept.", button: "Complete", done: "completed", failed: "Could not complete the experiment." },
  stop: { title: "Stop recording", confirm: "Stop recording this experiment. Watering is not changed.", button: "Stop recording", done: "stopped recording", failed: "Could not stop recording." },
  restore: { title: "Restore experiment", confirm: "Restore this experiment to Home.", button: "Restore", done: "restored", failed: "Could not restore the experiment." },
} as const;

export function ExperimentArchiveReview({
  projectId,
  experiment,
  onClose,
  onArchived,
  action = "archive",
  record,
}: ExperimentArchiveReviewProps) {
  const text = words[action];
  const [review, setReview] = useState<Review | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [archiving, setArchiving] = useState(false);
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void (action === "stop"
      // Stopping recording changes no watering and sends nothing to the controller, so there is nothing to check first.
      ? Promise.resolve<Review>({ experiment_id: record?.id ?? "", experiment_slug: experiment, experiment_name: record?.name ?? experiment, review_token: "",
        can_archive: Boolean(record?.id), reason: "Recording ends now and cannot be resumed. The pots stay reserved until the experiment is completed." })
      : action === "complete" || action === "restore"
      ? preflightExperimentLifecycle(projectId, experiment, action).then((result): Review => ({ ...result, can_archive: result.can_apply }))
      : preflightExperimentArchive(projectId, experiment))
      .then((result) => {
        if (active) setReview(result);
      })
      .catch((nextError) => {
        if (active) {
          setError(
            nextError instanceof Error
              ? nextError.message
              : "Could not review the experiment.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [action, experiment, projectId, record?.id, record?.name]);

  const removeExperiment = async () => {
    if (!review || !review.can_archive || !confirmed) return;
    setArchiving(true);
    setError(null);
    try {
      const approved = { projectId, experiment: review.experiment_slug, experimentId: review.experiment_id, reviewToken: review.review_token };
      if (action === "stop") await setExperimentRecording(projectId, review.experiment_id, "stop");
      else if (action === "complete" || action === "restore") await applyExperimentLifecycle({ ...approved, lifecycleAction: action });
      else await archiveExperiment(approved);
      setArchived(true);
      await onArchived();
    } catch (nextError) {
      setError(
        nextError instanceof Error ? nextError.message : text.failed,
      );
    } finally {
      setArchiving(false);
    }
  };

  return (
    <section className="portal-inline-settings experiment-archive-review">
      <header>
        <h2>{text.title}</h2>
        <button type="button" onClick={onClose} aria-label="Close">
          <X size={17} />
        </button>
      </header>
      <div className="experiment-archive-body">
        {loading ? (
          <div className="experiment-archive-loading">
            <Loader2 className="chart-loading-spinner" size={18} />
            Checking the experiment
          </div>
        ) : archived && review ? (
          <div className="experiment-archive-complete">
            <span><Check size={18} /></span>
            <div>
              <strong>{review.experiment_name} {text.done}</strong>
              <p>Its readings and history remain saved.</p>
            </div>
            <button type="button" className="settings-secondary-button" onClick={onClose}>
              Done
            </button>
          </div>
        ) : review ? (
          <>
            <div className="experiment-archive-summary">
              <span><Archive size={18} /></span>
              <div>
                <strong>{review.experiment_name}</strong>
                <p>{review.reason}</p>
              </div>
            </div>
            {!review.can_archive ? (
              <div className="settings-callout is-error">
                <AlertTriangle size={17} />
                <p>No change was made.</p>
              </div>
            ) : (
              <>
                <label className="settings-assistant-confirm">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  {text.confirm}
                </label>
                <button
                  type="button"
                  className="settings-primary-button"
                  onClick={() => void removeExperiment()}
                  disabled={!confirmed || archiving}
                >
                  {archiving
                    ? <Loader2 className="chart-loading-spinner" size={15} />
                    : action === "complete" ? <Check size={15} /> : <Archive size={15} />}
                  {text.button}
                </button>
              </>
            )}
          </>
        ) : null}
        {error ? <p className="settings-error-line" role="alert">{error}</p> : null}
      </div>
    </section>
  );
}
