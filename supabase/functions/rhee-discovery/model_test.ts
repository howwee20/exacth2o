import { clearResponse, rankResponses, type Sample } from "./model.ts";
const readings = (values: number[]): Sample[] =>
  values.map((raw, t) => ({
    raw,
    t,
    v: 100.68 - .1289 * raw + .00004 * raw * raw,
  }));
Deno.test("Rhee dry probes retain small sustained responses above their own noise", () => {
  const before = {
    I: readings([1818.09, 1818.57, 1818.66]),
    H: readings([1834.42, 1834.48, 1834.38]),
  };
  const after = {
    I: readings([1832.39, 1831.57, 1831.48]),
    H: readings([1837.9, 1838.41, 1839.36]),
  };
  const ranked = rankResponses(before, after, ["H", "I"]);
  if (
    clearResponse(ranked, true)?.key !== "I" || ranked[0].delta >= .5 ||
    before.I.some((s) => s.v >= 0)
  ) throw Error("Small dry-probe response should match");
  if (clearResponse(ranked, false)) {
    throw Error("Coverage gap cannot confirm the leading probe");
  }
});
Deno.test("small ambiguous and transient rises are visible and remain unresolved", () => {
  const before = {
    A: readings([1800, 1800.1, 1799.9]),
    B: readings([1800, 1800.1, 1799.9]),
  };
  const tied = rankResponses(before, {
    A: readings([1801, 1801, 1801]),
    B: readings([1800.9, 1800.9, 1800.9]),
  }, ["A", "B"]);
  if (tied.length !== 2 || clearResponse(tied, true)) {
    throw Error("Similar small rises must remain visible and unresolved");
  }
  const transient = rankResponses(before, { A: readings([1830, 1830, 1800]) }, [
    "A",
  ]);
  if (clearResponse(transient, true)) {
    throw Error("A transient rise cannot confirm a pairing");
  }
});

// A labeled physical positive: on 2026-12-01 the operator opened pot 1's outlet for 5 s while every
// candidate probe was being read. The label comes from the valve time and the pot number, not the readings.
const live = JSON.parse(Deno.readTextFileSync(new URL("./fixtures/pot1-live-readings-2026-12-01.json", import.meta.url)));
function aroundValve(rename: (key: string) => string = (k) => k) {
  const opened = Date.parse(live.valve.openedAt);
  const before: Record<string, Sample[]> = {}, after: Record<string, Sample[]> = {};
  for (const [key, list] of Object.entries(live.samples as Record<string, [number, number][]>)) {
    const all = list.map(([t, raw]) => ({ t, raw, v: 100.68 - .1289 * raw + .00004 * raw * raw }));
    // The shipped timing: three baseline readings, then three taken at least 60 s after the pulse.
    before[rename(key)] = all.filter((s) => s.t < opened).slice(-3);
    after[rename(key)] = all.filter((s) => s.t >= opened + 60000).slice(0, 3);
  }
  return { before, after, keys: Object.keys(before) };
}
Deno.test("pot 1 positive: the shipped matcher picks the probe that rose after a real 5 s pulse", () => {
  const { before, after, keys } = aroundValve();
  const ranked = rankResponses(before, after, keys);
  const best = clearResponse(ranked, true);
  if (best?.key !== "D30GQN2D:A") throw Error("expected D30GQN2D:A, got " + JSON.stringify(ranked.slice(0, 3)));
  if (!(best.rawDelta > 20 && best.delta > .7)) throw Error("the measured rise should be tens of counts: " + JSON.stringify(best));
  const runnerUp = ranked[1];
  if (runnerUp && runnerUp.delta > .1 * best.delta) throw Error("no neighbour should come close: " + JSON.stringify(runnerUp));
  // Twelve probes were followed through the pulse on the wet board, plus a dry control on the other.
  if (keys.filter((k) => before[k].length === 3 && after[k].length === 3).length !== 13) throw Error("thirteen full series expected");
});
Deno.test("pot 1 positive: the match follows the readings when sensor identities are permuted", () => {
  const names = Object.keys(live.samples);
  // A fixed rotation: every identity is relabelled, so a matcher keyed on names or order would fail.
  const shuffled = Object.fromEntries(names.map((k, i) => [k, names[(i * 7 + 5) % names.length]]));
  if (new Set(Object.values(shuffled)).size !== names.length || shuffled["D30GQN2D:A"] === "D30GQN2D:A") throw Error("bad permutation");
  const { before, after, keys } = aroundValve((k) => shuffled[k]);
  const best = clearResponse(rankResponses(before, after, keys), true);
  if (best?.key !== shuffled["D30GQN2D:A"]) throw Error("the match must move with the data: " + best?.key);
});
Deno.test("pot 1 positive: without the wet board the same pulse stays unresolved", () => {
  // What November 25 looked like: only D30GQN2E answered. No survivor may be endorsed.
  const { before, after, keys } = aroundValve();
  const visible = keys.filter((k) => k.startsWith("D30GQN2E:"));
  const ranked = rankResponses(before, after, visible);
  if (clearResponse(ranked, true)) throw Error("a dry bystander must not match: " + JSON.stringify(ranked[0]));
});

import { inspectWindow, isolatedResponse } from "./window-review.ts";

// Recorded-time pattern in milliseconds, independent of probe names or pot order.
function timedTrial(pot: number, rise: number[], first = 1_000_000 + pot * 900_000) {
  const eligible = ["x:B","x:b","y:d","x:f","x:D"];
  const point = (c: number, d=0) => ({v:9+d, c, t:c+12, raw:1800+d*60});
  const byKey = (get:(k:string) => ReturnType<typeof point>[]) =>
    Object.fromEntries(eligible.map(k => [k,get(k)]));
  return {
    pot, seconds:7, single:false, command:"c"+pot, openedAt:first, closedAt:first+7000,
    queuedAt:first-1000, acknowledgedAt:first+8600, baselinePasses:2, comparisonPasses:2,
    recheckAt:first+67000, eligible,
    before:byKey(()=>[point(first-170000),point(first-80000)]),
    after:byKey(k=>rise.map((d,j)=>point(first+[86000,300000,750000,970000,1170000,1390000][j],k==="x:b"?d:0))),
  };
}
function isolatedTrial(prior=timedTrial(1,[0,0,0]), next=timedTrial(2,[.6,.5])) {
  const windows=new Map<number,NonNullable<ReturnType<typeof inspectWindow>>>();
  for (const t of [prior,next]) {
    const w=inspectWindow(t);
    if(w)windows.set(t.pot,w);
  }
  return isolatedResponse({match:{name:"B",pot:2,sensorKey:"x:b",valveKey:"0x20:2",delta:.5},
    reason:"Matched",sources:[1]}, windows);
}
Deno.test("a verified late negative clears only an isolated two-pass candidate",()=>{
  if (!isolatedTrial()) throw Error("complete late negative held a distinct match");
  const rejected = [
    timedTrial(1,[0,0]), timedTrial(1,[0,.11,0]), timedTrial(1,[.02,.032,.038]),
    timedTrial(1,[0,0,.05]),timedTrial(1,[0,0,0],1_200_000+900_000)
  ];
  for(const t of rejected) if(isolatedTrial(t))throw Error("uncertain negative accepted");
  for(const fault of ["silent","stale","partial","short","missing","early","raw","timing","duplicate","gap"]){
    const t=timedTrial(1,[0,0,0]), k="x:B", points=t.after[k];
    if(fault==="silent")delete t.after[k];
    if(fault==="stale")points[1].c=points[0].c;
    if(fault==="partial")points.pop();
    if(fault==="short")for(const a of Object.values(t.after))a[2].c=t.closedAt+605000;
    if(fault==="missing")t.before[k].pop();
    if(fault==="early")points[0].c=t.openedAt-5;
    if(fault==="raw")points[1].raw=0;
    if(fault==="timing")t.closedAt+=1000;
    if(fault==="duplicate")t.eligible[0]=t.eligible[1];
    if(fault==="gap")t.eligible.splice(1,1);
    if(isolatedTrial(t))throw Error(fault+" not held");
  }
  const rival=timedTrial(2,[.6,.5]);
  rival.after["x:B"][0].v+=.12;
  if(isolatedTrial(undefined,rival))throw Error("early peer spike missed");
  for (const changes of [[0,.6,.5],[.6,0],[.5,.2],[.04,.03]]) {
    if(isolatedTrial(undefined,timedTrial(2,changes)))throw Error("incorrect response promoted");
  }
});
Deno.test("subthreshold patterns are diagnostics only and require separation from peers",()=>{
  for(const changes of [[.016,.020,.034],[.010,.016,.039],[.056,.055,.052,.048,.043,.036]]){
    const t=timedTrial(1,changes), w=inspectWindow(t);
    if(w?.winner || w?.weak?.key!=="x:b" || w.weak.sustained!==(changes.length>3))
      throw Error("wrong diagnostic");
    t.after["x:B"]=structuredClone(t.after["x:b"]);
    if(inspectWindow(t)?.weak)throw Error("competing response mislabelled");
  }
  for (const changes of [[0,0,.046],[.03,.03,-.01],[.01,.012,.015]]) {
    if(inspectWindow(timedTrial(1,changes))?.weak)throw Error("noise shown as weak response");
  }
});
