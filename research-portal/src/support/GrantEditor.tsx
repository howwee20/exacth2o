import { useEffect, useState, type FormEvent } from "react";
import { PipelineDialog } from "./PipelineLeadPanel";
import { issue, proposalProblem, statuses, type Link, type Proposal, type ResearchStore } from "./research";
import type { StaffMember } from "./pipeline";

function LinkedRecords({ value, api, onChange }: { value: Link[]; api: ResearchStore; onChange: (v: Link[]) => void }) {
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<{ term: string; rows: Link[]; error?: string }>();
  const term = search.trim();
  useEffect(() => {
    if (term.length < 2) return;
    let current = true;
    const timer = window.setTimeout(() => void api.options(term).then(
      rows => { if (current) setFound({ term, rows }); },
      error => { if (current) setFound({ term, rows: [], error: issue(error) }); },
    ), 220);
    return () => { current = false; window.clearTimeout(timer); };
  }, [term, api]);
  const choices = found?.term === term ? found.rows.filter(r => !value.some(v => v.id === r.id)) : null;
  return <fieldset>
    <legend>Contacts and leads</legend>
    {value.map(item => <div className="research-link" key={item.id}><span>{item.label}</span>
      <button type="button" className="crm-quiet" onClick={() => onChange(value.filter(v => v.id !== item.id))}>Remove</button></div>)}
    <input type="search" aria-label="Find a contact or lead" placeholder="Find a contact or lead" maxLength={120}
      value={search} onChange={e => setSearch(e.target.value)} />
    {term.length >= 2 ? <div className="research-options">
      {choices?.length ? choices.map(item => <button key={item.id} type="button" className="px-admin-open"
        onClick={() => { onChange([...value, item]); setSearch(""); }}>
        <small>{item.kind === "lead" ? "Lead" : "Contact"}</small>{item.label}</button>)
        : <span role="status">{choices ? found?.error ?? "No other matches" : "Searching…"}</span>}
    </div> : null}
  </fieldset>;
}

export function GrantEditor({ initial, api, staff, onClose, onSaved }: {
  initial: Proposal; api: ResearchStore; staff: StaffMember[]; onClose: () => void; onSaved: () => void;
}) {
  const [data, setData] = useState(initial);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [included, setIncluded] = useState(Boolean(initial.confirmed_on));
  const closing = data.status === "awarded" || data.status === "declined" || data.status === "withdrawn";
  const close = () => {
    if (!saving && (data === initial && included === Boolean(initial.confirmed_on) || window.confirm("Discard unsaved changes?"))) onClose();
  };
  function text(label: string, key: "title" | "institution" | "reference" | "sponsor" | "cycle" | "evidence" | "next_action", maxLength: number, placeholder?: string) {
    return <label>{label}<input value={data[key] ?? ""} maxLength={maxLength} placeholder={placeholder} required={key !== "next_action"}
      onChange={e => setData({ ...data, [key]: e.target.value })} /></label>;
  }
  function date(label: string, key: "confirmed_on" | "decision_on" | "submitted_on" | "due_on") {
    return <label>{label}<input type="date" required={key === "confirmed_on"} value={data[key] ?? ""}
      onChange={e => setData({ ...data, [key]: e.target.value || null })} /></label>;
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const draft = { ...data, confirmed_on: included ? data.confirmed_on : null, evidence: included ? data.evidence : null,
      submitted_on: data.status === "draft" ? null : data.submitted_on, decision_on: closing ? data.decision_on : null };
    const problem = proposalProblem(draft);
    if (problem) { setError(problem); return; }
    if (initial.confirmed_on && !included && !window.confirm("Remove this inclusion from the confirmed count?")) return;
    setSaving(true); setError("");
    try { await api.save(draft); onSaved(); }
    catch (e) { setError(issue(e)); setSaving(false); }
  }
  return <PipelineDialog className="crm-editor" labelledBy="research-editor-title" onClose={close}>
    <form onSubmit={save}>
      <header><h2 id="research-editor-title">{initial.version ? "Edit proposal" : "New proposal"}</h2>
        <button className="crm-quiet" type="button" onClick={close}>Cancel</button></header>
      <fieldset disabled={saving}>
        {text("Proposal title", "title", 240)}
        <div className="crm-pair">{text("Reference", "reference", 120, "Internal or sponsor ID")}{text("Institution","institution",240)}</div>
        <div className="crm-pair">{text("Sponsor","sponsor",160)}{text("Funding cycle","cycle",100)}</div>
        <div className="crm-pair">
          <label>Owner<select required value={staff.some(s => s.id === data.owner_id) ? data.owner_id ?? "" : ""}
            onChange={e => setData({ ...data, owner_id: e.target.value })}>
            <option value="">Select owner</option>{staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Status<select value={data.status} onChange={e => setData({ ...data, status: e.target.value as Proposal["status"] })}>
            {Object.entries(statuses).map(([v,label]) => <option key={v} value={v}>{label}</option>)}</select></label>
        </div>
        {data.status !== "draft" ? <div className="crm-pair">{date("Submitted on","submitted_on")}{closing ? date("Decision date","decision_on") : null}</div> : null}
        <label className="research-check"><input type="checkbox" checked={included} onChange={e => setIncluded(e.target.checked)} />ExactH2O inclusion confirmed</label>
        {included ? <>{date("Confirmed on","confirmed_on")}{text("Evidence","evidence",800,"Confirmation email or proposal reference")}</> : null}
        <LinkedRecords api={api} value={data.links} onChange={links => setData({ ...data, links })} />
        <div className="crm-pair">{text("Next action","next_action",400)}{date("Due date","due_on")}</div>
        <label>Notes<textarea maxLength={4000} value={data.notes} onChange={e => setData({ ...data, notes: e.target.value })} /></label>
      </fieldset>
      {error ? <p className="crm-form-error" role="alert">{error}</p> : null}
      <footer><button type="submit" className="px-button is-primary" disabled={saving}>{saving ? "Saving…" : "Save proposal"}</button></footer>
    </form>
  </PipelineDialog>;
}
