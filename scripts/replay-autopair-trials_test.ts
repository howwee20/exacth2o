import { replay, type Trial } from "./replay-autopair-trials.ts";
const time = (ms: number) => new Date(1800000000000 + ms).toISOString();
const row = (key: string, ms: number, vwc: number, start = ms) => ({
  key,
  at: time(ms),
  began: time(start),
  raw: 1800 + vwc,
  vwc,
});
function trial(): Trial {
  return {
    target: { pot: 3 },
    receipt: { status: "closed", startedAt: time(0), closedAt: time(5000) },
    window_end: time(95000),
    reporting_before_first_pulse: ["x", "X"],
    reserved_before: [],
    baseline: ["x", "X"].flatMap((k) =>
      [-9000, -6000, -3000].map((ms) => row(k, ms, 1))
    ),
    observations: ["x", "X"].flatMap((k) =>
      [7000, 9000, 67000].map((ms) => row(k, ms, k === "X" ? 4 : 1))
    ),
  };
}
const ok = (test: boolean) => {
  if (!test) throw Error("unexpected diagnostic result");
};
Deno.test("renaming identities moves the result and the measured response delay", () => {
  const t = trial();
  for (const swap of [false, true]) {
    if (swap) {
      for (const r of [...t.baseline, ...t.observations]) {
        r.key = r.key === "x" ? "X" : "x";
      }
    }
    const r = replay(t);
    ok(
      r.suggested === (swap ? "x" : "X") && r.threePassWinner === r.suggested &&
        r.firstObservedMs === 7000,
    );
  }
});
Deno.test("a missing competitor, reserved winner or exact tie never earns an automatic pairing", () => {
  const t = trial();
  t.reporting_before_first_pulse.push("missing");
  ok(replay(t).threePassWinner === null && replay(t).comparable === 2);
  t.reporting_before_first_pulse.pop();
  t.reserved_before = ["X"];
  ok(replay(t).threePassWinner === null && replay(t).suggested === null);
  t.reserved_before = [];
  t.observations = t.observations.map((r) => ({ ...r, raw: 1804, vwc: 4 }));
  ok(replay(t).suggested === null && replay(t).threePassWinner === null);
});
Deno.test("cross-pulse samples, duplicates, and readings from the next outlet cannot create post coverage", () => {
  const t = trial();
  t.observations = [
    row("X", 6000, 30, -1000),
    row("X", 7000, 2),
    row("X", 7000, 2),
    row("X", 95000, 32),
  ];
  const r = replay(t, Date.parse(time(-1000)));
  ok(
    r.comparable === 1 && r.fullSeries === 0 && r.firstObservedMs === 7000 &&
      r.lastRisePoints === 1 && r.baselineAfterPreviousPulse === false,
  );
});

Deno.test("a wet capture during the pulse is visible immediately but cannot confirm before the minute",()=>{
  const t=trial();t.observations.unshift(row("X",2500,4));
  const r=replay(t,undefined,2500);ok(r.suggested==="X"&&r.firstObservedMs===2500&&r.threePassWinner===null);
});
