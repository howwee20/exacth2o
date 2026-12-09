import { fixed } from "../countText";
import { vwcText } from "../readingQuality";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PortalExperiment } from "../experimentRegistry";
import { formatMeasurementTime } from "../measurementFreshness";
import { loadAround, loadRecordSources, markExperimentSeen, type RecordSources } from "../recordClient";
import {
  calibrationRequestItems,
  calibrationStep,
  calibrationSegments,
  filterRecord,
  gapItems,
  newSince,
  noteItems,
  planItems,
  potsText,
  recordKinds,
  settingsItems,
  sortRecord,
  wateringItems,
  type RecordItem,
  type RecordKind,
} from "../recordModel";
import type { PairingRow } from "../types";
import type { PotBucket } from "../workbenchModel";
import { TimeSeriesChart } from "./TimeSeriesChart";
import "./product.css";

const day = 86_400_000;
/** "+16.9%", "-0.3%", "0.0%". */
const signedPercent = (value: number) => { const text = fixed(value); return `${Number(text) > 0 ? "+" : ""}${text}%`; };
const spans = [14, 30, 60, 120];
const dayHeading = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });
const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function localDay(ms: number) {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** The experiment's history: what happened and when, newest first, in the standard experiment card. */
export function RecordView({
  experiment,
  projectId,
  deviceId,
  pairings,
  nowMs,
  userId,
  source,
  unavailableKinds,
}: {
  experiment: PortalExperiment;
  projectId: string;
  deviceId: string;
  pairings: readonly PairingRow[];
  nowMs: number;
  userId: string | null;
  /** A system that keeps its record elsewhere supplies the entries; the layout and filters stay the same. */
  source?: (window: { startMs: number; endMs: number }) => Promise<{ items: RecordItem[]; notes?: string[] }>;
  /** Kinds this system cannot have, each with a short reason. Their choices stay in place, disabled. */
  unavailableKinds?: Partial<Record<RecordKind, string>>;
}) {
  const [spanDays, setSpanDays] = useState(14);
  /** One kind, or everything. */
  const [kind, setKind] = useState<RecordKind | "">("");
  const [supplied, setSupplied] = useState<{ items: RecordItem[]; notes?: string[] } | null>(null);
  const [pot, setPot] = useState<string>("");
  const [sources, setSources] = useState<RecordSources | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The mark from before this visit decides what is new; the database mark moves on load.
  const previousMark = useRef<{ experiment: string; value: string | null } | null>(null);
  const [visitedAt] = useState(nowMs);
  const anchorMs = Math.min(visitedAt, experiment.endedAt ? Date.parse(experiment.endedAt) : visitedAt);

  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const startMs = Math.max(anchorMs - spanDays * day, experiment.startedAt ? Date.parse(experiment.startedAt) : -Infinity);
    void source({ startMs, endMs: anchorMs })
      .then((next) => { if (!cancelled) setSupplied(next); })
      .catch((nextError) => !cancelled && setError(nextError instanceof Error ? nextError.message : "History could not be loaded."))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [anchorMs, experiment.startedAt, source, spanDays]);

  useEffect(() => {
    if (!experiment.databaseId || source) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const startMs = Math.max(anchorMs - spanDays * day, experiment.startedAt ? Date.parse(experiment.startedAt) : -Infinity);
    void loadRecordSources({
      projectId,
      deviceId,
      experimentDatabaseId: experiment.databaseId,
      pairingNames: experiment.pairingNames,
      pairingAssignments: experiment.assignments,
      startMs,
      endMs: anchorMs,
    })
      .then(async (next) => {
        if (cancelled) return;
        if (!previousMark.current || previousMark.current.experiment !== experiment.id) {
          previousMark.current = { experiment: experiment.id, value: next.lastSeenAt };
        }
        if (!next.problems.length && next.stats.failed === 0) {
          await markExperimentSeen(projectId, experiment.databaseId as string, new Date(visitedAt).toISOString()).catch(() => undefined);
        }
        if (!cancelled) setSources(next);
      })
      .catch((nextError) => !cancelled && setError(nextError instanceof Error ? nextError.message : "History could not be loaded."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [anchorMs, visitedAt, deviceId, experiment.databaseId, experiment.id, experiment.pairingNames, experiment.assignments, experiment.startedAt, projectId, spanDays, source]);

  const experimentPairings = useMemo(() => pairings.filter((pairing) => experiment.pairingNames.includes(pairing.name)), [experiment.pairingNames, pairings]);
  const items = useMemo(() => {
    if (source) return sortRecord((supplied?.items ?? []).filter((item) => (item.endAt ?? item.happenedAt) >= anchorMs - spanDays * day && item.happenedAt <= anchorMs));
    if (!sources) return [] as RecordItem[];
    return sortRecord([
      ...planItems(sources.revisions, sources.audits, sources.assignments, sources.controlPlans),
      ...settingsItems(sources.commands, sources.historyPairingNames, experiment.databaseId ?? null),
      ...calibrationRequestItems(sources.calibrationRequests, sources.historyPairingNames),
      ...noteItems(sources.notes),
      ...gapItems(sources.gaps, experimentPairings),
      ...wateringItems(sources.daily, pot || undefined),
    ].filter((item) => item.happenedAt >= anchorMs - spanDays * day && item.happenedAt <= anchorMs));
  }, [anchorMs, spanDays, experiment.databaseId, experimentPairings, sources, pot, source, supplied]);
  const loaded = source ? supplied != null : sources != null;
  const lastSeenMs = previousMark.current?.value ? Date.parse(previousMark.current.value) : null;
  const fresh = useMemo(() => newSince(items, lastSeenMs, userId), [items, lastSeenMs, userId]);
  const shown = useMemo(() => {
    const kinds = new Set<RecordKind>(recordKinds.map((entry) => entry.kind).filter((entry) => (kind ? entry === kind : !unavailableKinds?.[entry])));
    return filterRecord(items, kinds, pot || null);
  }, [items, kind, pot, unavailableKinds]);
  const byDay = useMemo(() => {
    const groups = new Map<number, RecordItem[]>();
    for (const item of shown) groups.set(localDay(item.happenedAt), [...(groups.get(localDay(item.happenedAt)) ?? []), item]);
    return Array.from(groups.entries());
  }, [shown]);

  if (!experiment.databaseId && !source) {
    return <p className="px-empty">No history yet</p>;
  }

  return (
    <div className="px-pots-tab px-record-tab"><div className="px-pot-chart"><section className="dashboard-main has-top-pots">
      <section className="chart-card px-record" aria-label="Experiment history">
        <div className="chart-tools px-experiment-tools">
          <h2>Experiment history</h2>
          <div className="px-chart-actions">
            <select className="px-record-pick" aria-label="Show" value={kind} onChange={(event) => setKind(event.target.value as RecordKind | "")}>
              <option value="">All events</option>
              {recordKinds.map((entry) => <option key={entry.kind} value={entry.kind} disabled={Boolean(unavailableKinds?.[entry.kind])}>{entry.label}</option>)}
            </select>
            <select className="px-record-pick" aria-label="Pot" value={pot} onChange={(event) => setPot(event.target.value)}>
              <option value="">All pots</option>
              {experimentPairings.slice().sort((a, b) => a.pot_number - b.pot_number).map((pairing) => <option key={pairing.name} value={pairing.name}>Pot {pairing.pot_number}</option>)}
            </select>
            <div className="chart-view-toggle" role="group" aria-label="Days">
              {spans.map((span) => <button key={span} type="button" className={span === spanDays ? "is-selected" : ""} aria-pressed={span === spanDays} aria-label={`${span} days`} onClick={() => setSpanDays(span)}>{span}d</button>)}
            </div>
          </div>
        </div>

        <div className="px-record-body">
          {lastSeenMs != null && fresh.size ? <p className="px-record-note" role="status">{fresh.size} new since {formatMeasurementTime(lastSeenMs)}</p> : null}
          {error ? <p className="px-notice is-bad" role="alert">{error}</p> : null}
          {sources?.problems.map((problem) => <p key={problem} className="px-notice is-bad" role="alert">{problem}</p>)}
          {supplied?.notes?.map((note) => <p key={note} className="px-record-note" role="status">{note}</p>)}
          {loading && !loaded ? <p className="px-empty">Loading…</p> : null}
          {loaded && !shown.length ? <p className="px-empty">Nothing in the last {spanDays} days</p> : null}

          {byDay.map(([dayMs, list]) => (
            <section key={dayMs} className="px-record-day" aria-label={dayHeading.format(dayMs)}>
              <h3>{dayHeading.format(dayMs)}</h3>
              <ol>
                {list.map((item) => (
                  <RecordEntry key={item.id} item={item} isNew={fresh.has(item.id)} projectId={projectId} deviceId={deviceId} focusPot={pot || null} />
                ))}
              </ol>
            </section>
          ))}
        </div>
      </section>
    </section></div></div>
  );
}

function RecordEntry({ item, isNew, projectId, deviceId, focusPot }: { item: RecordItem; isNew: boolean; projectId: string; deviceId: string; focusPot: string | null }) {
  const [explain, setExplain] = useState(false);
  const kind = recordKinds.find((entry) => entry.kind === item.kind);
  // A daily total has no time of day.
  const wholeDay = item.endAt != null && item.endAt - item.happenedAt >= day;
  const more = [
    item.detail,
    item.pots.length && item.kind !== "gap" && item.kind !== "watering" ? potsText(item.pots) : null,
    item.actor,
    item.kind === "gap" ? (item.ongoing ? "ongoing" : `until ${formatMeasurementTime(item.endAt ?? null)}`) : null,
  ].filter(Boolean).join(" · ");
  return (
    <li className={`px-record-item${item.status === "failed" ? " is-failed" : ""}${isNew ? " is-new" : ""}`}>
      <span className="px-record-time">{wholeDay ? "" : clock.format(item.happenedAt)}</span>
      <span className="px-record-kind">{kind?.label}</span>
      <div className="px-record-text">
        <p>
          {isNew ? <span className="px-sr-only">New. </span> : null}
          <span className="px-record-title">{item.title}</span>
          {more ? <span className="px-record-more"> · {more}</span> : null}
        </p>
        {item.calibration && item.calibration.pairingNames.length ? (
          <>
            <button type="button" className="px-link-button" aria-expanded={explain} onClick={() => setExplain((value) => !value)}>Raw output</button>
            {explain ? (
              <CalibrationExplainer
                key={`${projectId}:${deviceId}:${focusPot ?? ""}:${item.calibration.atMs}`}
                projectId={projectId}
                deviceId={deviceId}
                pairingName={focusPot && item.calibration.pairingNames.includes(focusPot) ? focusPot : item.calibration.pairingNames[0]}
                atMs={item.calibration.atMs}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </li>
  );
}

function CalibrationExplainer({ projectId, deviceId, pairingName, atMs }: { projectId: string; deviceId: string; pairingName: string; atMs: number }) {
  const [buckets, setBuckets] = useState<PotBucket[] | null>(null);
  const [openings, setOpenings] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadAround({ projectId, deviceId, pairingName, atMs })
      .then((loaded) => {
        if (cancelled) return;
        setBuckets(loaded.buckets);
        setOpenings(loaded.openings);
      })
      .catch((nextError) => !cancelled && setError(nextError instanceof Error ? nextError.message : "Readings could not be loaded."));
    return () => {
      cancelled = true;
    };
  }, [atMs, deviceId, pairingName, projectId]);
  if (error) return <p className="px-notice is-bad">{error}</p>;
  if (!buckets) return <p className="px-record-more">Loading…</p>;
  const step = calibrationStep(buckets, atMs);
  const domain = { startMs: atMs - 6 * 3_600_000, endMs: atMs + 6 * 3_600_000 };
  const series = (key: "vwc" | "raw") => calibrationSegments(buckets, key);
  const extent = (key: "vwc" | "raw"): [number, number] => {
    const values = series(key).flatMap((segment) => segment.map((point) => point.value));
    if (!values.length) return [0, 1];
    const low = Math.min(...values);
    const high = Math.max(...values);
    const pad = Math.max((high - low) * 0.1, Math.abs(high) * 0.01, 0.5);
    return [low - pad, high + pad];
  };
  const shade = [{ startMs: atMs - 60_000, endMs: atMs + 60_000, label: "calibration applied" }];
  const ticks = openings.map((timestampMs) => ({ timestampMs }));
  return (
    <div className="px-record-explain">
      <p className="px-record-more">
        {step == null ? "Too few readings to compare"
          : `${potsText([pairingName])} · VWC ${vwcText(step.calibratedBefore)}% → ${vwcText(step.calibratedAfter)}% · raw ${signedPercent(step.rawChangePercent)}`}
      </p>
      <div className="px-record-explain-charts">
        <TimeSeriesChart compact height={130} lines={[{ id: "vwc", label: "VWC", color: "#1f6f4a", segments: series("vwc") }]} shades={shade} ticks={ticks} domain={domain} yDomain={extent("vwc")} ariaLabel={`VWC around the change, ${potsText([pairingName])}`} />
        <TimeSeriesChart compact height={130} lines={[{ id: "raw", label: "Raw", color: "#5b4a8a", dash: "5 3", segments: series("raw") }]} shades={shade} ticks={ticks} domain={domain} yDomain={extent("raw")} ariaLabel={`Raw sensor output around the change, ${potsText([pairingName])}`} />
      </div>
    </div>
  );
}
