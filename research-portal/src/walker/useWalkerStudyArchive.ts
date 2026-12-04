import { useCallback, useEffect, useState } from "react";
import type { TimeBounds } from "../portalTypes";
import type { SensorReading } from "../types";
import { loadReadingSlices } from "../useExperimentReadings";
import { walkerDeviceId, walkerProjectId } from "../walkerObservation";

type Result = { key: string; readings: SensorReading[]; loading: boolean; progress: number; error: string | null };
const none: SensorReading[] = [];
// Finished reads for the signed-in account, in memory only, so switching between traces and history does not read twice.
const held = new Map<string, SensorReading[]>();
let owner: string | null | undefined;

/**
 * Stored Walker readings for the part of a study the live window does not cover. Read once per
 * study and window, in time slices, newest first; the graph fills in as they arrive.
 */
export function useWalkerStudyArchive(studyId: string | null, pairingNames: readonly string[], window: TimeBounds | null, userId?: string | null) {
  const names = pairingNames.slice().sort().join("\n");
  const key = studyId && window && names ? JSON.stringify([userId ?? null, studyId, window.startMs, window.endMs, names]) : null;
  const [result, setResult] = useState<Result | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!key || !window) return;
    if (owner !== userId) { held.clear(); owner = userId; }
    const ready = held.get(key);
    if (ready) { setResult({ key, readings: ready, loading: false, progress: ready.length, error: null }); return; }
    const controller = new AbortController();
    let active = true, shown = none;
    setResult({ key, readings: none, loading: true, progress: 0, error: null });
    void loadReadingSlices({ walkerArchive: true, projectId: walkerProjectId, deviceId: walkerDeviceId, pairingNames: names.split("\n"),
      startMs: window.startMs, endMs: window.endMs, signal: controller.signal }, 10 * 60_000, (rows, progress) => {
      if (!active) return;
      if (rows) shown = rows;
      setResult(old => old && old.key === key ? { ...old, readings: shown, progress } : old);
    }).then(readings => {
      if (!active) return;
      held.set(key, readings);
      while (held.size > 2) held.delete(held.keys().next().value!);
      setResult({ key, readings, loading: false, progress: readings.length, error: null });
    }).catch((failure: unknown) => {
      controller.abort();
      if (active) setResult({ key, readings: shown, loading: false, progress: 0, error: failure instanceof Error ? failure.message : "Could not load stored readings." });
    });
    return () => { active = false; controller.abort(); };
    // The window is identified by its bounds, which are part of the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt, userId]);
  const current = key && result?.key === key ? result : null;
  return { readings: current?.readings ?? none, loading: key ? current?.loading ?? true : false, progress: current?.progress ?? 0, error: current?.error ?? null, retry };
}
