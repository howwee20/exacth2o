import { useMemo, useState } from "react";
import { TimeSeriesChart, type ChartLine } from "./product/TimeSeriesChart";
import type { DiscoveryRun } from "./RheeDiscovery";

// Every sensor that is not in an experiment, read live by the Autopair worker. Read-only: this
// screen can start, annotate and stop the readings. It has no control that opens a valve.
export type LiveWatch = {
  live: boolean; startedAt: number; until: number; sweeps: number; sweepMs?: number; cursor: number;
  probing: number; scheduled: number; reporting: number;
  keys?: string[]; coefficients?: number[];
  /** [time, raw counts, 1 when the time is the controller's capture time] */
  samples?: Record<string, [number, number, number][]>;
  quiet?: Record<string, string>;
};
export type Observation = { t: number; by: string; text: string };
type Unit = "v" | "raw";
type View = "level" | "change";
const palette = ["#087451", "#3669ae", "#aa6415", "#855aaa", "#a74868", "#487680"];
const quietText: Record<string, string> = { silent: "no answer", busy: "reader busy", timeout: "timed out", invalid: "invalid frame", unreachable: "controller unreachable", fault: "read error" };
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
const shortClock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const address = (key: string) => key.slice(key.lastIndexOf(":") + 1);
const board = (key: string) => key.slice(0, key.lastIndexOf(":"));
const fmt = (v: number, unit: Unit) => v.toLocaleString(undefined, { maximumFractionDigits: unit === "raw" ? 1 : 2, minimumFractionDigits: unit === "raw" ? 0 : 2 });
const signed = (v: number, unit: Unit) => (v > 0 ? "+" : "") + fmt(v, unit);

export function LiveSensorTraces({ run, busy, onAction }: { run: DiscoveryRun; busy: boolean; onAction?: (action: string, extra?: Record<string, unknown>) => void }) {
  const watch = run.watch;
  const [unit, setUnit] = useState<Unit>("v");
  const [view, setView] = useState<View>("level");
  const [focus, setFocus] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const rows = useMemo(() => {
    const curve = watch?.coefficients ?? [];
    const value = (raw: number) => unit === "raw" ? raw : curve.reduceRight((sum, c) => sum * raw + c, 0);
    return Object.entries(watch?.samples ?? {}).flatMap(([key, list]) => {
      const points = list.map(([t, raw]) => ({ timestampMs: t, value: value(raw) })).filter(p => Number.isFinite(p.value));
      if (!points.length) return [];
      const first = points[0].value, latest = points[points.length - 1];
      return [{ key, points, first, latest, change: latest.value - first, captured: list.every(s => s[2] === 1) }];
    }).sort((a, b) => b.change - a.change || a.key.localeCompare(b.key));
  }, [watch?.samples, watch?.coefficients, unit]);
  const canStart = !!onAction && run.owner && run.status === "review" && run.workerVersion === 2;
  if (!watch) {
    return canStart ? <section className="dt-card dt-live-card"><h4>Live sensor readings</h4>
      <p className="dt-live-note">Follow every sensor that is not in an experiment on one graph. Readings only. No valve opens.</p>
      <div className="dt-test-action"><button type="button" className="is-secondary" disabled={busy} onClick={() => onAction("monitor")}>Start live readings</button></div>
    </section> : null;
  }
  const total = watch.probing + watch.scheduled;
  const marks: Observation[] = run.setup.observations ?? [];
  // The largest movers carry colour; a tapped sensor always does. The rest stay as quiet grey lines.
  const leaders = (focus.length ? rows.filter(r => focus.includes(r.key)) : [...rows].sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, palette.length)).map(r => r.key);
  const shown = (p: { value: number }, first: number) => view === "change" ? p.value - first : p.value;
  const lines: ChartLine[] = [
    ...rows.filter(r => !leaders.includes(r.key)).map(r => ({ id: r.key, label: r.key, color: "#9aa7a0", width: 1, opacity: focus.length ? .25 : .55, segments: [r.points.map(p => ({ ...p, value: shown(p, r.first) }))] })),
    ...rows.filter(r => leaders.includes(r.key)).map(r => ({ id: r.key, label: r.key, color: palette[leaders.indexOf(r.key) % palette.length], width: 2, segments: [r.points.map(p => ({ ...p, value: shown(p, r.first) }))] })),
  ];
  const times = rows.flatMap(r => r.points.map(p => p.timestampMs));
  const lo = times.length ? Math.min(...times) : watch.startedAt, hi = Math.max(times.length ? Math.max(...times) : watch.startedAt, lo + 60000);
  const pad = Math.max(5000, (hi - lo) * .03);
  const ys = lines.flatMap(l => l.segments[0].map(p => p.value));
  const low = ys.length ? Math.min(...ys) : 0, high = ys.length ? Math.max(...ys) : 1;
  const yPad = Math.max((high - low) * .1, unit === "raw" ? 1 : .05);
  const every = watch.sweepMs ? Math.max(1, Math.round(watch.sweepMs / 60000)) : null;
  const quiet = Object.entries(watch.quiet ?? {});
  const unitLabel = unit === "raw" ? "raw counts" : "VWC %";
  return <section className="dt-card dt-live-card" aria-label="Live sensor readings">
    <div className="dt-heading"><div><h4>Sensors not in an experiment</h4>
      <p>{watch.reporting} of {total} reporting · pass {watch.sweeps + 1}{every ? ` · each read about every ${every} min` : ""}</p></div>
      {watch.live ? <span className="dt-live">Live</span> : <strong className="dt-live-ended">Stopped {rows.length ? clock(hi) : ""}</strong>}</div>
    <div className="dt-live-controls">
      <div className="dt-units" aria-label="Measure">{(["v", "raw"] as const).map(u => <button type="button" key={u} aria-pressed={unit === u} onClick={() => setUnit(u)}>{u === "raw" ? "Raw counts" : "VWC %"}</button>)}</div>
      <div className="dt-units" aria-label="Graph view">{(["level", "change"] as const).map(v => <button type="button" key={v} aria-pressed={view === v} onClick={() => setView(v)}>{v === "level" ? "Level" : "Change since first reading"}</button>)}</div>
    </div>
    {rows.length ? <TimeSeriesChart showSamples lines={lines} domain={{ startMs: lo - pad, endMs: hi + pad }} yDomain={[low - yPad, high + yPad]} height={230}
      targets={view === "change" ? [{ value: 0, label: "First reading", color: "#87948b" }] : []} ticks={marks.map(m => ({ timestampMs: m.t }))}
      ariaLabel={`Live ${unitLabel} for ${rows.length} sensors not in an experiment${view === "change" ? ", as change since each sensor's first reading" : ""}`}
      readout={t => ({ title: clock(t), rows: rows.filter(r => leaders.includes(r.key)).map(r => {
        const p = r.points.reduce((a, b) => Math.abs(a.timestampMs - t) <= Math.abs(b.timestampMs - t) ? a : b);
        return { label: r.key, value: (view === "change" ? signed(p.value - r.first, unit) : fmt(p.value, unit)) + " · " + clock(p.timestampMs) };
      }) })} /> : <p className="dt-empty">Waiting for the first readings. Each probe takes about five seconds.</p>}
    <div className="dt-legend">{rows.filter(r => leaders.includes(r.key)).map(r => <span key={r.key}><i style={{ background: palette[leaders.indexOf(r.key) % palette.length] }} />{r.key}</span>)}
      {rows.length > leaders.length && <span><i style={{ background: "#9aa7a0" }} />{rows.length - leaders.length} others</span>}</div>
    <p className="dt-pulse">Dots are readings. Lines between dots are not measurements.{marks.length ? " Ticks along the bottom are your notes." : ""} {watch.live ? `Stops by itself at ${clock(watch.until)}.` : ""} No valve opens from this screen.</p>
    {marks.length > 0 && <ul className="dt-marks" aria-label="Notes">{marks.map(m => <li key={m.t}><b>{clock(m.t)}</b> {m.text}</li>)}</ul>}
    {onAction && run.owner && watch.live && <form className="dt-mark" onSubmit={e => { e.preventDefault(); if (note.trim()) { onAction("mark", { text: note.trim() }); setNote(""); } }}>
      <label>Note what you just did<input value={note} maxLength={140} placeholder="Poured water on pot 1" onChange={e => setNote(e.target.value)} /></label>
      <button type="submit" disabled={busy || !note.trim()}>Mark now</button></form>}
    <div className="dt-readings">
      <div className="dt-row dt-columns"><span>Sensor</span><span>First</span><span>Latest</span><span>Change</span><span>Read</span></div>
      {rows.map(r => <button type="button" className="dt-row" key={r.key} aria-pressed={focus.includes(r.key)} title={"Highlight " + r.key + " on the graph"}
        onClick={() => setFocus(f => f.includes(r.key) ? f.filter(k => k !== r.key) : [...f, r.key])}>
        <span className="dt-identity"><b>{address(r.key)}</b><small>{board(r.key)}</small></span>
        <span>{fmt(r.first, unit)}</span><span>{fmt(r.latest.value, unit)}</span><strong>{r.points.length > 1 ? signed(r.change, unit) : "—"}</strong>
        <span className="dt-live-age" title={clock(r.latest.timestampMs) + (r.captured ? "" : " (server receipt time)")}>{shortClock(r.latest.timestampMs)}<small>{r.points.length} read{r.captured ? "" : " · srv"}</small></span></button>)}
    </div>
    {quiet.length > 0 && <div className="dt-silent"><b>{quiet.length} with no reading yet</b>
      <small>{quiet.map(([key, state]) => `${key} (${quietText[state] ?? state})`).join(" · ")}</small></div>}
    {focus.length > 0 && <div className="dt-test-action"><button type="button" onClick={() => setFocus([])}>Show the largest movers again</button></div>}
    {onAction && run.owner && watch.live && <div className="dt-test-action"><button type="button" className="dt-stop" disabled={busy} onClick={() => onAction("stop")}>Stop live readings</button></div>}
    {canStart && !watch.live && <div className="dt-test-action"><button type="button" className="is-secondary" disabled={busy} onClick={() => onAction!("monitor")}>Start live readings again</button></div>}
  </section>;
}
