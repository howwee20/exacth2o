import { calibrationReference } from "./calibrationReference";
import { type Treatment } from "./experimentPresentation";
import { isObservationOnlyExperiment, type PortalExperiment } from "./experimentRegistry";
import { type Freshness, measurementFreshness } from "./measurementFreshness";
import { formatVwc, pairingWateringDisabled } from "./targetPresentation";
import { type ChartTargetLine } from "./portalTypes";
import { type PairingRow, type SensorReading } from "./types";

export function experimentIsCompleted(experiment: Pick<PortalExperiment, "status" | "endedAt">, nowMs = Date.now()) {
  if (experiment.status === "completed" || experiment.status === "archived") return true;
  const ended = experiment.endedAt ? Date.parse(experiment.endedAt) : Number.NaN;
  return Number.isFinite(ended) && ended <= nowMs;
}

/** Active experiments lead; completed records sort naturally by name so numbered runs stay together. */
export function orderHomeExperiments(experiments: readonly PortalExperiment[], nowMs = Date.now()) {
  return experiments.slice().sort((a, b) => {
    const aCompleted = experimentIsCompleted(a, nowMs);
    const bCompleted = experimentIsCompleted(b, nowMs);
    if (aCompleted !== bCompleted) return Number(aCompleted) - Number(bCompleted);
    return aCompleted ? a.name.localeCompare(b.name, "en", { numeric: true }) : 0;
  });
}

/** Newest measurement time (ms) per pot, keyed by pairing name. */
export function latestMeasurementByPot(readings: readonly Pick<SensorReading, "pairing_name" | "device_recorded_at">[]) {
  const latest = new Map<string, number>();
  for (const reading of readings) {
    const at = Date.parse(reading.device_recorded_at);
    if (!Number.isFinite(at)) continue;
    if (at > (latest.get(reading.pairing_name) ?? -Infinity)) latest.set(reading.pairing_name, at);
  }
  return latest;
}

/** How many pots have a current reading, each judged against its own configured cadence. */
export function reportingCoverage(
  pairings: readonly Pick<PairingRow, "name" | "measurement_interval_ms">[],
  latestByPot: ReadonlyMap<string, number>,
  nowMs = Date.now(),
) {
  let reporting = 0;
  for (const pairing of pairings) {
    const freshness = measurementFreshness({
      measuredAt: latestByPot.get(pairing.name),
      expectedIntervalMs: pairing.measurement_interval_ms,
      nowMs,
    });
    if (freshness.state === "current") reporting += 1;
  }
  return { reporting, total: pairings.length };
}

/**
 * An experiment's freshness comes from its newest reading; one live pot must not make the rest
 * look current. When only some pots are reporting, the state is "partial" and says how many.
 */
export function withReportingCoverage(freshness: Freshness, coverage: { reporting: number; total: number }): Freshness {
  if (freshness.state !== "current" || coverage.total === 0 || coverage.reporting >= coverage.total) return freshness;
  return {
    ...freshness,
    state: "partial",
    tone: "warning",
    label: `${coverage.reporting} of ${coverage.total} reporting`,
    detail: `${coverage.reporting} of ${coverage.total} pots have a current reading. ${freshness.detail}`,
  };
}

function distinctTargets(pairings: readonly PairingRow[]) {
  return Array.from(new Set(
    pairings
      .filter((pairing) => !pairingWateringDisabled(pairing))
      .map((pairing) => pairing.wtc_percent_limit),
  )).sort((a, b) => a - b);
}

const treatmentTone: Record<Treatment, ChartTargetLine["tone"]> = {
  control: "control",
  drought: "drought",
  unknown: "neutral",
};

/**
 * Plot applied irrigation targets by treatment and saved calibration references by value.
 */
export function targetLinesForPairings(
  pairings: readonly PairingRow[],
  treatmentOf: (pairing: PairingRow) => Treatment,
  experiment: Pick<PortalExperiment, "status" | "wateringState" | "mode" | "endedAt" | "assignments">,
): ChartTargetLine[] {
  if (experimentIsCompleted(experiment)) return [];
  const byTreatment = new Map<Treatment, PairingRow[]>();
  for (const pairing of pairings) {
    const treatment = treatmentOf(pairing);
    byTreatment.set(treatment, [...(byTreatment.get(treatment) ?? []), pairing]);
  }
  const planNote = isObservationOnlyExperiment(experiment as PortalExperiment) ? " · plan sensing only" : "";
  const named = byTreatment.size > 1;
  const lines: ChartTargetLine[] = [];
  const references = new Set<number>();
  for (const pairing of pairings) {
    const value = calibrationReference(experiment, pairing);
    if (value != null) references.add(value);
  }
  for (const [treatment, group] of byTreatment) {
    const targets = distinctTargets(group);
    if (targets.length !== 1 || group.some(pairingWateringDisabled)) continue;
    const value = targets[0];
    // The portal knows each pot's current target, not its history, so lines say "current".
    const prefix = named && treatment !== "unknown" ? `Current ${treatment === "control" ? "control" : "drought"} target` : "Current target";
    lines.push({ value, label: `${prefix} ${formatVwc(value)?.replace(" VWC", "")}${planNote}`, tone: treatmentTone[treatment] });
  }
  // Two treatments with the same target share one line.
  if (lines.length === 2 && lines[0].value === lines[1].value) {
    lines.splice(0, 2, { value: lines[0].value, label: `Current target ${formatVwc(lines[0].value)?.replace(" VWC", "")}${planNote}`, tone: "neutral" });
  }
  for (const value of references) lines.push({ value, label: `${formatVwc(value)} reference`, tone: "neutral" });
  return lines;
}

/** Tooltip text for one pot's target. */
export function pairingTargetText(pairing: PairingRow | undefined, experiment: Pick<PortalExperiment, "status" | "wateringState" | "mode" | "endedAt" | "assignments">) {
  if (!pairing) return null;
  const reference = calibrationReference(experiment, pairing);
  if (reference != null) return `${formatVwc(reference)} reference · Watering off`;
  if (pairingWateringDisabled(pairing)) return "Watering disabled";
  if (isObservationOnlyExperiment(experiment as PortalExperiment)) return `Controller target ${formatVwc(pairing.wtc_percent_limit)} · plan sensing only`;
  return `Target ${formatVwc(pairing.wtc_percent_limit)}`;
}
