import { useEffect, useMemo, useState } from "react";
import { SensorCanvasChart } from "../charts/SensorCanvasChart";
import { TimeRangeControl } from "../charts/TimeRangeControl";
import { filterSeriesByTime, timeBoundsForSeries } from "../charts/chartGeometry";
import { describeVwcReading, formatVwcReading, latestPoint } from "../charts/chartSeries";
import { useExpandedGraph } from "../charts/useExpandedGraph";
import type { PortalExperiment } from "../experimentRegistry";
import { HealthSelectedDetailDrawer } from "../health/HealthPanels";
import { formatAge } from "../measurementFreshness";
import { usePageClock } from "../pageClock";
import { fullTimeWindow } from "../portalConstants";
import { navigatePortal, type PortalRoute } from "../portalRoute";
import type { ChartSeries, DeviceConfigState, ExperimentGraphMode, HealthSelectedDetail, HealthWateringEvent, LoadState, TimeBounds } from "../portalTypes";
import { vwcText } from "../readingQuality";
import type { PairingRow, ValveEvent } from "../types";
import { scheduleVisiblePolling } from "../visiblePolling";
import { walkerChartSeries } from "../walker/WalkerExperimentView";
import { loadWalkerExperiments } from "../walkerExperimentClient";
import { walkerPairings, type WalkerPortalExperiment } from "../walkerExperiments";
import { loadWalkerLiveSnapshot } from "../walkerObservationClient";
import type { WalkerLiveSnapshot } from "../walkerObservation";
import { ResearchWateringActivity } from "../watering/WateringActivity";
import { resolveHealthWateringEvents, valveEventsToHealthWateringEvents } from "../wateringEvents";
import { overlayTimeBounds } from "../wateringOverlay";
import { ExperimentGraphToolbar } from "./ExperimentGraphToolbar";
import { ExperimentPage } from "./ExperimentPage";
import { ExperimentPotGroups } from "./ExperimentPotGroups";
import { SavedTraceViews } from "./SavedTraceViews";
import { SplitTraceGraphs } from "./SplitTraceGraphs";
import { probeStatus, standardProbeData, type ProbeRow } from "./machineProbeData";
import {mergeProbeHistory,useMachineProbeHistory} from "./machineProbeHistory";
import {walkerProjectId,walkerDeviceId} from "../walkerObservation";
import "./machine-probes.css";
const machineAxes={raw:{axis:"Raw counts",unit:"counts"},vwc:{axis:"VWC (%)",unit:"%"}};

const pageId = "all-probes";
const ranges = [{ label: "All", hours: null }, { label: "1h", hours: 1 }, { label: "6h", hours: 6 }, { label: "24h", hours: 24 }, { label: "3d", hours: 72 }] as const;
const noTarget = () => null;
type Choice = { id: string; name: string };
type PotRoute = { to: PortalRoute; extra?: Record<string, string | null> };

/** A probe that sits in a pot is listed as that pot; one without a pairing record still needs the fields the pot list reads. */
function potOf(row: ProbeRow): PairingRow {
  return row.pairing ?? { id: 0, source_sensor_id: 0, name: row.seriesName, zone: 0, pot_number: row.pot ?? 0, sensor_key: row.key,
    valve_key: "", source_valve_id: null, wtc_percent_limit: -999999, valve_open_time_ms: 0, measurement_interval_ms: row.interval ?? 0 };
}

/** Every sensor on one machine, on the standard experiment page. */
export function MachineProbePanel({ name, scope, project, device, series:original, rows:roster, loading, error:loadError, history = false, missing = [], experiments = [], onExperimentChange,
  shareRoute, wateringEvents = [], wateringFlag = false, potRoute }: {
  name: string; scope: string; project:string; device:string; series: ChartSeries[]; rows: ProbeRow[]; loading: boolean; error: string | null; history?: boolean; missing?: number[];
  experiments?: readonly Choice[]; onExperimentChange?: (id: string) => void; shareRoute: PortalRoute;
  wateringEvents?: HealthWateringEvent[]; wateringFlag?: boolean; potRoute: (pairing: PairingRow) => PotRoute;
}) {
  const now = usePageClock();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [filter,setFilter]=useState(()=>new URLSearchParams(location.search).get("show")==="unpaired"?"unpaired":"all");
  const [raw,setRaw]=useState(false),[historyHours,setHours]=useState(6);
  const independent=useMachineProbeHistory(project,device,historyHours);
  const {rows,series}=useMemo(()=>mergeProbeHistory(original,roster,independent?.items??[],raw),[original,roster,independent,raw]);
  const error=loadError || (independent?.error ? "Unpaired readings could not be refreshed." : null);
  const [selected, select] = useState<string | null>(null);
  const [timeWindow, setTimeWindow] = useState(fullTimeWindow);
  const [mode, setMode] = useState<ExperimentGraphMode>("vwc");
  const [split, setSplit] = useState(false);
  const [potsOpen, setPotsOpen] = useState<boolean | null>(null);
  const [detail, setDetail] = useState<HealthSelectedDetail | null>(null);
  const { graphExpanded, toggleExpandedGraph, dashboardMainRef } = useExpandedGraph();

  const ordered = useMemo(() => [...rows].sort((a, b) => (a.pot ?? Infinity) - (b.pot ?? Infinity) || a.key.localeCompare(b.key)), [rows]);
  const reporting = (row: ProbeRow) => probeStatus(row, now, history) === "Reporting";
  const current = ordered.filter(reporting).length;
  const listed = ordered.filter(row => filter === "all" || (filter === "unpaired" ? row.paired===false : filter==="paired" ? row.paired===true : (filter === "up") === reporting(row)));
  const listedNames = new Set(listed.map(row => row.seriesName));

  // The pot list and its groups speak in pots; the chart speaks in traces.
  const pots = useMemo(() => ordered.filter(row => row.pot != null).map(row => ({ row, pairing: potOf(row) })), [ordered]);
  const loose = useMemo(() => ordered.filter(row => row.pot == null), [ordered]);
  const traceOfPot = useMemo(() => new Map(pots.map(({ row, pairing }) => [pairing.name, row.seriesName])), [pots]);
  const potOfTrace = useMemo(() => new Map(pots.map(({ row, pairing }) => [row.seriesName, pairing.name])), [pots]);
  const seriesByTrace = useMemo(() => new Map(series.map(item => [item.name, item])), [series]);
  const vwcByTrace=useMemo(()=>raw ? new Map(mergeProbeHistory(original,roster,independent?.items??[],false).series.map(s=>[s.name,s])) : seriesByTrace,[raw,original,roster,independent,seriesByTrace]);
  const seriesByPot = useMemo(() => new Map(pots.flatMap(({ row, pairing }) => {
    const item = vwcByTrace.get(row.seriesName);
    return item ? [[pairing.name, item] as const] : [];
  })), [pots, vwcByTrace]);
  const groups = useMemo(() => {
    const byStudy = new Map<string, { id: string; label: string; pairings: PairingRow[] }>();
    for (const { row, pairing } of pots) {
      const label = row.studies[0] ?? "No experiment";
      const group = byStudy.get(label) ?? { id: row.studies[0] ? "study:" + label : "none", label, pairings: [] };
      group.pairings.push(pairing);
      byStudy.set(label, group);
    }
    return [...byStudy.values()].sort((a, b) => Number(a.id === "none") - Number(b.id === "none"));
  }, [pots]);
  const page = useMemo<PortalExperiment>(() => ({ id: pageId, name: `All sensors · ${name}`, shortDescription: "", mode: "observation",
    groupNames: [], pairingNames: pots.map(pot => pot.pairing.name) }), [name, pots]);

  const visibleNames = new Set(ordered.map(row => row.seriesName).filter(trace => !hidden.has(trace) && listedNames.has(trace)));
  const hiddenPots = new Set(pots.filter(pot => !visibleNames.has(pot.row.seriesName)).map(pot => pot.pairing.name));
  const visiblePairings = pots.filter(pot => visibleNames.has(pot.row.seriesName)).map(pot => pot.pairing);
  const show = (traces: string[], visible: boolean) => setHidden(before => {
    const next = new Set(before);
    for (const trace of traces) { if (visible) next.delete(trace); else next.add(trace); }
    return next;
  });
  const toggle = (trace: string) => { show([trace], hidden.has(trace)); select(trace); };

  const bounds = useMemo<TimeBounds | null>(() => {
    const loaded = timeBoundsForSeries(series);
    return loaded ? { startMs: loaded.startMs, endMs: history ? loaded.endMs : Math.max(loaded.endMs, now) } : null;
  }, [series, history, now]);
  const domain = overlayTimeBounds(bounds, timeWindow);
  const shownSeries = useMemo(() => filterSeriesByTime(series, bounds, timeWindow), [series, bounds, timeWindow]);
  const panels = [...groups.map(group => ({ id: group.id, label: group.label, noun: "pot", traces: group.pairings.map(pairing => traceOfPot.get(pairing.name)!) })),
    ...(loose.length ? [{ id: "unpaired", label: "Unpaired sensors", noun: "sensor", traces: loose.map(row => row.seriesName) }] : [])]
    .map(panel => ({ id: panel.id, label: panel.label, noun: panel.noun, targetLines: [], names: new Set(panel.traces.filter(trace => visibleNames.has(trace))) }))
    .filter(panel => panel.names.size > 0);
  const panelOpen = potsOpen ?? (rows.length > 0 && rows.length <= 24 && window.matchMedia("(min-width: 761px)").matches);
  const chart = { measurement:raw?machineAxes.raw:machineAxes.vwc, series: shownSeries, selectedName: selected && visibleNames.has(selected) ? selected : null, onSelectSeries: select,
    loading: loading && !rows.length, xDomain: domain, wateringEvents: mode === "overlay" ? wateringEvents : undefined };
  const looseVisible = loose.every(row => !hidden.has(row.seriesName));

  return <ExperimentPage experiment={page} tab="pots" experiments={[page, ...experiments]} onExperimentChange={id => { if (id !== pageId) onExperimentChange?.(id); }}
    exceptions={[]} recordAvailable={false} shareRoute={{ route: shareRoute, extra: {} }}>
    <div className="px-pots-tab px-probes-tab">
      {error ? <div className="banner error" role="alert">{error}</div> : null}
      {history ? <p className="px-loaded-range" role="status">Saved measurements</p> : null}
      <div className="px-pot-chart" aria-label="Pot traces">
      <section ref={dashboardMainRef} className={`dashboard-main has-top-pots ${graphExpanded ? "is-expanded" : ""}`}>
        <section className={`chart-card ${mode === "watering" ? "is-watering" : ""}`}>
          <ExperimentGraphToolbar mode={mode} onMode={next => { setMode(next); if (next !== "watering") setDetail(null); }} potsOpen={panelOpen}
            potCount={visibleNames.size} onPots={() => setPotsOpen(!panelOpen)} groupCount={panels.length} split={split} onSplit={() => setSplit(!split)}
            expanded={graphExpanded} onExpand={toggleExpandedGraph} />
          <aside id="experiment-pots" aria-label="Pots" hidden={!panelOpen} className={`control-panel px-pots-panel ${panelOpen ? "is-open" : ""}`}>
            <div className="px-pots-body">
              <section className="px-trace-controls"><div className="px-trace-actions">
                <button type="button" className="px-button is-small" onClick={() => setHidden(new Set())}>Show all</button>
                <button type="button" className="px-button is-small" onClick={() => setHidden(new Set(ordered.map(row => row.seriesName)))}>Hide all</button>
                <SavedTraceViews key={scope} scope={JSON.stringify([pageId, scope])} experiment={{}} names={ordered.map(row => row.seriesName)} visible={[...visibleNames]}
                  bounds={bounds} window={timeWindow} onApply={(names, next) => { const kept = new Set(names);
                    setHidden(new Set(ordered.map(row => row.seriesName).filter(trace => !kept.has(trace)))); setTimeWindow(next); select(null); }} />
              </div></section>
              <ExperimentPotGroups groupedPairings={groups} hiddenPots={hiddenPots} selectedExperiment={page} seriesByName={seriesByPot} clockNowMs={now}
                affectedPots={new Set()} selectedSeriesName={selected ? potOfTrace.get(selected) ?? null : null} wateringFlag={wateringFlag} detailRoute={potRoute}
                setGroupVisibility={(pairings, visible) => { show(pairings.map(pairing => traceOfPot.get(pairing.name)!), visible); select(null); }}
                togglePot={pot => toggle(traceOfPot.get(pot)!)} />
              {loose.length ? <section className="pot-group">
                <div className="pot-group-head">
                  <div className="pot-group-title"><h3>Unpaired sensors</h3><span className="pot-group-treatment">{loose.length} sensors</span></div>
                  <button type="button" className={`group-toggle ${looseVisible ? "is-on" : ""}`} aria-pressed={looseVisible} title={looseVisible ? "Hide all" : "Show all"}
                    aria-label={`${looseVisible ? "Hide" : "Show"} all unpaired sensors`} onClick={() => show(loose.map(row => row.seriesName), !looseVisible)}><span /></button>
                </div>
                <div>{loose.map(row => {
                  const item = seriesByTrace.get(row.seriesName), value = raw ? row.value : latestPoint(item)?.value ?? null, visible = !hidden.has(row.seriesName);
                  return <div className="px-trace-row" key={row.seriesName}>
                    <button type="button" className={`pot-toggle ${visible ? "is-on" : ""} ${selected === row.seriesName ? "is-selected-pot" : ""}`} aria-pressed={visible}
                      aria-label={`${row.label}, ${describeVwcReading(value)}`} onClick={() => toggle(row.seriesName)}>
                      <span className="color-dot" style={{ background: item?.color }} />
                      <span className="pot-reading"><b>{row.key}</b><strong>{formatVwcReading(value)}</strong></span>
                    </button>
                  </div>;
                })}</div>
              </section> : null}
              {missing.map(pot => <p key={pot} className="px-muted">Pot {pot} · No sensor</p>)}
            </div>
          </aside>
          <section className="chart-panel-main" aria-label={mode === "watering" ? "Watering activity chart" : mode === "overlay" ? "VWC and watering overlay chart" : "All sensors chart"}>
            {mode === "watering" ? <>
              <div className="chart-bottom-controls watering-time-controls">
                <TimeRangeControl bounds={bounds} value={timeWindow} onChange={setTimeWindow} onPresetHours={hours=>setHours(hours??72)} presets={ranges} initialHours={6} />
              </div>
              <ResearchWateringActivity events={wateringEvents} windowOverride={domain ?? undefined} pairings={visiblePairings} onSelectDetail={setDetail} />
            </> : split && panels.length > 1 ? <SplitTraceGraphs panels={panels} {...chart} describeTarget={noTarget} />
              : <SensorCanvasChart {...chart} visibleNames={visibleNames} viewMode="traces" />}
          </section>
          {mode !== "watering" ? <div className="chart-bottom-controls">
            <TimeRangeControl bounds={bounds} value={timeWindow} onChange={setTimeWindow} onPresetHours={hours=>setHours(hours??72)} presets={ranges} initialHours={6} />
          </div> : null}
        </section>
      </section>
      </div>
      {rows.length > 0 ? <details className="px-details px-probe-list" open={filter==="unpaired"||undefined}>
        <summary>{rows.length} sensors{history ? "" : ` · ${current} reporting`}</summary>
        <p aria-label="Sensor counts">{rows.filter(r=>r.paired===true).length} paired · {rows.filter(r=>r.paired===false).length} unpaired{history?"":` · ${rows.length-current} without a current reading`}</p>
        <label>Measurement <select aria-label="Measurement" value={raw?"raw":"vwc"} onChange={event=>setRaw(event.target.value==="raw")}><option value="vwc">VWC (%)</option><option value="raw">Raw counts</option></select></label>
        <select className="px-probe-filter" aria-label="Sensor status filter" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">All sensors</option><option value="paired">Paired sensors</option><option value="unpaired">Unpaired sensors</option><option disabled={history} value="up">Reporting</option><option disabled={history} value="quiet">No current reading</option>
        </select>
        <div className="px-table-wrap"><table className="px-table"><caption className="px-sr-only">Sensor status and latest measurements</caption>
          <thead><tr>{["Pot / sensor", "Sensor ID", "Status", "Last measured", raw?"Raw counts":"VWC", "Experiment"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{listed.map(row => <tr key={row.seriesName}>
            <th scope="row"><button type="button" className="px-probe-pick" aria-pressed={row.seriesName === selected} onClick={() => select(selected === row.seriesName ? null : row.seriesName)}>{row.pot != null ? "Pot " + row.pot : row.label}</button></th>
            <td><code>{row.key}</code></td>
            <td>{probeStatus(row, now, history)}{row.outcome && !["ok","reading"].includes(row.outcome) && <small> · Last attempt failed</small>}</td>
            <td>{row.at ? <time dateTime={row.at} title={new Date(row.at).toLocaleString()}>{formatAge(now - Date.parse(row.at))}</time> : "—"}</td>
            <td className="px-num">{raw ? row.raw??"—" : row.value != null && Number.isFinite(row.value) ? vwcText(row.value) + "%" : "—"}</td>
            <td>{row.studies.join(", ") || "—"}</td>
          </tr>)}</tbody>
        </table></div>
      </details> : null}
      <HealthSelectedDetailDrawer detail={detail} onClose={() => setDetail(null)} />
    </div>
  </ExperimentPage>;
}

export function WalkerProbeView({ userId }: { userId?: string }) {
  const [snapshot, setSnapshot] = useState<WalkerLiveSnapshot | null>(null), [studies, setStudies] = useState<WalkerPortalExperiment[]>([]);
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true, busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        const [live, list] = await Promise.allSettled([loadWalkerLiveSnapshot(), loadWalkerExperiments()]);
        if (!active) return;
        if (live.status === "rejected") throw new Error("Walker readings unavailable");
        setSnapshot(live.value);
        if (list.status === "fulfilled") setStudies(list.value);
        setError(list.status === "rejected" ? "Experiment names not refreshed" : null);
      } catch { if (active) setError("Walker readings unavailable"); } finally { busy = false; if (active) setLoading(false); }
    };
    void load();
    const stop = scheduleVisiblePolling(load, 60000);
    return () => { active = false; stop(); };
  }, []);
  const running = useMemo(() => studies.filter(study => (study.status ?? "active") === "active"), [studies]);
  const series = useMemo(() => snapshot ? walkerChartSeries(snapshot) : [], [snapshot]);
  const pairings = useMemo(() => new Map(walkerPairings(snapshot?.sensors ?? []).map(pairing => [pairing.source_sensor_id, pairing])), [snapshot]);
  const rows = useMemo<ProbeRow[]>(() => snapshot?.sensors.map(sensor => ({ key: sensor.sensor_key, seriesName: "walker-sensor-" + sensor.source_sensor_id,
    paired:sensor.position_number!=null,label: sensor.position_number != null ? "Pot " + sensor.position_number : sensor.display_label, pot: sensor.position_number, at: sensor.latest_reading_at,
    value: sensor.latest_calibrated_value, interval: null, pairing: pairings.get(sensor.source_sensor_id),
    studies: running.filter(study => study.sensor_ids.includes(sensor.source_sensor_id)).map(study => study.name) })) ?? [], [snapshot, running, pairings]);
  const wateringEvents = useMemo<HealthWateringEvent[]>(() => running.flatMap(study => (study.walker_study_probe_matches ?? []).flatMap(match => {
    const pairing = pairings.get(match.source_sensor_id);
    return pairing ? [{ t: match.opened_at, physicalPot: pairing.pot_number, pairingName: pairing.name, sensor: pairing.sensor_key,
      valveOpenTimeMs: Date.parse(match.closed_at) - Date.parse(match.opened_at) }] : [];
  })), [running, pairings]);
  return <MachineProbePanel project={walkerProjectId} device={walkerDeviceId} name="Walker Pi" scope={JSON.stringify([userId, "walker"])} {...{ series, rows, loading, error, wateringEvents }}
    missing={snapshot?.missing_numeric_positions} shareRoute={{ view: "walker-traces" }}
    experiments={running.map(study => ({ id: study.id, name: study.name }))} onExperimentChange={study => navigatePortal({ view: "walker" }, { extra: { study } })}
    potRoute={pairing => ({ to: { view: "walker" }, extra: { study: null, pot: pairing.name } })} />;
}

export function StandardProbeView({ name, scope, project, device, data, config, studies, valveEvents, loading, error, onExperimentChange }: {
  name: string; scope: string; project:string; device:string; data: LoadState; config: DeviceConfigState | null; studies: PortalExperiment[]; valveEvents: ValveEvent[];
  loading: boolean; error: string | null; onExperimentChange: (id: string) => void;
}) {
  const { series, rows } = useMemo(() => standardProbeData(data, config, studies), [data, config, studies]);
  const wateringEvents = useMemo(() => {
    const pairings = rows.flatMap(row => row.pairing ? [row.pairing] : []);
    return resolveHealthWateringEvents(valveEventsToHealthWateringEvents(valveEvents, pairings), pairings);
  }, [rows, valveEvents]);
  return <MachineProbePanel {...{ name, scope, project, device, series, rows, loading, error, wateringEvents, onExperimentChange }} wateringFlag
    history={data.effectiveMode === "snapshot" && data.readings.length > 0} shareRoute={{ view: "machine-traces" }}
    experiments={studies.filter(study => study.status !== "archived" && study.status !== "completed")}
    potRoute={pairing => ({ to: { view: "pot", pot: pairing.name } })} />;
}
