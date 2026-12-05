import { vwcText } from "../readingQuality";
import { type PortalExperiment } from "../experimentRegistry";
import { validCadenceMs } from "../measurementFreshness";
import { colorForPairing, metricValue, plantGroupForPairing, treatmentForPairing } from "../portalPresentation";
import { type ChartPoint, type ChartSeries } from "../portalTypes";
import { prepareSeries } from "../seriesStatistics";
import { type PairingRow, type SensorReading } from "../types";

/**
 * One series per pot holding every valid reading at full resolution.
 * Drawing reduces points separately (see decimateForDisplay); statistics and
 * exports never see a display-reduced series.
 */
export function chartSeries(
  pairings: PairingRow[],
  readings: SensorReading[],
  experiment?: PortalExperiment | null,
): ChartSeries[] {
  const grouped = new Map<string, Array<ChartPoint>>();
  const invalid = new Map<string, number>();

  for (const reading of readings) {
    if (!reading.pairing_name) continue;
    const value = metricValue(reading);
    const timestampMs = Date.parse(reading.device_recorded_at);
    if (value == null || !Number.isFinite(timestampMs)) {
      invalid.set(reading.pairing_name, (invalid.get(reading.pairing_name) ?? 0) + 1);
      continue;
    }
    const points = grouped.get(reading.pairing_name) ?? [];
    points.push({ timestampMs, value, reading });
    grouped.set(reading.pairing_name, points);
  }

  return pairings.map((pairing) => {
    const prepared = prepareSeries(grouped.get(pairing.name) ?? []);
    return {
      name: pairing.name,
      kind: "pot",
      zone: pairing.zone,
      potNumber: pairing.pot_number,
      treatment: treatmentForPairing(pairing, experiment),
      plantGroup: plantGroupForPairing(pairing, experiment),
      color: colorForPairing(pairing),
      points: prepared.points,
      rawPointCount: prepared.points.length,
      expectedIntervalMs: validCadenceMs(pairing.measurement_interval_ms),
      invalidCount: (invalid.get(pairing.name) ?? 0) + prepared.invalidCount,
      duplicateCount: prepared.duplicateCount,
      conflictingDuplicateCount: prepared.conflictingDuplicateCount,
    };
  });
}

export function latestPoint(series?: ChartSeries | null) {
  return series?.points.length ? series.points[series.points.length - 1] : null;
}

/** "31.2%" for a measured value; an em dash, never zero, when there is no reading. */
export function formatVwcReading(value: number | null | undefined, digits = 1) {
  return value == null || !Number.isFinite(value) ? "—" : `${vwcText(value, digits)}%`;
}

/** Spoken form for labels: "31.2 percent VWC" or "no reading". */
export function describeVwcReading(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "no reading" : `${vwcText(value)} percent VWC`;
}
