import { useEffect, useRef, useState } from "react";
import { applyExperimentWatering, reviewExperimentWatering, type WateringAction, type WateringReview } from "../experimentClient";
import { wateringFacts } from "../experimentState";

const titles: Record<WateringAction, string> = {
  start_watering: "Start automatic watering", stop_watering: "Stop automatic watering", pause: "Pause", resume: "Resume", stop: "Stop",
};
const sensorLabels = { matched: "Matched", by_order: "By order", not_recorded: "Not recorded" } as const;
const percent = (value: number | null) => value == null ? "—" : `${value}%`;

/**
 * Review, then apply, one watering change: Start or Stop automatic watering, Pause, Resume or Stop.
 * Every pot is listed with its target and how its sensor was assigned. Nothing changes until it is confirmed.
 */
export function WateringReviewDialog({ projectId, experimentId, action, settings = false, onClose, onApplied }: {
  projectId: string; experimentId: string; action: WateringAction; /** Opened on an experiment that is already watering, to change its targets or pulse. */ settings?: boolean;
  onClose: () => void; onApplied: () => Promise<void> | void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState<WateringReview | null>(null);
  const [targets, setTargets] = useState<Record<string, string> | null>(null);
  // Seconds each watering opens the valve, for every pot that waters. Empty leaves each pot's own.
  const [pulse, setPulse] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const request = useRef(0);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => previous?.focus();
  }, []);
  const chosen = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).map(([name, value]) => {
    const target = value.trim() === "" ? null : Number(value);
    return [name, target != null && Number.isFinite(target) ? target : null];
  }));
  const seconds = (value: string | null) => {
    const number = value == null || value.trim() === "" ? Number.NaN : Number(value);
    return action === "start_watering" && Number.isFinite(number) ? number : undefined;
  };
  const load = (values: Record<string, string> | null, pulseValue: string | null = pulse) => {
    const turn = ++request.current;
    setChecking(true); setProblem(null);
    void reviewExperimentWatering(projectId, experimentId, action, action === "start_watering" && values ? chosen(values) : undefined, seconds(pulseValue))
      .then(next => {
        if (turn !== request.current) return;
        setReview(next);
        // The first answer fills the pulse when every pot shares one.
        setPulse(current => {
          if (current != null) return current;
          const lengths = [...new Set(next.pots.filter(pot => pot.valve_open_seconds != null).map(pot => pot.valve_open_seconds))];
          return lengths.length === 1 ? String(lengths[0]) : "";
        });
        // The first answer fills the targets from the experiment's own plan.
        setTargets(current => current ?? Object.fromEntries(next.pots.map(pot => [pot.pairing_name, pot.planned_target == null ? "" : String(pot.planned_target)])));
      })
      .catch(reason => { if (turn === request.current) setProblem(reason instanceof Error ? reason.message : "Could not review the change."); })
      .finally(() => { if (turn === request.current) setChecking(false); });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one review per opened dialog; edits ask again themselves.
  useEffect(() => { load(null); }, [projectId, experimentId, action]);
  const setTarget = (names: readonly string[], value: string) => {
    const next = { ...(targets ?? {}) };
    for (const name of names) next[name] = value;
    setTargets(next);
    load(next);
  };
  const apply = async () => {
    if (!review?.can_apply || saving || checking) return;
    setSaving(true); setProblem(null);
    try {
      await applyExperimentWatering({ projectId, experimentId, action, reviewToken: review.review_token,
        targets: action === "start_watering" && targets ? chosen(targets) : undefined, pulseSeconds: seconds(pulse) });
      await onApplied();
      onClose();
    } catch (reason) {
      setProblem(reason instanceof Error ? reason.message : "Not applied.");
      setSaving(false);
    }
  };
  const starting = action === "start_watering";
  const unmatched = review?.pots.filter(pot => pot.sensor !== "matched") ?? [];
  const title = settings && starting ? "Watering settings" : titles[action];
  return <dialog ref={dialog} className="px-archive-dialog px-confirm-dialog px-watering-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <form method="dialog" onSubmit={event => { event.preventDefault(); void apply(); }}>
      <h2>{title}</h2>
      {review ? <>
        <p className="px-confirm-name">{review.experiment_name}</p>
        <ul className="px-fact-list" aria-label="What changes">{wateringFacts(review).map(fact => <li key={fact}>{fact}</li>)}</ul>
        {starting && unmatched.length ? <p className="px-notice" role="status"><span>
          {unmatched.length} {unmatched.length === 1 ? "sensor" : "sensors"} not matched by a measured response
        </span></p> : null}
        {starting && targets ? <label className="px-watering-all">Target for all pots, % VWC
          <input type="number" min={0} max={80} step="any" inputMode="decimal" aria-label="Target for all pots"
            onBlur={event => { if (event.target.value.trim() !== "") setTarget(review.pots.map(pot => pot.pairing_name), event.target.value); }}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); (event.target as HTMLInputElement).blur(); } }} />
        </label> : null}
        {starting && pulse != null ? <label className="px-watering-all">Pulse, seconds
          <input type="number" min={1} max={120} step={0.5} inputMode="decimal" aria-label="Pulse, seconds" value={pulse}
            onChange={event => setPulse(event.target.value)}
            onBlur={event => { if (seconds(event.target.value) !== undefined) load(targets, event.target.value); }}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); (event.target as HTMLInputElement).blur(); } }} />
        </label> : null}
        <div className="px-table-wrap"><table className="px-table px-watering-table">
          <thead><tr><th>Pot</th><th>Now</th><th>{starting ? "Target, % VWC" : "After"}</th><th>Valve</th><th>Sensor</th></tr></thead>
          <tbody>{review.pots.map(pot => <tr key={pot.pairing_name}>
            <td className="px-num">{pot.pot_number}</td>
            <td>{pot.watering_before ? percent(pot.target_before) : "Off"}</td>
            <td>{starting && targets ? <input type="number" min={0} max={80} step="any" inputMode="decimal" aria-label={`Target for pot ${pot.pot_number}`}
                value={targets[pot.pairing_name] ?? ""} onChange={event => setTargets({ ...targets, [pot.pairing_name]: event.target.value })}
                onBlur={event => { if ((event.target.value.trim() === "" ? null : Number(event.target.value)) !== (pot.watering_after ? pot.target_after : null)) load({ ...targets, [pot.pairing_name]: event.target.value }); }}
                onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); (event.target as HTMLInputElement).blur(); } }} />
              : pot.watering_after ? percent(pot.target_after) : "Off"}</td>
            <td className="px-num">{pot.valve_open_seconds == null ? "—" : `${pot.valve_open_seconds} s`}</td>
            <td>{pot.sensor === "matched" ? sensorLabels.matched : <b>{sensorLabels[pot.sensor]}</b>}</td>
          </tr>)}</tbody>
        </table></div>
        {!review.can_apply && review.reason && !(settings && review.reason === "Watering already on") ? <p className="px-notice is-bad" role="alert"><span>{review.reason}</span></p> : null}
      </> : checking ? <p className="px-notice" role="status"><span>Checking…</span></p> : null}
      {problem ? <p className="px-notice is-bad" role="alert"><span>{problem}</span></p> : null}
      <div className="px-confirm-actions">
        <button type="button" className="px-button is-small" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" className="px-button is-small is-primary" disabled={!review?.can_apply || saving || checking} aria-busy={saving || checking}>
          {saving ? "Applying…" : checking && review ? "Checking…" : settings && starting ? "Apply" : titles[action]}
        </button>
      </div>
    </form>
  </dialog>;
}
