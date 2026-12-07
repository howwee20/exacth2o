import { useState, type CSSProperties } from "react";
import { fixed } from "./countText";
import { autoPairColor } from "./autoPairColors";
import { stateLabel, type DiscoveryRun } from "./RheeDiscovery";

type PotState = "matched" | "testing" | "held" | "waiting";
const stateText: Record<PotState, string> = { matched: "matched", testing: "testing now", held: "needs review", waiting: "not tested" };

function potState(run: DiscoveryRun, pot: number): PotState {
  if (run.matches.some(m => m.pot === pot)) return "matched";
  if (run.status === "running" && run.phase !== "monitor" && run.pot === pot) return "testing";
  return run.evidence?.[pot] || run.unconfirmed?.some(u => u.pot === pot) ? "held" : "waiting";
}

/** One line of status, one chip per pot, and the next decision when the run pauses. */
export function AutoPairProgress({ run, sensors, sampled, busy, onAction, onPot, onUse }: {
  run: DiscoveryRun; sensors: number; sampled?: number; busy: boolean;
  onAction?: (action: string, extra?: Record<string, unknown>) => void; onPot: (pot: number) => void; onUse?: () => void;
}) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const pots = run.setup.pots, total = pots.length;
  if (!total) return null;
  const seconds = run.pulse?.seconds ?? 7;
  const active = run.status === "running" && run.phase !== "monitor";
  const paused = run.status === "review" && run.sequence && run.missing.length > 0;
  const heldPots = new Set(run.unconfirmed?.map(u => u.pot));
  const tried = pots.map(p => p.pot).filter(pot => run.missing.includes(pot));
  // The pot the run stopped on: the one last judged, or the first still missing.
  const stopped = paused ? (tried.find(pot => pot === run.pot) ?? tried[0]) : undefined;
  const rest = tried.filter(pot => pot !== stopped && !heldPots.has(pot) && !run.evidence?.[pot]);
  const uncertain = stopped !== undefined && heldPots.has(stopped);
  // Sensors that stopped giving readings hold every verdict. A matched sensor can never be left out.
  const lost = paused ? (run.coverage?.short ?? []).filter(key => !run.matches.some(m => m.sensorKey === key) && !run.leftOut?.includes(key)) : [];
  const lostName = lost.length === 1 ? lost[0] : `${lost.length} sensors`;
  const complete = run.status === "review" && run.matches.length === total && !run.missing.length;
  // A save that was refused says why, next to the button.
  const blocked = complete && !!run.message && !/Review the results/.test(run.message);
  const choose = (key: string, act: () => void) => { if (confirm === key) { setConfirm(null); act(); } else setConfirm(key); };
  const count = `${run.matches.length}/${total} matched`;
  const sweep = run.message?.match(/^(Baseline|Confirmation) ([12])\/2 · (\d+)\/(\d+)$/);
  const stage = sweep && ((run.phase==="baseline" && sweep[1]==="Baseline") || (run.phase==="observe" && sweep[1]==="Confirmation"))
    ? `${run.phase==="baseline" ? "Before watering" : "Checking rise"} · ${sweep[1]} ${sweep[2]}/2 · ${sweep[3]}/${sweep[4]} sensors checked`
    : stateLabel(run);
  const status = active ? `Pot ${run.pot} · ${stage}` : paused ? `Paused at pot ${stopped}` : stateLabel(run);
  return <section className="ap-progress" aria-label="AutoPair progress">
    <div className="ap-line">
      <p role="status"><b>{status}</b><span>{count}</span><span>{sensors} sensors{sampled!=null && sampled<sensors ? ` · ${sampled} with readings` : ""}</span>{run.leftOut?.length ? <span title={run.leftOut.join(", ")}>{run.leftOut.length} left out</span> : null}<span>{seconds} s per pot</span></p>
      {active && onAction && (run.owner || run.canClose) &&
        <button type="button" className="px-button is-small" disabled={busy} aria-label="Stop Autopair" onClick={() => onAction("stop")}>Stop</button>}
    </div>
    <ol className="ap-pots">{pots.map(({ pot }) => {
      const state = potState(run, pot), match = run.matches.find(m => m.pot === pot);
      const detail = match ? match.sensorKey.slice(match.sensorKey.lastIndexOf(":") + 1) : "";
      return <li key={pot}><button type="button" data-state={state} style={{ "--pot": autoPairColor(pots, pot) } as CSSProperties}
        aria-label={`Pot ${pot}, ${stateText[state]}${match ? ` to ${match.sensorKey}` : ""}`}
        title={match ? `${match.sensorKey} · +${fixed(match.delta, 2)} VWC points` : run.evidence?.[pot]?.reason ?? stateText[state]}
        onClick={() => onPot(pot)}><i aria-hidden="true" /><b>{pot}</b>{detail && <span>{detail}</span>}</button></li>;
    })}</ol>
    {onAction && run.owner && complete && <div className={blocked ? "ap-paused" : "ap-done"} role={blocked ? "alert" : undefined}><p>{blocked ? run.message : "Saving pauses the controller briefly."}</p>
      <button type="button" className="px-button is-small is-primary" disabled={busy} onClick={() => onAction("apply")}>Save matches and apply curve</button></div>}
    {onUse && run.owner && run.status === "ready" && <div className="ap-done">
      <button type="button" className="px-button is-small is-primary" disabled={busy} onClick={onUse}>Continue to create experiment</button></div>}
    {paused && stopped !== undefined && <div className="ap-paused" role="alert">
      <p>{run.evidence?.[stopped]?.reason ?? run.message}</p>
      {onAction && run.owner && <div>
        {lost.length > 0 && <button type="button" className="px-button is-small" disabled={busy} title={lost.join(", ")}
          onClick={() => { setConfirm(null); onAction("leave_out", { keys: lost }); }}>Continue without {lostName}</button>}
        <button type="button" className={`px-button is-small${uncertain ? "" : " is-primary"}`} disabled={busy}
          onClick={() => choose("again", () => onAction("retry", { skip: tried.filter(pot => pot !== stopped && !rest.includes(pot)), ...(uncertain ? { repulse: [stopped] } : {}) }))}>
          {confirm === "again" ? `Confirm ${seconds} s on pot ${stopped}` : run.evidence?.[stopped] || uncertain ? `Water pot ${stopped} again` : `Continue at pot ${stopped}`}</button>
        {rest.length > 0 && <button type="button" className="px-button is-small" disabled={busy}
          onClick={() => choose("skip", () => onAction("retry", { skip: tried.filter(pot => !rest.includes(pot)) }))}>
          {confirm === "skip" ? `Confirm ${seconds} s on pot ${rest[0]}` : `Skip to pot ${rest[0]}`}</button>}
        {confirm && <button type="button" className="px-button is-small" onClick={() => setConfirm(null)}>Cancel</button>}
      </div>}
    </div>}
  </section>;
}
