import { fixed } from "../countText";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { formatMeasurementTime } from "../measurementFreshness";
import { controllerLibrary, equation, isWorksheet, sameCurve, sampleMean } from "../benchCalibration/model";
import type { Worksheet } from "../benchCalibration/model";
import type { PortalExperiment } from "../experimentRegistry";
import type { DeviceConfigState } from "../portalTypes";
import { supabase } from "../supabase";
import type { PairingRow } from "../types";
import { soilCurveUse } from "./soilCurveUse";

type SavedCurve = { name: string; coefficients: number[]; worksheet: Worksheet };
type Library = { key: string; curves: SavedCurve[]; error?: string };

export function ExperimentSoilCalibration({ experiment, projectId, deviceId, config, pairings }: {
  experiment: PortalExperiment; projectId: string; deviceId?: string;
  config: DeviceConfigState | null; pairings: PairingRow[];
}) {
  const [library, setLibrary] = useState<Library | null>(null);
  const scope = JSON.stringify([projectId, deviceId]);
  useEffect(() => {
    if (!deviceId) return;
    let active = true;
    async function load() {
      try {
        const { data, error } = await supabase.from("soil_bench_calibrations")
          .select("name,coefficients,worksheet").eq("project_id", projectId).eq("device_id", deviceId);
        if (error) throw error;
        const rows = data ?? [];
        const curves = rows.filter(row => isWorksheet(row.worksheet) && Array.isArray(row.coefficients) && row.coefficients.length && row.coefficients.every(Number.isFinite)) as SavedCurve[];
        if (active) setLibrary({ key: scope, curves, error: curves.length < rows.length ? "Some worksheet records could not be read." : undefined });
      } catch {
        if (active) setLibrary({ key: scope, curves: [], error: "The worksheet library could not be loaded." });
      }
    }
    void load();
    return () => { active = false; };
  }, [deviceId, projectId, scope]);

  const installed = useMemo(() => controllerLibrary(config?.calibrations ?? []), [config]);
  const assignments = experiment.assignments ?? [];
  const setup = experiment.currentSpec?.bench_calibration_name;
  const names = new Set(experiment.pairingNames);
  const curves = soilCurveUse(setup, assignments, pairings, names);
  const current = library?.key === scope ? library : null;
  const row = (label: string, value: ReactNode) => <div className="px-soil-row"><span>{label}</span><strong>{value}</strong></div>;
  const reported = config ? formatMeasurementTime(config.observed_at) : null;
  return <section className="settings-card px-soil-summary" aria-label="Experiment soil calibration">
    {!curves.size && <p className="settings-muted">No curve</p>}
    {[...curves].map(([name, counts]) => {
      const saved = current?.curves.find(curve => curve.name === name);
      const coefficients = installed.get(name);
      const conflicting = saved && coefficients && !sameCurve(saved.coefficients, coefficients);
      const total = names.size;
      const of = (count: number) => `${count} of ${total}`;
      const list = (pots: readonly number[]) => pots.filter(pot => pot != null).join(", ") || (pots.length ? String(pots.length) : "None");
      // One line when the plan and the controller both hold every pot; otherwise each says how many it holds.
      const agreed = counts.planned.length === total && counts.reported.length === total;
      return <div className="px-soil-curve" key={name}>
        <div className="px-soil-rows">
          {row("Soil curve", name)}
          {agreed ? row("Pots", total) : <>{row("Plan", of(counts.planned.length))}{row("Controller", of(counts.reported.length))}</>}
          {reported ? row("Reported", reported) : null}
          {row("Worksheet", saved ? `${saved.worksheet.mode} fit` : !current ? "Loading…" : "None")}
        </div>
        {conflicting && <p role="status">Worksheet and controller equations differ</p>}
        <details><summary>Details</summary>
          <div className="px-soil-rows">
            {row("Plan pots", list(counts.planned))}
            {counts.snapshot.length > 0 && row(`At revision ${experiment.currentVersion ?? "unknown"}`, list(counts.snapshot))}
            {row("Controller pots", list(counts.reported))}
            {row("Equation", coefficients ? equation(coefficients) : "Not reported")}
          </div>
        </details>
        {saved && <details><summary>View worksheet</summary>
          <p>{equation(saved.coefficients)}</p>
          <table><thead><tr><th>Reference VWC</th>{saved.worksheet.probes.map(key => <th key={key}>{key}</th>)}<th>Mean raw signal</th></tr></thead>
            <tbody>{saved.worksheet.rows.map(row => <tr key={row.id}><td>{row.vwc || "—"}%</td>{saved.worksheet.probes.map(key => <td key={key}>{row.cells[key]?.value || "—"}</td>)}<td>{((mean) => mean == null ? "—" : fixed(mean, 2))(sampleMean(row, saved.worksheet.probes))}</td></tr>)}</tbody>
          </table>
        </details>}
      </div>;
    })}
    {current?.error && <p role="status">{current.error}</p>}
  </section>;
}
