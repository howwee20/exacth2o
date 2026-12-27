import { type CSSProperties } from "react";
import { fixed } from "./countText";
import { autoPairColor } from "./autoPairColors";
import { type DiscoveryRun } from "./RheeDiscovery";

type PotState = "matched" | "testing" | "flagged" | "waiting";
const stateText: Record<PotState, string> = { matched: "paired", testing: "testing now", flagged: "flagged", waiting: "not tested" };

function potState(run: DiscoveryRun, pot: number): PotState {
  if (run.matches.some(m => m.pot === pot)) return "matched";
  // In a replay a reason is final: the frame after a pot's last scan shows it flagged, not under test.
  if (run.status === "running" && run.phase !== "monitor" && run.pot === pot && !(run.replay && run.evidence?.[pot])) return "testing";
  return run.evidence?.[pot] || run.unconfirmed?.some(u => u.pot === pot) ? "flagged" : "waiting";
}

/** Which of the four steps the pot under test is on. */
function stepOf(run: DiscoveryRun) {
  if (run.phase === "baseline") return 0;
  if (run.phase === "pulse" || run.phase === "receipt") return 1;
  if (run.phase === "soak" || (run.recheckAt != null && run.recheckAt > Date.now())) return 2;
  return 3;
}

/** The pot being tested, the four steps, one chip per pot, and at the end the pots that paired and the ones that did not. */
export function AutoPairProgress({ run, busy, onAction, onPot, onUse }: {
  run: DiscoveryRun; busy: boolean;
  onAction?: (action: string, extra?: Record<string, unknown>) => void; onPot: (pot: number) => void; onUse?: () => void;
}) {
  const pots = run.setup.pots, total = pots.length;
  if (!total) return null;
  const seconds = run.pulse?.seconds ?? 7;
  const active = run.status === "running" && run.phase !== "monitor";
  const paired = run.matches.length;
  const valveDoubt = (run.unconfirmed ?? []).map(u => u.pot);
  const ended = run.status === "review";
  const open = pots.map(p => p.pot).filter(pot => !run.matches.some(m => m.pot === pot));
  // An older run that paused on a pot kept its reason in the run's message.
  const paused = ended && !run.continueOnMiss && run.message && !/^Autopair stopped/.test(run.message) ? run.pot ?? open.find(pot => run.missing.includes(pot)) : undefined;
  // Pots that were tried and have no sensor, in pot order. The rest of the unpaired pots were never tested.
  const flagged = open.filter(pot => valveDoubt.includes(pot) || !!run.evidence?.[pot] || pot === paused);
  const untested = ended ? open.filter(pot => !flagged.includes(pot)) : [];
  const doubted = open.filter(pot => valveDoubt.includes(pot));
  const pending = new Set(run.pendingPots);
  // Count only outlets that the worker will pulse. A later response may be
  // verified by retrying its source without watering the later pot again.
  const others = open.filter(pot => !valveDoubt.includes(pot) && !pending.has(pot) &&
    (!run.continueOnMiss || run.missing.includes(pot)));
  // A close left unconfirmed in this run: nothing else is pulsed until that pot is tested again.
  const blocking = (run.unconfirmed ?? []).some(u => !u.carried && open.includes(u.pot));
  const complete = ended && paired === total;
  const proposals = run.matches.filter(m => run.reviewPots?.includes(m.pot));
  const review = ended && proposals.length > 0;
  const approval = review ? { reviewRevision: run.retryRevision } : {};
  const proceed = (review ? "Confirm and continue with " : "Continue with ") + paired + (paired === 1 ? " pot" : " pots");
  const step = stepOf(run), pass = run.message?.match(/^(?:Baseline|Confirmation) ([12])\/2/)?.[1];
  const steps = ["Baseline", `Water ${seconds} s`, "Wait 60 s", "Scan"];
  const now = active
    ? "Pot " + run.pot + " · " + (run.waitUntil && run.waitUntil > Date.now() ? "Baseline at " + new Date(run.waitUntil).toLocaleTimeString() : run.settling ? "Rechecking" : run.scan?.holdUntil && run.scan.holdUntil > Date.now() ? "Reader retrying" :
      step === 2 && run.recheckAt ? "Scan at " + new Date(run.recheckAt).toLocaleTimeString() : steps[step] + (pass && step !== 1 ? " " + pass + "/2" : ""))
    : run.status === "applying" ? "Saving" : run.status === "ready" ? "Paired" : ended ? (review ? "Review matches" : complete ? "Paired" : /^Autopair stopped/i.test(run.message) ? "Stopped" : "Review results") : "AutoPair";
  const reason = (pot: number) => {
    if (pending.has(pot)) return "Waiting for an earlier pot to be verified";
    const evidence = run.evidence?.[pot], weak = evidence?.weak;
    if (weak && evidence.reason === "No VWC rise") {
      return (weak.sustained ? "Sustained low rise" : "Weak signal") + " on " + weak.key +
        " · peak +" + fixed(weak.peak, 3) + " VWC points · below the pairing threshold";
    }
    return evidence?.reason ?? (valveDoubt.includes(pot) ? "Valve close not confirmed" :
      pot === paused ? run.message!.replace(/\.$/, "") : "No match");
  };
  const tested = paired + flagged.length;
  return <section className="ap-progress" aria-label="AutoPair progress">
    <div className="ap-line">
      <p role="status"><b>{now}</b><span>{paired}/{total} {(active || ended) && proposals.length ? "matched" : "paired"}</span>{flagged.length > 0 && <span>{flagged.length} flagged</span>}{!!run.flagged?.length && <span>{run.flagged.length} left out</span>}</p>
      {active && onAction && (run.owner || run.canClose) &&
        <button type="button" className="px-button is-small" disabled={busy} aria-label="Stop Autopair" onClick={() => onAction("stop")}>Stop</button>}
    </div>
    {active && proposals.length > 0 && <p role="status">{proposals.length === 1 ? "One match needs" : proposals.length + " matches need"} review before saving.</p>}
    {run.handsOff && (active || run.status === "applying") && <p role="status">You can close this tab. The experiment starts when every match is verified.</p>}
    {run.handoffError && !complete && <p role="alert">{run.handoffError}</p>}
    <div className="ap-bar" role="progressbar" aria-label="Pots tested" aria-valuemin={0} aria-valuemax={total} aria-valuenow={tested}>
      <i style={{ width: `${(100 * paired) / total}%` }} /><i data-state="flagged" style={{ width: `${(100 * flagged.length) / total}%` }} />
    </div>
    {active && <ol className="ap-steps" aria-label={`Pot ${run.pot}`}>{steps.map((label, n) =>
      <li key={label} data-state={n < step ? "done" : n === step ? "now" : "next"} aria-current={n === step ? "step" : undefined}>{label}</li>)}</ol>}
    <ol className="ap-pots">{pots.map(({ pot }) => {
      const state = potState(run, pot), match = run.matches.find(m => m.pot === pot);
      const proposed = (active || ended) && state === "matched" && run.reviewPots?.includes(pot);
      const detail = match ? match.sensorKey.slice(match.sensorKey.lastIndexOf(":") + 1) : "";
      return <li key={pot}><button type="button" data-state={state} style={{ "--pot": autoPairColor(pots, pot) } as CSSProperties}
        aria-label={`Pot ${pot}, ${proposed ? "proposed match" : stateText[state]}${match ? ` to ${match.sensorKey}` : state === "flagged" ? `, ${reason(pot)}` : ""}`}
        title={match ? `${match.sensorKey} · +${fixed(match.delta, 2)} VWC points` : state === "flagged" ? reason(pot) : stateText[state]}
        onClick={() => onPot(pot)}><i aria-hidden="true" /><b>{pot}</b>{detail && <span>{detail}</span>}</button></li>;
    })}</ol>
    {review && <div className="ap-flagged">
      <p>Verify these probe responses before saving the pairings and continuing setup.</p>
      {proposals.some(m => run.evidence?.[m.pot]?.isolated) && <p>AutoPair detected distinct responses after earlier pots showed no rise. Check the traces for delayed water before confirming.</p>}
      <ul aria-label="Proposed matches">{proposals.map(m => <li key={m.pot}>
        <b>Pot {m.pot}</b><span>{m.sensorKey} · +{fixed(m.delta, 2)} VWC points</span>
      </li>)}</ul>
    </div>}
    {ended && open.length > 0 && <div className="ap-flagged">
      <ul aria-label="Flagged pots">{flagged.map(pot => <li key={pot}><b>Pot {pot}</b><span>{reason(pot)}</span></li>)}
        {untested.length > 0 && <li><b>{untested.length === 1 ? "Pot " + untested[0] : untested.length + " pots"}</b><span>Not tested</span></li>}</ul>
      {pending.size > 0 && <p>{pending.size === 1 ? "One reading is" : pending.size + " readings are"} on hold. Retry checks the earlier pots first.</p>}
      {onAction && run.owner && <div>
        {/* A valve whose close was not confirmed is tested again only by name, and before anything else. */}
        {blocking && others.length > 0 && <p>After a confirmed close, AutoPair will resume the remaining {others.length === 1 ? "pot" : others.length + " pots"}.</p>}
        {doubted.map(pot => <button key={pot} type="button" className="px-button is-small" disabled={busy}
          onClick={() => onAction("retry", { repulse: [pot] })}>Test pot {pot} again</button>)}
        {!blocking && others.length > 0 && <button type="button" className="px-button is-small" disabled={busy}
          onClick={() => onAction("retry")}>{untested.length ? "Resume" : "Retry"} {others.length === 1 ? "pot " + others[0] : others.length + " pots"}</button>}
        {paired > 0 && run.continueOnMiss && <button type="button" className="px-button is-small is-primary" disabled={busy}
          onClick={() => onAction("apply", { matched: true, ...approval })}>{proceed}</button>}
      </div>}
    </div>}
    {!!run.flagged?.length && !ended && run.status !== "running" && <ul className="ap-flagged-list" aria-label="Pots left out">
      {run.flagged.map(f => <li key={f.pot}><b>Pot {f.pot}</b><span>{f.reason}</span></li>)}</ul>}
    {onAction && run.owner && complete && <div className="ap-done">
      {!!run.message && !/Review the results|pots matched/.test(run.message) && <p role="alert">{run.message}</p>}
      <button type="button" className="px-button is-small is-primary" disabled={busy} onClick={() => onAction("apply", approval)}>{proceed}</button></div>}
    {onUse && run.owner && run.status === "ready" && <div className="ap-done">
      <button type="button" className="px-button is-small is-primary" disabled={busy} onClick={onUse}>Create experiment</button></div>}
  </section>;
}
