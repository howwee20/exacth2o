import { wateringOn } from "../../supabase/functions/_shared/watering-rule.mjs";
import { countText, fixed, plural } from "./countText";
import { defaultGrouping, experimentFactors, levelLabel, potGroups } from "./experimentFactors";
import { readingsForExperiment, timestampBelongsToExperiment, type PortalExperiment } from "./experimentRegistry";
import { stateLabels, studyState } from "./experimentState";
import { csvEscape, dedupeReadingsForExport, exportSourcePriority } from "./readingsExport";
import { isAcknowledgement, readingQualityNote, vwcQuality, vwcText } from "./readingQuality";
import type { RecordItem } from "./recordModel";
import { decimateForDisplay } from "./seriesStatistics";
import type { PairingRow, SensorReading } from "./types";
import { potTraces } from "./waterline";

export type ExperimentReportInput = {
  experiment: PortalExperiment;
  currentExperiment?: PortalExperiment;
  pairings: readonly PairingRow[];
  readings: readonly SensorReading[];
  events: readonly RecordItem[];
  problems: readonly string[];
  startMs: number;
  endMs: number;
  generatedAt: number;
  source: string;
  preserveRecordedLabels?: boolean;
  /** The system reports no controller watering state to the portal: "now" columns say so instead of guessing. */
  controllerUnavailable?: boolean;
};

export function reportReadings(input: Pick<ExperimentReportInput, "experiment" | "readings" | "startMs" | "endMs" | "preserveRecordedLabels">) {
  const eligible = input.preserveRecordedLabels
    ? input.readings.filter(row => input.experiment.pairingNames.includes(row.pairing_name) && timestampBelongsToExperiment(row.device_recorded_at, input.experiment))
    : readingsForExperiment([...input.readings], input.experiment);
  const rows = dedupeReadingsForExport(eligible.filter(reading => {
    const at = Date.parse(reading.device_recorded_at);
    return at >= input.startMs && at <= input.endMs;
  }));
  if (!input.preserveRecordedLabels) return rows;

  const current = new Set(input.experiment.assignments?.map(a => a.pairing_name));
  const seen = new Map<string, SensorReading>();
  for (const row of rows) {
    // A historical name can mirror the same physical sample. Preserve conflicting
    // values and measurements without a hardware identity as separate evidence.
    const key = row.sensor_key && row.device_recorded_at
      ? JSON.stringify([row.sensor_key, Date.parse(row.device_recorded_at), row.raw_value, row.calibrated_value, row.temperature, row.electrical_conductivity])
      : JSON.stringify([row.pairing_name, row.event_id, row.id]);
    const previous = seen.get(key);
    if (!previous) { seen.set(key, row); continue; }
    const rank = (sample: SensorReading) => (current.has(sample.pairing_name) ? 4 : 0) + exportSourcePriority(sample);
    const preferred = rank(row) > rank(previous) ? row : previous;
    const labels = new Set([previous.recorded_pairing_name ?? previous.pairing_name, ...(previous.also_recorded_as ?? []), row.recorded_pairing_name ?? row.pairing_name]);
    labels.delete(preferred.recorded_pairing_name ?? preferred.pairing_name);
    seen.set(key, { ...preferred, also_recorded_as: [...labels].sort() });
  }
  return [...seen.values()];
}

const html = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (character) => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[character]!));
const utc = (ms: number) => Number.isFinite(ms) ? new Date(ms).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC") : "Not recorded";
const cell = (value: unknown) => csvEscape(typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

/** Metadata is explicitly a plan snapshot, not an assertion about historical calibration. */
export function experimentReadingsCsv(input: ExperimentReportInput, readings = reportReadings(input)) {
  const assignments = new Map(input.experiment.assignments?.map((item) => [item.pairing_name, item]));
  const headers = ["experiment", "plan_snapshot_revision", "pairing_name", "crop_in_plan", "treatment_in_plan", "block_in_plan", "target_vwc_in_plan", "watering_enabled_in_plan", "watering_enabled_on_controller_now", "controller_target_vwc_now", "sensor_key", "device_recorded_at_utc", "server_received_at_utc", "calibrated_vwc_percent", "raw_sensor_output", "temperature_sensor_units", "electrical_conductivity_sensor_units", "quality_note", "event_id", "recorded_pairing_name", "also_recorded_as", "plan_calibration_name", "controller_calibration_name_now"];
  const rows = readings.map((reading) => {
    const plan = assignments.get(reading.pairing_name);
    const controller = input.pairings.find((pairing) => pairing.name === reading.pairing_name);
    const controllerWatering = controller && !input.controllerUnavailable ? wateringOn(controller) : null;
    return [input.experiment.name, input.experiment.currentVersion ?? "", reading.pairing_name, plan?.crop, plan?.treatment, plan?.block, plan?.target_vwc_percent, input.experiment.currentSpec?.assignments?.find((assignment) => assignment.pairing_name === reading.pairing_name)?.watering_enabled, controllerWatering, controllerWatering ? controller?.wtc_percent_limit : null, reading.sensor_key, reading.device_recorded_at, reading.server_received_at, reading.calibrated_value, reading.raw_value, reading.temperature, reading.electrical_conductivity, readingQualityNote(reading) ?? "", reading.event_id, reading.recorded_pairing_name ?? reading.pairing_name, reading.also_recorded_as?.join(" | "), input.experiment.currentSpec?.bench_calibration_name?.trim() || plan?.calibration_name_snapshot, controller?.calibration_name].map(cell).join(",");
  });
  return [headers.join(","), ...rows].join("\r\n");
}

function chart(input: ExperimentReportInput, readings: SensorReading[]) {
  const groups = potGroups(input.experiment, defaultGrouping(experimentFactors(input.experiment)));
  const traces = potTraces(readings, input.pairings, "vwc");
  const values = [...traces.values()].flatMap((trace) => trace.points.map((point) => point.value));
  if (!values.length) return '<p class="notice">No readings in this window</p>';
  const minimum = values.reduce((value, next) => Math.min(value, next), Infinity), maximum = values.reduce((value, next) => Math.max(value, next), -Infinity);
  const pad = Math.max(2, (maximum - minimum) * .12), low = minimum - pad, high = maximum + pad;
  const x = (at: number) => 54 + (at - input.startMs) / Math.max(1, input.endMs - input.startMs) * 850;
  const y = (value: number) => 242 - (value - low) / (high - low) * 220;
  const lines = groups.flatMap((group) => group.pairingNames.flatMap((name) => {
    const trace = traces.get(name); if (!trace) return [];
    return decimateForDisplay(trace.points, {startMs: input.startMs, endMs: input.endMs, buckets: 500, gapMs: trace.gapMs}).map((points) => `<polyline points="${points.map((point) => `${x(point.timestampMs).toFixed(2)},${y(point.value).toFixed(2)}`).join(" ")}" stroke="${group.pattern.color}" fill="none" stroke-width="1.5" opacity=".7"/>`);
  })).join("");
  const ticks = [0,.25,.5,.75,1].map((fraction) => { const value = low + (high-low)*fraction; return `<line x1="54" x2="904" y1="${y(value)}" y2="${y(value)}" stroke="#dbe3df"/><text x="46" y="${y(value)+4}" text-anchor="end">${fixed(value)}</text>`; }).join("");
  return `<svg viewBox="0 0 930 282" role="img" aria-label="Individual pot VWC readings in the reporting window"><text x="54" y="13">VWC %</text>${ticks}${lines}<text x="54" y="273">${html(utc(input.startMs))}</text><text x="904" y="273" text-anchor="end">${html(utc(input.endMs))}</text></svg><p class="legend">${groups.map((group) => `<span><i style="background:${group.pattern.color}"></i>${html(group.label)}</span>`).join(" ")}</p>`;
}

export function experimentBriefHtml(input: ExperimentReportInput, readings = reportReadings(input)) {
  const experiment = input.currentExperiment ?? input.experiment;
  const historicalNames = input.experiment.pairingNames.filter((name) => !experiment.pairingNames.includes(name));
  const pairs = new Map(input.pairings.map((pairing) => [pairing.name, pairing]));
  const traces = potTraces(readings, input.pairings, "vwc");
  // One short line per kind of flag. Out-of-range VWC is named; anything else points at the CSV column.
  const flagged = (rows: readonly SensorReading[], what: string) => {
    if (!rows.length) return "";
    const names = [...new Set(rows.map((reading) => reading.pairing_name))];
    const numbered = names.every((name) => pairs.has(name));
    const pots = names.map((name) => pairs.get(name)?.pot_number ?? name).join(", ");
    return `<p class="notice">${countText(rows.length, "reading")} ${what} · ${numbered ? `${plural(names.length, "pot")} ` : ""}${html(pots)}</p>`;
  };
  const isOutOfRange = (reading: SensorReading) => !isAcknowledgement(reading) && reading.calibrated_value != null && Number.isFinite(reading.calibrated_value) && Boolean(vwcQuality(reading.calibrated_value));
  const outOfRange = readings.filter(isOutOfRange);
  const otherFlags = readings.filter((reading) => readingQualityNote(reading) && !isOutOfRange(reading));
  const planWatering = (name: string) => experiment.currentSpec?.assignments?.find((item) => item.pairing_name === name)?.watering_enabled;
  const showPlanWatering = experiment.pairingNames.some((name) => planWatering(name) === false);
  const showBlock = experiment.assignments?.some((assignment) => assignment.block);
  const showCrop = experiment.assignments?.some((assignment) => assignment.crop);
  const showTreatment = experiment.assignments?.some((assignment) => assignment.treatment);
  const rows = experiment.pairingNames.map((name) => {
    const assignment = experiment.assignments?.find((item) => item.pairing_name === name);
    const points = traces.get(name)?.points ?? [];
    const last = points.at(-1);
    return `<tr><td>${html(pairs.get(name)?.pot_number ?? name)}</td>${showCrop ? `<td>${html(levelLabel(assignment?.crop ?? ""))}</td>` : ""}${showTreatment ? `<td>${html(levelLabel(assignment?.treatment ?? ""))}</td>` : ""}${showBlock ? `<td>${html(assignment?.block ?? "—")}</td>` : ""}<td>${assignment?.target_vwc_percent == null ? "—" : html(assignment.target_vwc_percent)+"%"}</td>${showPlanWatering ? `<td>${planWatering(name) === false ? "Off" : planWatering(name) ? "On" : "—"}</td>` : ""}<td>${input.controllerUnavailable ? "Unavailable" : pairs.has(name) ? (pairs.get(name)!.wtc_percent_limit <= -1000 ? "Off" : `${html(pairs.get(name)!.wtc_percent_limit)}% VWC`) : "Not available"}</td><td>${last ? vwcText(last.value)+"%" : "No reading"}${vwcQuality(last?.value) ? '<br><span class="quality">Review calibration</span>' : ""}</td><td>${points.length}</td></tr>`;
  }).join("");
  const events = input.events.filter((event) => event.happenedAt >= input.startMs && event.happenedAt <= input.endMs).slice().sort((a,b) => a.happenedAt-b.happenedAt);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(experiment.name)} · Experiment brief</title><style>
  *{box-sizing:border-box}body{margin:0;background:#fff;color:#1d1d1f;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}main{max-width:920px;margin:0 auto;padding:40px 32px}header{border-bottom:1px solid #e5e5e7;padding-bottom:20px}h1{margin:6px 0 8px;font-size:28px;font-weight:600;line-height:1.2;letter-spacing:-.02em}h2{margin-top:32px;font-size:17px;font-weight:600}h3{font-size:15px;font-weight:600;margin-bottom:3px}p{margin:8px 0}.brand{color:#6e6e73;font-size:13px}.muted,small{color:#6e6e73}.meta{display:flex;gap:6px 20px;flex-wrap:wrap;color:#6e6e73;font-size:13.5px}table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:9px 6px;text-align:left;border-bottom:1px solid #e5e5e7;vertical-align:top}th{color:#6e6e73;font-weight:500}.notice{color:#8a5a00}.quality{color:#8a5a00}svg{width:100%;font:11px system-ui}.legend{display:flex;gap:16px;flex-wrap:wrap}.legend i{display:inline-block;width:16px;height:3px;margin-right:6px}li{margin:10px 0}.events{padding-left:20px}footer{border-top:1px solid #e5e5e7;margin-top:30px;padding-top:16px;color:#6e6e73;font-size:12px} @media(max-width:640px){main{padding:20px}table{font-size:11px}td,th{padding:6px 3px}h1{font-size:24px}}@media print{main{margin:0;padding:0;max-width:none}h2,h3{break-after:avoid}tr,li{break-inside:avoid}a{color:inherit}}
  </style></head><body><main><header><div class="brand">ExactH2O / Experiment brief</div><h1>${html(experiment.name)}</h1><p>${html(experiment.shortDescription)}</p><div class="meta"><span>${countText(experiment.pairingNames.length, "pot")}</span><span>${html(levelLabel(experiment.mode))}</span><span>${html(experiment.status ? stateLabels(studyState(experiment, { valves: experiment.referenceTargets !== true, nowMs: input.generatedAt }), utc).join(" · ") : "State not recorded")}</span><span>Plan revision ${html(experiment.currentVersion ?? "not recorded")}</span></div></header>
  <h2>Reporting window</h2><p>${html(utc(input.startMs))} to ${html(utc(input.endMs))}</p><p class="muted">${countText(readings.length, "reading")}${input.source ? ` · ${html(input.source)}` : ""}</p>
  ${input.problems.map((problem) => `<p class="notice">${html(problem)}</p>`).join("")}${flagged(outOfRange, "outside 0–100% VWC")}${flagged(otherFlags, "flagged in CSV quality_note")}
  <h2>Moisture history</h2>${chart(input,readings)}
  <h2>Plan snapshot and latest readings</h2><p class="muted">Plan revision ${html(experiment.currentVersion ?? "not recorded")} · controller values as of export</p><table><thead><tr><th>Pot</th>${showCrop ? "<th>Crop</th>" : ""}${showTreatment ? "<th>Treatment</th>" : ""}${showBlock ? "<th>Block</th>" : ""}<th>Plan target</th>${showPlanWatering ? "<th>Plan watering</th>" : ""}<th>Controller now</th><th>Last VWC</th><th>Readings</th></tr></thead><tbody>${rows}</tbody></table>
  ${historicalNames.length ? `<h2>Previous pot assignments</h2><p class="muted">${countText(historicalNames.length, "earlier label")}: ${html(historicalNames.join(", "))} · duplicate samples merged · CSV column also_recorded_as</p>` : ""}
  <h2>Experiment record</h2>${events.length ? `<ol class="events">${events.map((event) => `<li><small>${html(event.kind === "watering" ? `Daily total · ${utc(event.happenedAt).slice(0, 10)}${Number.isFinite(event.happenedAt) ? " UTC" : ""}` : utc(event.happenedAt))} · ${html(event.kind)} · ${html(event.basis)}</small><h3>${html(event.title)}</h3>${event.detail ? `<p>${html(event.detail)}</p>` : ""}</li>`).join("")}</ol>` : '<p>No record entries in this window</p>'}
  ${experiment.sourceNote ? `<section><h2>Data source</h2><p>${html(experiment.sourceNote)}</p></section>` : ""}
  <footer><p>Generated ${html(utc(input.generatedAt))}</p></footer></main></body></html>`;
}

export function downloadReportFile(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], {type}));
  const link = document.createElement("a"); link.href = url; link.download = filename; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
