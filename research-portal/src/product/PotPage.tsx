import { vwcText } from "../readingQuality";
import { observedCadenceMs } from "../seriesStatistics";
import { useEffect, useMemo } from "react";
import { experimentIsCompleted, pairingTargetText } from "../experimentMeasurement";
import { isObservationOnlyExperiment } from "../experimentRegistry";
import { formatMeasurementTime, measurementFreshness } from "../measurementFreshness";
import { setPortalQuery, usePortalQueryValue } from "../portalRoute";
import type { PotMatch } from "../potIdentity";
import { decimateForDisplay } from "../seriesStatistics";
import { colorForPotNumber } from "../potColors";
import { pairingWateringDisabled } from "../targetPresentation";
import type { SensorReading } from "../types";
import { availableMeasures, measures, potTraces, type Measure } from "../waterline";
import { PortalLink } from "./PortalLink";
import { TimeSeriesChart } from "./TimeSeriesChart";
import { formatMeasureValue } from "../measurementPresentation";
import { vwcQuality } from "../readingQuality";
import "./product.css";

const hour = 3_600_000;

export function potReadingSentence(input: {
  potNumber: number;
  value: number | null;
  measuredAt: number | null;
  freshnessState: string;
  freshnessDetail: string;
  target: string | null;
}) {
  if (input.value == null || input.measuredAt == null) return `Pot ${input.potNumber} has no reading in the loaded window.`;
  if (vwcQuality(input.value)) return `Pot ${input.potNumber}: invalid VWC reading ${vwcText(input.value)}%. ${vwcQuality(input.value)}.${input.target ? ` ${input.target}.` : ""}`;
  const reading = `${vwcText(input.value)}% VWC at ${formatMeasurementTime(input.measuredAt)}`;
  const state = input.freshnessState === "current" ? "current" : input.freshnessDetail.replace(/\.$/, "").toLowerCase();
  return `Pot ${input.potNumber}: ${reading} (${state}).${input.target ? ` ${input.target}.` : ""}`;
}

export function PotPage({
  match,
  readings,
  nowMs,
  asOfMs,
  loadedWindowMs,
  backTo,
  record,
  targetLabel,
}: {
  match: PotMatch;
  /** Readings for this pot (any experiment). */
  readings: readonly SensorReading[];
  nowMs: number;
  asOfMs: number | null;
  loadedWindowMs: number;
  backTo: { label: string; route: Parameters<typeof PortalLink>[0]["to"]; extra?: Record<string, string | null> };
  /** Replaces the watering line on a system whose controller state is not known to the portal. */
  targetLabel?: string;
  /** Given for a completed experiment: the readings are that experiment's record, over its own dates, not the last few days. */
  record?: { startMs: number | null; endMs: number | null; loading: boolean };
}) {
  const { pairing, current: experiment, assignment } = match;
  const measureParam = usePortalQueryValue("measure") as Measure | null;
  const available = useMemo(() => availableMeasures(readings), [readings]);
  const measure: Measure = measureParam && available.includes(measureParam) ? measureParam : available[0] ?? "vwc";
  const trace = useMemo(() => potTraces(readings, [pairing], measure).get(pairing.name), [measure, pairing, readings]);
  const vwcTrace = useMemo(() => potTraces(readings, [pairing], "vwc").get(pairing.name), [pairing, readings]);
  // A completed experiment is drawn over its own span: its recorded dates where it has them, otherwise its first and last reading.
  const recorded = useMemo(() => {
    if (!record) return null;
    const times = readings.map(reading => Date.parse(reading.device_recorded_at)).filter(Number.isFinite);
    const first = times.length ? Math.min(...times) : null, last = times.length ? Math.max(...times) : null;
    const startMs = record.startMs != null && Number.isFinite(record.startMs) ? record.startMs : first;
    const endMs = record.endMs != null && Number.isFinite(record.endMs) ? record.endMs : last;
    return startMs != null && endMs != null && endMs > startMs ? { startMs, endMs } : null;
  }, [record, readings]);
  const window = recorded ?? { startMs: nowMs - loadedWindowMs, endMs: nowMs };
  const span = recorded ? `${formatMeasurementTime(recorded.startMs)} to ${formatMeasurementTime(recorded.endMs)}` : `Last ${Math.round(loadedWindowMs / hour)} hours`;
  const measuredInterval = useMemo(() => observedCadenceMs(vwcTrace?.points.slice(-25) ?? []), [vwcTrace]);
  const latestVwc = vwcTrace?.points.length ? vwcTrace.points[vwcTrace.points.length - 1] : null;
  const latestReading = readings.slice().sort((a, b) => Date.parse(b.device_recorded_at) - Date.parse(a.device_recorded_at))[0] ?? null;
  const quality = vwcQuality(latestReading?.calibrated_value);
  const completed = experiment ? experimentIsCompleted(experiment, nowMs) : false;
  const freshness = measurementFreshness({
    measuredAt: latestVwc?.timestampMs,
    expectedIntervalMs: pairing.measurement_interval_ms,
    completed,
    nowMs: asOfMs ?? nowMs,
  });
  const sensingPlan = experiment ? isObservationOnlyExperiment(experiment) : false;
  const disabled = pairingWateringDisabled(pairing);
  const plan = assignment?.target_vwc_percent ?? null;
  const targetText = targetLabel ?? (completed
    ? `Experiment complete${plan != null ? ` · recorded target ${plan}% VWC` : ""}`
    : disabled
      ? `Watering off${plan != null ? ` · plan target ${plan}% VWC` : ""}`
      : `${experiment ? pairingTargetText(pairing, experiment) : `Controller target ${pairing.wtc_percent_limit}% VWC`}${!sensingPlan && plan != null && Math.abs(plan - pairing.wtc_percent_limit) > 0.001 ? ` · plan ${plan}%` : ""}`);
  const info = measures[measure];
  const points = (trace?.points ?? []).filter((point) => point.timestampMs >= window.startMs && (!recorded || point.timestampMs <= window.endMs));
  const values = points.map((point) => point.value);
  const showTarget = measure === "vwc" && !disabled && !completed && targetLabel == null;
  const lo = Math.min(...values, ...(showTarget ? [pairing.wtc_percent_limit] : []));
  const hi = Math.max(...values, ...(showTarget ? [pairing.wtc_percent_limit] : []));
  const yDomain: [number, number] = Number.isFinite(lo) && Number.isFinite(hi)
    ? [Math.floor(lo - Math.max(1, (hi - lo) * 0.1)), Math.ceil(hi + Math.max(1, (hi - lo) * 0.1))]
    : [0, 50];
  const segments = decimateForDisplay(points, { startMs: window.startMs, endMs: window.endMs, buckets: 600, gapMs: trace?.gapMs ?? 30 * 60_000 });
  useEffect(() => { const previous = document.title; document.title = `Pot ${pairing.pot_number}${experiment ? ` · ${experiment.name}` : ""} · ExactH2O`; return () => { document.title = previous; }; }, [pairing.pot_number, experiment]);

  return (
    <section className="px-page is-wide px-pot-page" aria-label={`Pot ${pairing.pot_number}`}>
      <PortalLink className="px-crumb" to={backTo.route} extra={backTo.extra}>← {backTo.label}</PortalLink>
      <h1 className="px-title">Pot {pairing.pot_number}</h1>
      <div className="px-pot-grid is-reading-only">
        <div style={{ display: "grid", gap: 14, minWidth: 0 }}>
          <div className={`px-card px-reading ${latestVwc && freshness.state !== "stale" && freshness.state !== "unknown" ? "" : "is-silent"}`}>
            {/* Said once: the line under the reading already gives the interval when the two agree. */}
            {measuredInterval != null && !freshness.detail.includes(`expected every ${Number((measuredInterval / 60000).toFixed(1))} min`) && <span>Median interval {Number((measuredInterval / 60000).toFixed(1))} min</span>}
            {record ? (latestVwc ? <strong>{vwcText(latestVwc.value)}<small>% VWC</small></strong>
              : <strong>{record.loading ? "Loading…" : "No reading recorded"}</strong>)
            : quality ? <strong>Invalid VWC reading</strong> : latestVwc ? (
              freshness.state === "stale" ? (
                <strong>No current reading</strong>
              ) : (
                <strong>{vwcText(latestVwc.value)}<small>% VWC</small></strong>
              )
            ) : <strong>No reading in {Math.round(loadedWindowMs / hour)} h</strong>}
            <span className="px-muted">
              {record ? (latestVwc ? `Last recorded ${formatMeasurementTime(latestVwc.timestampMs)}` : "")
                : latestVwc ? `Measured ${formatMeasurementTime(latestVwc.timestampMs)} · ${freshness.detail}` : ""}
            </span>
            {!record && latestVwc && freshness.state === "stale" ? (
              <span className="px-muted">Last value {vwcText(latestVwc.value)}% VWC · not current</span>
            ) : null}
            <span>{targetText}</span>
            {quality ? <span className="px-quality-link">Reported {latestReading ? vwcText(latestReading.calibrated_value) : "—"}% VWC · {quality} · review raw signal and calibration</span> : null}
          </div>

          <div className="px-card" style={{ padding: "12px 14px", display: "grid", gap: 10 }}>
            <div className="px-toolbar">
              <h2 className="px-section-label">{span}</h2>
              <span className="px-spacer" />
              {available.length > 1 ? (
                <div className="px-segmented" role="group" aria-label="Measure">
                  {available.map((item) => (
                    <button key={item} type="button" aria-pressed={item === measure} onClick={() => setPortalQuery({ measure: item === "vwc" ? null : item })}>{measures[item].label}</button>
                  ))}
                </div>
              ) : null}
            </div>
            <TimeSeriesChart
              lines={[{ id: pairing.name, label: `Pot ${pairing.pot_number}`, color: colorForPotNumber(pairing.pot_number), width: 1.8, segments }]}
              targets={showTarget ? [{ value: pairing.wtc_percent_limit, label: `Target ${pairing.wtc_percent_limit}%`, color: "#0e1a14" }] : []}
              domain={window}
              yDomain={yDomain}
              height={300}
              responsive
              ariaLabel={`Pot ${pairing.pot_number} ${info.label}, ${recorded ? span : `last ${Math.round(loadedWindowMs / hour)} hours`}.`}
              description={potReadingSentence({
                potNumber: pairing.pot_number,
                value: latestVwc?.value ?? null,
                measuredAt: latestVwc?.timestampMs ?? null,
                freshnessState: freshness.state,
                freshnessDetail: freshness.detail,
                target: targetText,
              })}
              readout={(t) => {
                if (!points.length) return null;
                let best = points[0];
                for (const point of points) if (Math.abs(point.timestampMs - t) < Math.abs(best.timestampMs - t)) best = point;
                if (Math.abs(best.timestampMs - t) > (trace?.gapMs ?? 30 * 60_000)) return { title: formatMeasurementTime(t) ?? "", rows: [{ label: "Reading", value: "none here" }] };
                return { title: formatMeasurementTime(best.timestampMs) ?? "", rows: [{ label: info.label, value: `${formatMeasureValue(best.value, measure)}${measure === "vwc" ? " VWC" : ""}` }] };
              }}
            />
          </div>
        </div>


      </div>
    </section>
  );
}
