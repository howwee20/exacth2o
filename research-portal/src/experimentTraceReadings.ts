import { readingsForExperiment, type PortalExperiment } from "./experimentRegistry";
import { isIgnoredDiagnosticReading } from "./portalData";
import { dedupeReadingsForExport } from "./readingsExport";
import { recordedOnly } from "./recording";
import type { SensorReading } from "./types";

/** Keep original readings across the full experiment; the rolling live cache has a separate limit. */
export function experimentTraceReadings(history: readonly SensorReading[], live: readonly SensorReading[], experiment: PortalExperiment) {
  // Readings taken while the experiment's recording was paused, or after it stopped, are not part of its record.
  return recordedOnly(dedupeReadingsForExport(readingsForExperiment(
    [...history, ...live].filter((reading) => !isIgnoredDiagnosticReading(reading)), experiment,
  )), experiment);
}
