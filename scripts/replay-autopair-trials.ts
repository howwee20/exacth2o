// Offline diagnostic. Input is a privately exported pulse-trials.json. The field answer is
// read only by the caller after scoring and never changes the rank or the automated verdict.
import {
  clearResponse,
  rankResponses,
  type Sample,
} from "../supabase/functions/rhee-discovery/model.ts";

type Row = { key: string; at: string; began: string; raw: number; vwc: number };
export type Trial = {
  target: { pot: number };
  receipt: { status: string; startedAt: string; closedAt: string };
  window_end: string;
  reporting_before_first_pulse: string[];
  reserved_before: string[];
  baseline: Row[];
  observations: Row[];
};
export function replay(t: Trial, previousClose?: number) {
  const opened = Date.parse(t.receipt.startedAt),
    closed = Date.parse(t.receipt.closedAt),
    end = Date.parse(t.window_end);
  if (
    t.receipt.status !== "closed" ||
    ![opened, closed, end].every(Number.isFinite) ||
    !(opened < closed && closed < end)
  ) throw Error("Missing or inconsistent closed pulse receipt");
  const reporting = [...new Set(t.reporting_before_first_pulse)];
  const reserved = new Set(t.reserved_before);
  function samples(rows: Row[], key: string, post: boolean): Sample[] {
    const at = new Map<number, Sample>();
    for (const row of rows) {
      const start = Date.parse(row.began), c = Date.parse(row.at);
      if (
        row.key !== key || !Number.isFinite(c) || !Number.isFinite(start) ||
        start > c ||
        !Number.isFinite(row.raw) || row.raw <= 0 || !Number.isFinite(row.vwc)
      ) continue;
      if (post ? start < opened || c <= closed || c >= end : c >= opened) {
        continue;
      }
      at.set(c, { v: row.vwc, raw: row.raw, c, t: c });
    }
    return [...at.values()].sort((a, b) => a.t - b.t);
  }
  const pre = Object.fromEntries(
    reporting.map((k) => [k, samples(t.baseline, k, false).slice(-3)]),
  );
  const post = Object.fromEntries(
    reporting.map((k) => [k, samples(t.observations, k, true)]),
  );
  const paired = reporting.filter((k) => pre[k].length && post[k].length);
  const available = paired.filter((k) => !reserved.has(k));
  // This describes the largest observed change from the last baseline. It is not an
  // assignment. An unsampled competitor might have risen by more.
  const leads = available.map((key) => {
    const base = pre[key].at(-1)!;
    return {
      key,
      delta: post[key].at(-1)!.v - base.v,
      firstRiseMs: post[key].find((s) => s.v - base.v >= .3)?.t,
      baselineAfterPreviousPulse: previousClose === undefined
        ? null
        : base.t >= previousClose,
    };
  }).sort((a, b) => b.delta - a.delta || a.key.localeCompare(b.key));
  const top =
    leads[0] && leads[0].delta > 0 && leads[0].delta !== leads[1]?.delta
      ? leads[0]
      : undefined;
  const full =
    reporting.filter((k) => pre[k].length === 3 && post[k].length >= 3).length;
  // Use the production scorer with its full three-pass evidence rule. This is a
  // replay of recorded windows, not a simulation of the native reader or a pulse.
  const ranks = rankResponses(pre, post, reporting);
  const winner = clearResponse(
    ranks,
    reporting.length > 0 && full === reporting.length,
  );
  return {
    pot: t.target.pot,
    reporting: reporting.length,
    comparable: paired.length,
    comparableUnreserved: available.length,
    fullSeries: full,
    suggested: top && top.delta > 0 ? top.key : null,
    lastRisePoints: top && top.delta > 0 ? top.delta : null,
    firstObservedMs: top?.firstRiseMs !== undefined
      ? top.firstRiseMs - opened
      : null,
    baselineAfterPreviousPulse: top?.baselineAfterPreviousPulse ?? null,
    threePassWinner: winner && winner.delta >= .3 && !reserved.has(winner.key)
      ? winner.key
      : null,
  };
}
if (import.meta.main) {
  if (Deno.args.length !== 1) {
    throw Error("Pass an extracted pulse-trials.json file");
  }
  const rows = JSON.parse(
    await Deno.readTextFile(Deno.args[0]),
  ) as (Trial & { accepted_match?: { probe: string } })[];
  const sorted = rows.toSorted((a, b) =>
    Date.parse(a.receipt.startedAt) - Date.parse(b.receipt.startedAt)
  );
  console.log(JSON.stringify(
    sorted.map((t, i) => ({
      ...replay(t, i ? Date.parse(sorted[i - 1].receipt.closedAt) : undefined),
      fieldConfirmed: t.accepted_match?.probe ?? null,
    })),
    null,
    2,
  ));
}
