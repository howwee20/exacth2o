// Water-free scenario. Use the measured delay and amplitude of the confirmed probe;
// every observation produced here is synthetic, including all unchanged peers.
export function completeScenario(trial) {
  const match = trial.accepted_match;
  if (!match || !trial.reporting_before_first_pulse.includes(match.probe)) throw Error("Missing field reference");
  const opened = Date.parse(trial.receipt.startedAt), iso = ms => new Date(opened + ms).toISOString();
  const wet = trial.observations.find(row=>row.key===match.probe && row.at===match.first_observed_at);
  if (!wet) throw Error("Field response is unavailable");
  const rise = Date.parse(wet.at)-opened, baseline = [], observations = [];
  for (const key of trial.reporting_before_first_pulse) {
    const base = trial.baseline.filter(r=>r.key===key && Date.parse(r.at)<opened).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))[0];
    if (!base) throw Error("A simulated probe has no baseline");
    const row = (ms,changed) => ({key, at:iso(ms), began:iso(ms), raw:changed?wet.raw:base.raw, vwc:changed?wet.vwc:base.vwc});
    for(const ms of [-15000,-10000,-5000]) baseline.push(row(ms,false));
    for(const ms of [...new Set([0,7000,Math.max(7001,rise-5500),rise-2500,rise,rise+5000,67000])].sort((a,b)=>a-b)){
      const point=row(ms,key===match.probe && ms>=rise);
      observations.push(point);
    }
  }
  return {...trial,receipt:{status:"closed",startedAt:iso(0),closedAt:iso(7000)},window_end:iso(68000),baseline,observations};
}
