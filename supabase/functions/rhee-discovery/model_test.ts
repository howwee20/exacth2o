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
