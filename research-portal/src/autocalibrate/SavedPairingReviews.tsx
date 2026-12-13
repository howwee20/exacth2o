import { useEffect, useState } from "react";
import { listSetAsideReviews, setReviewAside, type DiscoveryRun } from "../RheeDiscovery";

type Props = { project: string; device: string; run: DiscoveryRun | null; refresh: () => Promise<void>; open: (id: string) => void };
export function SavedPairingReviews({project, device, run, refresh, open}: Props) {
  const [saved, setSaved] = useState<{id:string; name:string}[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    void listSetAsideReviews(project,device).then(rows => { if (current) setSaved(rows); })
      .catch(() => { if (current) setError("Reviews unavailable"); });
    return () => { current = false; };
  }, [project,device,version,run?.id]);
  async function change(id: string, aside: boolean) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      await setReviewAside(project,device,id,aside);
      await refresh();
      if (!aside) open(id);
    } catch (cause) {
      setError(cause && typeof cause === "object" && "message" in cause ? String(cause.message) : "Could not update the review.");
    } finally { setBusy(false); setVersion(v => v+1); }
  }
  if (run?.status !== "review" && !saved.length && !error) return null;
  return <section className="xb-extra" aria-label="AutoPair reviews">
    {run?.status === "review" && <div className="xb-extra-row"><span><strong>{run.setup.name}</strong> · Review waiting</span>
      <button type="button" className="xb-link" disabled={busy} onClick={() => void change(run.id,true)}>Set aside</button></div>}
    {saved.map(row => <div className="xb-extra-row" key={row.id}><span>{row.name} · Set aside</span>
      <button type="button" className="xb-link" disabled={busy || !!run} onClick={() => void change(row.id,false)}>Reopen</button></div>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
