import { useEffect, useState } from "react";
import { healthDateWithAge } from "../healthValues";
import { supabase } from "../supabase";

/** One row of fleet_status(): a machine and the shared settings where it differs from Rhee. */
export type FleetRow = { label: string; project_id: string; device_id: string; release: string | null; reported_at: string | null; differences: string[] | null };

const settingName: Record<string, string> = { pulse_seconds: "Pulse", single_pulse_seconds: "Single pulse", default_curve: "Curve", release: "Version" };

export const matchText = (differences: string[] | null) =>
  differences?.length ? differences.map(key => settingName[key] ?? key).join(", ") : "Yes";

export function FleetTable({ rows }: { rows: readonly FleetRow[] }) {
  return <div className="px-table-wrap px-quiet-table"><table className="px-table">
    <thead><tr><th>Machine</th><th>Version</th><th>Last report</th><th>Match</th></tr></thead>
    <tbody>{rows.map(row => <tr key={`${row.project_id}/${row.device_id}`}>
      <td>{row.label}</td>
      <td className="px-num">{row.release?.replace(/^exacth2o-control-executor\//, "") ?? "None"}</td>
      <td className="px-num">{row.reported_at ? healthDateWithAge(row.reported_at) : "Never"}</td>
      <td>{matchText(row.differences)}</td>
    </tr>)}</tbody>
  </table></div>;
}

/** System administrators only: every machine next to Rhee. Hidden from anyone the database refuses. */
export function FleetStatus() {
  const [rows, setRows] = useState<FleetRow[] | null>(null);
  const [state, setState] = useState<"loading" | "hidden" | "failed" | "ready">("loading");
  useEffect(() => {
    let active = true;
    void Promise.resolve(supabase.rpc("fleet_status")).then(({ data, error }) => {
      if (!active) return;
      if (error) { setState(error.code === "42501" ? "hidden" : "failed"); return; }
      setRows((Array.isArray(data) ? data : []) as FleetRow[]);
      setState("ready");
    }, () => { if (active) setState("failed"); });
    return () => { active = false; };
  }, []);
  if (state === "hidden") return null;
  return <section aria-label="Versions">
    <h2 className="px-section-label">Versions</h2>
    {state === "ready" && rows ? <FleetTable rows={rows} /> : <p className="px-muted">{state === "failed" ? "Not loaded" : "Loading…"}</p>}
  </section>;
}
