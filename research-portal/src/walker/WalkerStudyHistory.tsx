import { useEffect, useState } from "react";
import { loadWalkerHistory } from "../walkerExperimentClient";
import type { WalkerPortalExperiment } from "../walkerExperiments";
import { formatMeasurementTime } from "../measurementFreshness";

export function WalkerStudyHistory({study}: {study:WalkerPortalExperiment}) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof loadWalkerHistory>> | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void loadWalkerHistory(study.id).then(data => { if (active) setRows(data); }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [study.id, study.plan_version]);
  return <section className="px-card"><h2>Experiment history</h2>
    {error ? <p role="alert">Could not load experiment history.</p> : !rows ? <p role="status">Loading history…</p> :
      <ol>{(rows.length ? rows : [{version:0, name:study.name, recorded_at:study.created_at, sensor_ids:study.sensor_ids, plan:null}]).map(r =>
        <li key={r.version}><strong>{r.name}</strong> · {r.sensor_ids.length} pots · {formatMeasurementTime(r.recorded_at)}
          {r.plan ? <p>Revision {r.version} · {r.plan.mode} · {Array.from(new Set(r.plan.assignments.map(a => [a.treatment,a.target_vwc_percent == null ? null : a.target_vwc_percent+"% VWC"].filter(Boolean).join(" ")))).filter(Boolean).join(" / ")}</p> : <p>Original sensor selection</p>}</li>)}</ol>}
  </section>;
}
