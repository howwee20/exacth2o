// Plays the saved December 1 Rhee readings through the real AutoPair screen. Nothing here reaches a
// server or a controller: every request is answered from the saved file, and no action is accepted.
import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useState } from "react";
import { DiscoveryPanel, type DiscoveryRun } from "../src/RheeDiscovery";
import { ProductHeader } from "../src/product/ProductHeader";
import saved from "./fixtures/rhee-autopair-2026-12-01.json";
import "../src/styles.css";
import "../src/settingsChrome.css";
import "../src/product/product.css";

const params = new URLSearchParams(location.search);
// Two finished runs. "missed": five pots did not pair, each with its reason. "flagged": pot 10's valve
// close was not confirmed, so the run ended there and pots 11 and 12 were never tested.
const valve = params.get("state") === "flagged";
const held = params.get("state") === "held";
const example = valve || held || params.get("state") === "missed";
const reasons: Record<number, string> = valve ? { 8: "No VWC rise", 9: "Multiple probes rose", 10: "Valve close not confirmed" }
  : { 8: "No VWC rise", 9: "Multiple probes rose", 10: "Sensor conflict", 11: "Sensor conflict", 12: "Missing reading from D30GQN2E:J" };
const events = saved.events, samples = saved.samples as unknown as Record<string, [number, number, number?][]>;
const start = events[0].at - 12 * 60000;
const end = Math.max(...Object.values(samples).map(list => list[list.length - 1][0]));
let now = params.get("play") === "0" || example ? end : start;
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.includes("/rhee-discovery")) return Response.json([]);
  const text = input instanceof Request ? await input.clone().text() : String(init?.body ?? "{}");
  const action = JSON.parse(text || "{}").action;
  if (action === "graph") return Response.json({ asOf: now, coefficients: saved.coefficients, keys: Object.keys(samples),
    events: events.filter(e => e.at <= now),
    samples: Object.fromEntries(Object.entries(samples).map(([key, list]) => [key, list.filter(p => p[0] <= now)])) });
  return Response.json({ trace: null, coverage: null, run: null });
};
// The screen asks for history every 15 seconds. Replay compresses hours into seconds, so it asks faster.
const realInterval = window.setInterval.bind(window);
window.setInterval = ((run: TimerHandler, ms?: number, ...rest: unknown[]) => realInterval(run, ms === 15000 ? 250 : ms, ...rest)) as typeof window.setInterval;
function Replay() {
  const [at, setAt] = useState(now);
  useEffect(() => {
    if (now >= end) return;
    const timer = setInterval(() => {
      now = Math.min(end, now + 6 * 60000);
      setAt(now);
      if (now >= end) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, []);
  const run = useMemo<DiscoveryRun>(() => {
    const opened = events.filter(e => e.at <= at), latest = opened.at(-1);
    // A saved match appears ten minutes after its pot's last opening; the run did not record the moment.
    const matches = saved.matches.filter(m => { const mine = opened.filter(e => e.pot === m.pot).at(-1); return mine && at - mine.at > 10 * 60000; });
    const testing = latest && !matches.some(m => m.pot === latest.pot);
    return { id: "replay", owner: example, workerVersion: 2, sequence: true, status: at < end ? "running" : "review", phase: testing ? "observe" : "baseline",
      setup: saved.setup as DiscoveryRun["setup"], message: "", finished: matches.length, pot: testing ? latest.pot : saved.setup.pots.find(p => !matches.some(m => m.pot === p.pot))?.pot, pulse: { seconds: 10, single: 10 },
      matches, missing: [], evidence: {}, ...(example ? { status: "review", phase: "review", pot: undefined, continueOnMiss: true, retryRevision: 1, pendingPots: held ? [9, 10, 11, 12] : [], missing: [8, 9, 10, 11, 12],
        message: "7 of 12 pots matched.", unconfirmed: valve ? [{ pot: 10, at: end, why: "Output timing" }] : [],
        evidence: Object.fromEntries(Object.entries(reasons).map(([pot, reason]) => [pot, { rises: [], reason }])) } : {}) };
  }, [at]);
  return <main className="px-shell">
    <ProductHeader onFindPot={() => {}} onSignOut={() => {}} />
    <div className="px-page px-new-experiment-page"><section className="experiment-builder is-simple"><div className="experiment-builder-review">
      <DiscoveryPanel run={run} busy={false} onAction={example ? (action, extra) => { document.title = action + " " + JSON.stringify(extra ?? {}); } : undefined} />
    </div></section>
    <p style={{ margin: "10px 2px", font: "13px system-ui", color: "#5d6b63" }}>{example ? "Example of a finished run" : "Replay of December 1 readings"} · no valve is connected</p></div>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Replay />);
