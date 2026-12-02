import { AlertTriangle, LayoutGrid, Maximize2, Minimize2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SensorCanvasChart } from "../charts/SensorCanvasChart";
import { TimeRangeControl } from "../charts/TimeRangeControl";
import { filterSeriesByTime } from "../charts/chartGeometry";
import { describeVwcReading, formatVwcReading, latestPoint } from "../charts/chartSeries";
import { MeasurementStatusBar } from "../experiment/MeasurementStatus";
import { formatAge, formatMeasurementTime, measurementFreshness } from "../measurementFreshness";
import { prepareSeries } from "../seriesStatistics";
import { scheduleVisiblePolling } from "../visiblePolling";
import { usePageClock } from "../pageClock";
import { fullTimeWindow } from "../portalConstants";
import { type ChartPoint, type ChartSeries, type TimeBounds } from "../portalTypes";
import { colorForPotNumber } from "../potColors";
import { type SensorReading } from "../types";
import { isWalkerAccessDenied, walkerFreshness, type WalkerLiveSensor, type WalkerLiveSnapshot, walkerSensorsByBoard } from "../walkerObservation";
import { loadWalkerTraceSnapshot } from "../walkerTraceCache";
import { scopeWalkerSnapshot, type WalkerPortalExperiment } from "../walkerExperiments";
import { useExpandedGraph } from "../charts/useExpandedGraph";
import { overlayTimeBounds } from "../wateringOverlay";
import { TracePotsButton } from "../product/TracePotsButton";
import { SavedTraceViews } from "../product/SavedTraceViews";
import { ExperimentExport } from "../product/ExperimentExport";
import type { PortalExperiment } from "../experimentRegistry";
import type { PairingRow } from "../types";
import { walkerProjectId, walkerDeviceId } from "../walkerObservation";
import { SplitTraceGraphs } from "../product/SplitTraceGraphs";

export const walkerLivePollMs = 60_000;

export function walkerChartSeries(snapshot: WalkerLiveSnapshot): ChartSeries[] {
  const boardZones = new Map(
    walkerSensorsByBoard(snapshot.sensors).map(([board], index) => [board, index + 1]),
  );
  const traceBySensor = new Map(
    snapshot.series.map((trace) => [trace.source_sensor_id, trace]),
  );

  return snapshot.sensors.map((sensor) => {
    const trace = traceBySensor.get(sensor.source_sensor_id);
    const potNumber = sensor.position_number ?? sensor.source_sensor_id;
    const points = (trace?.points ?? []).flatMap((point, index): ChartPoint[] => {
      const timestampMs = Date.parse(point.at);
      if (!Number.isFinite(timestampMs) || !Number.isFinite(point.average)) return [];
      const reading: SensorReading = {
        id: sensor.source_sensor_id * 1_000_000 + index,
        event_id: `walker-live-chart:${sensor.source_sensor_id}:${point.at}`,
        pairing_name: sensor.source_pairing_name,
        sensor_key: sensor.sensor_key,
        raw_value: point.average,
        calibrated_value: point.average,
        temperature: null,
        electrical_conductivity: null,
        device_recorded_at: point.at,
        server_received_at: point.at,
      };
      return [{ timestampMs, value: point.average, reading }];
    });
    const prepared = prepareSeries(points);
    return {
      name: `walker-sensor-${sensor.source_sensor_id}`,
      kind: "pot",
      zone: boardZones.get(sensor.board_serial_id) ?? 0,
      potNumber,
      treatment: "unknown",
      plantGroup: "unknown",
      color: colorForPotNumber(potNumber),
      points: prepared.points,
      rawPointCount: prepared.points.length,
      // Each point is a server-side bucket average; the bucket is the expected spacing.
      expectedIntervalMs: snapshot.bucket_seconds > 0 ? snapshot.bucket_seconds * 1000 : null,
      invalidCount: prepared.invalidCount,
      duplicateCount: prepared.duplicateCount,
      conflictingDuplicateCount: prepared.conflictingDuplicateCount,
    };
  });
}

const emptyPairings: PairingRow[] = [];
const emptyReadings: SensorReading[] = [];

export function WalkerExperimentView({ userId, experiment, exporting, closeExport }: { userId?: string; experiment?: WalkerPortalExperiment | null; exporting: boolean; closeExport: () => void }) {
  const [lastRecorded, setLastRecorded] = useState(false);
  const [sourceSnapshot, setSnapshot] = useState<WalkerLiveSnapshot | null>(null);
  const snapshot = useMemo(() => sourceSnapshot && experiment ? scopeWalkerSnapshot(sourceSnapshot, experiment) : sourceSnapshot, [sourceSnapshot, experiment]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSensorIds, setSelectedSensorIds] = useState<Set<number>>(new Set());
  const [selectedSeriesName, setSelectedSeriesName] = useState<string | null>(null);
  const [timeWindow, setTimeWindow] = useState(fullTimeWindow);
  const { graphExpanded, setGraphExpanded, dashboardMainRef } = useExpandedGraph();
  const [potsOpen, setPotsOpen] = useState<boolean | null>(null);
  const [split, setSplit] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  // Ages keep advancing while requests fail, so a failed check never leaves "Current" on screen.
  const nowMs = usePageClock();
  const initializedSelection = useRef(false);
  const mountedRef = useRef(true);
  const requestRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    // Only the newest request may update the view; a late answer from an earlier one is dropped.
    const request = ++requestRef.current;
    try {
      const nextSnapshot = await loadWalkerTraceSnapshot(userId, lastRecorded);
      if (!mountedRef.current || request !== requestRef.current) return;
      setSnapshot(nextSnapshot);
      setError(null);
      setCheckedAt(new Date().toISOString());
      if (!initializedSelection.current) {
        setSelectedSensorIds(new Set(
          nextSnapshot.sensors.filter(sensor => !experiment || experiment.sensor_ids.includes(sensor.source_sensor_id)).map(sensor => sensor.source_sensor_id),
        ));
        initializedSelection.current = true;
      }
    } catch (nextError) {
      if (!mountedRef.current || request !== requestRef.current) return;
      const accessDenied = isWalkerAccessDenied(
        nextError as { code?: string; message?: string },
      );
      setError(
        accessDenied
          ? "Access to Walker is required."
          : "Walker live telemetry is temporarily unavailable.",
      );
    } finally {
      if (mountedRef.current && request === requestRef.current) setLoading(false);
    }
  }, [lastRecorded, userId, experiment]);

  useEffect(() => {
    setLoading(true);
    setSnapshot(null);
    setTimeWindow(fullTimeWindow);
    void refresh();
    // Paused while the tab is hidden; one refresh on return if a poll was missed.
    return scheduleVisiblePolling(refresh, walkerLivePollMs);
  }, [refresh]);

  const freshness = useMemo(
    () => snapshot ? walkerFreshness(snapshot, nowMs) : null,
    [nowMs, snapshot],
  );

  const sensors = useMemo(() => snapshot?.sensors ?? [], [snapshot]);
  const report = useMemo<PortalExperiment | null>(() => experiment ? ({
    id: experiment.id, name: experiment.name, startedAt: experiment.started_at, shortDescription: "", mode: "observation", groupNames: [],
    pairingNames: sensors.map(s => s.source_pairing_name),
    assignments: sensors.map(s => ({pairing_name: s.source_pairing_name, zone: 0, pot_number: s.position_number ?? s.source_sensor_id,
      sensor_key_snapshot: s.sensor_key, crop: null, treatment: null, block: null, substrate: null, target_vwc_percent: null, measurement_interval_minutes: null})),
  }) : null, [experiment, sensors]);
  const allSensorIds = useMemo(
    () => sensors.map((sensor) => sensor.source_sensor_id),
    [sensors],
  );
  const series = useMemo(
    () => snapshot ? walkerChartSeries(snapshot) : [],
    [snapshot],
  );
  const seriesBySensor = useMemo(
    () => new Map(
      series.map((item) => [
        Number(item.name.replace("walker-sensor-", "")),
        item,
      ]),
    ),
    [series],
  );
  const visibleNames = useMemo(
    () => new Set(
      Array.from(selectedSensorIds, (sensorId) => `walker-sensor-${sensorId}`),
    ),
    [selectedSensorIds],
  );
  const timeBounds = useMemo<TimeBounds | null>(() => {
    if (!snapshot) return null;
    const startMs = Date.parse(snapshot.range_start);
    const endMs = Date.parse(snapshot.range_end);
    return Number.isFinite(startMs) && Number.isFinite(endMs)
      ? { startMs, endMs }
      : null;
  }, [snapshot]);
  const visibleSeries = useMemo(
    () => filterSeriesByTime(series, timeBounds, timeWindow),
    [series, timeBounds, timeWindow],
  );
  const boardGroups = useMemo(() => walkerSensorsByBoard(sensors), [sensors]);

  const panelOpen = potsOpen ?? (sensors.length > 0 && sensors.length <= 24 && window.matchMedia("(min-width: 761px)").matches);
  const domain = overlayTimeBounds(timeBounds, timeWindow);
  const panels = boardGroups.map(([board, group]) => ({id: board, label: board, targetLines: [],
    names: new Set(group.filter(p => selectedSensorIds.has(p.source_sensor_id)).map(p => `walker-sensor-${p.source_sensor_id}`))}));
  function toggleSensor(id: number) {
    setSelectedSensorIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setSelectedSeriesName(`walker-sensor-${id}`);
  }
  return <>
      {error ? (
        <div className="banner error" role="alert">
          <AlertTriangle size={18} />
          {snapshot ? `${error} Showing the readings loaded earlier.` : error}
          <button type="button" className="header-action" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      ) : null}

      {snapshot && freshness ? (
        <MeasurementStatusBar
          freshness={freshness}
          checkedAt={checkedAt}
          refreshing={false}
          reportingPots={snapshot.current_sensor_count}
          totalPots={snapshot.expected_sensor_count}
          fetchError={error}
        />
      ) : null}
      {snapshot && (lastRecorded || !series.some((item) => item.points.length > 0)) ? (
        <div className="px-notice px-toolbar" role="status">
          <span>{lastRecorded ? `Recorded window · ${formatMeasurementTime(snapshot.range_start)} to ${formatMeasurementTime(snapshot.range_end)}` : "No readings in the current window."}</span>
          <button className="px-button" onClick={() => setLastRecorded((current) => !current)}>{lastRecorded ? "Back to current window" : "View last recorded data"}</button>
        </div>
      ) : null}
      <section ref={dashboardMainRef} className={`dashboard-main has-top-pots ${graphExpanded ? "is-expanded" : ""}`}>
        <section className="chart-card">
          <div className="chart-tools px-experiment-tools">
            <TracePotsButton open={panelOpen} count={visibleNames.size} onClick={() => setPotsOpen(!panelOpen)} />
            <div className="px-chart-actions">
              <div className="chart-view-toggle" aria-label="Graph view"><button type="button" className="is-selected" aria-pressed>VWC</button></div>
              {panels.length > 1 && <button type="button" className={`px-split-toggle ${split ? "is-selected" : ""}`} aria-pressed={split} onClick={() => setSplit(!split)}><LayoutGrid size={15} />By group</button>}
              <button className="expand-button" type="button" aria-label={graphExpanded ? "Close expanded graph" : "Expand graph"} onClick={() => setGraphExpanded(!graphExpanded)}>
                {graphExpanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
            </div>
          </div>
          <aside id="experiment-pots" aria-label="Pots" hidden={!panelOpen} className={`control-panel px-pots-panel ${panelOpen ? "is-open" : ""}`}>
            <div className="px-pots-body">
              <section className="px-trace-controls"><div className="px-trace-actions">
                <button className="px-button is-small" onClick={() => setSelectedSensorIds(new Set(allSensorIds))}>Show all</button>
                <button className="px-button is-small" onClick={() => setSelectedSensorIds(new Set())}>Hide all</button>
                <SavedTraceViews scope={JSON.stringify([userId, "walker", experiment?.id ?? "all"])} experiment={{}} names={series.map(p => p.name)} visible={[...visibleNames]} bounds={timeBounds} window={timeWindow}
                  onApply={(names, window) => {setSelectedSensorIds(new Set(names.map(name => Number(name.slice("walker-sensor-".length))))); setTimeWindow(window); setSelectedSeriesName(null);}} />
              </div></section>
          {boardGroups.map(([board, boardSensors]) => {
            const allVisible = boardSensors.every((sensor) =>
              selectedSensorIds.has(sensor.source_sensor_id),
            );
            return (
              <section className="pot-group" key={board}>
                <div className="pot-group-head">
                  <h3>{board}</h3>
                  <button
                    type="button"
                    className={`group-toggle ${allVisible ? "is-on" : ""}`}
                    aria-label={`${allVisible ? "Hide" : "Show"} all sensors on ${board}`}
                    onClick={() => {
                      setSelectedSensorIds((current) => {
                        const next = new Set(current);
                        for (const sensor of boardSensors) {
                          if (allVisible) next.delete(sensor.source_sensor_id);
                          else next.add(sensor.source_sensor_id);
                        }
                        return next;
                      });
                      setSelectedSeriesName(null);
                    }}
                  >
                    <span />
                  </button>
                </div>
                <div>
                  {boardSensors.map((sensor: WalkerLiveSensor) => {
                    const chartItem = seriesBySensor.get(sensor.source_sensor_id);
                    const latestValue = latestPoint(chartItem)?.value ?? null;
                    const sensorFreshness = measurementFreshness({ measuredAt: sensor.latest_reading_at, nowMs });
                    const showAge = sensor.latest_reading_at != null && sensorFreshness.state !== "current";
                    const visible = selectedSensorIds.has(sensor.source_sensor_id);
                    const colorSeed = sensor.position_number ?? sensor.source_sensor_id;
                    return (
                      <button
                        key={sensor.source_sensor_id}
                        type="button"
                        className={`pot-toggle ${visible ? "is-on" : ""} ${
                          selectedSeriesName === chartItem?.name ? "is-selected-pot" : ""
                        }`}
                        aria-pressed={visible}
                        onClick={() => toggleSensor(sensor.source_sensor_id)}
                        aria-label={`${sensor.display_label}, ${describeVwcReading(latestValue)}, ${sensorFreshness.detail}`}
                        title={sensor.latest_reading_at ? `${formatMeasurementTime(sensor.latest_reading_at)} · ${sensorFreshness.detail}` : "No live reading"}
                      >
                        <span
                          className="color-dot"
                          style={{ background: colorForPotNumber(colorSeed) }}
                        />
                        <span className="pot-reading">
                          <b>{sensor.display_label}</b>
                          <strong>{formatVwcReading(latestValue)}</strong>
                          {showAge ? <span className="pot-age">{formatAge(sensorFreshness.ageMs)}</span> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
            </div>
          </aside>
          <section className="chart-panel-main" aria-label="Walker VWC observation chart">
            {split && panels.length > 1
              ? <SplitTraceGraphs panels={panels} series={visibleSeries} selectedName={selectedSeriesName} onSelectSeries={setSelectedSeriesName} loading={loading && !snapshot} xDomain={domain} describeTarget={() => null} />
              : <SensorCanvasChart series={visibleSeries} visibleNames={visibleNames} selectedName={selectedSeriesName}
                viewMode="traces" onSelectSeries={setSelectedSeriesName} loading={loading && !snapshot} xDomain={domain} />}
          </section>
          <div className="chart-bottom-controls">
            <TimeRangeControl bounds={timeBounds} value={timeWindow} onChange={setTimeWindow} />
          </div>
        </section>
      </section>
      {exporting && report && snapshot && <ExperimentExport experiment={report} pairings={emptyPairings} readings={emptyReadings}
        projectId={walkerProjectId} deviceId={walkerDeviceId} nowMs={nowMs} loadedWindowMs={72 * 3600000}
        initialNames={sensors.filter(sensor => selectedSensorIds.has(sensor.source_sensor_id)).map(sensor => sensor.source_pairing_name)}
        initialWindow={domain ?? undefined} onClose={closeExport} />}
    </>;
}
