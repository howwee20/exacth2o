import { useEffect, useState } from "react";
import { PipelineDialog } from "./PipelineLeadPanel";
import { issue, matchLabels, reviews, sources, type ProspectDetail, type ResearchStore } from "./research";

function Value({ value }: {value: string | number}) {
  return typeof value === "string" && /^https?:\/\//i.test(value)
    ? <a href={value} rel="noreferrer" target="_blank">Open source ↗</a> : <>{value}</>;
}

export function ProspectPanel({ id, api, onClose, onReview, onRelated, onLead, onGrant, openLead }: {
  id: string; api: ResearchStore; onClose: () => void; onReview: () => void; onRelated: (id: string) => void;
  onLead: (contact: ProspectDetail) => void; onGrant: (contact: ProspectDetail) => void; openLead: (id: string) => void;
}) {
  const [item, setItem] = useState<ProspectDetail | null>(null);
  const [draft, setDraft] = useState<ProspectDetail | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void api.detail(id).then(data => { if (active) { setItem(data); setDraft(data); } }, e => { if (active) setError(issue(e)); });
    return () => { active = false; };
  }, [id, api]);
  const dirty = draft?.notes !== item?.notes || draft?.review !== item?.review;
  function leave(action: () => void) {
    if (!saving && (!dirty || window.confirm("Discard unsaved changes?"))) action();
  }
  async function save() {
    if (!draft || saving) return;
    setSaving(true); setError("");
    try {
      const version = await api.review(draft);
      const saved = { ...draft, version, notes: draft.notes.trim() };
      setDraft(saved); setItem(saved); onReview();
    } catch (e) { setError(issue(e)); }
    finally { setSaving(false); }
  }
  return <PipelineDialog className="crm-panel research-panel" labelledBy="prospect-title" onClose={() => leave(onClose)}>
    <header><div><p>{item ? sources[item.source] + " · row " + item.row_num : "Prospects"}</p>
      <h2 id="prospect-title">{item?.name || (error ? "Unavailable" : "Loading…")}</h2>
      <p>{item?.institution !== item?.name ? item?.institution : ""}</p></div>
      <button className="crm-quiet" onClick={() => leave(onClose)}>Close</button></header>
    {item && draft ? <>
      <div className="research-review">
        {item.email ? <span className="research-email">{item.email}</span> : null}
        {item.flag || item.match_kind && item.match_kind !== "exact" ? <p className="crm-editor-context">
          {[item.flag, item.match_kind ? matchLabels[item.match_kind] : ""].filter(Boolean).join(" · ")}</p> : null}
        <label>Review<select value={draft.review} disabled={saving}
          onChange={e => setDraft({ ...draft, review: e.target.value as ProspectDetail["review"] })}>
          {Object.entries(reviews).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <label>Notes<textarea rows={3} value={draft.notes} maxLength={4000} disabled={saving}
          onChange={e => setDraft({ ...draft, notes: e.target.value })} /></label>
        {dirty ? <button type="button" className="px-button is-primary" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save review"}</button> : null}
      </div>
      {error ? <p role="alert" className="crm-form-error">{error}</p> : null}
      {item.source === "contacts" ? <div className="crm-panel-actions">
        {item.opportunity_id ? <button className="px-button" onClick={() => leave(() => openLead(item.opportunity_id!))}>Open lead</button>
          : <button className="px-button" disabled={dirty || saving} onClick={() => onLead(item)}>Create lead</button>}
        <button className="px-button" disabled={dirty || saving} onClick={() => onGrant(item)}>New proposal</button>
      </div> : null}
      {item.proposals.length ? <section><h3 className="px-section-label">Proposals</h3>{item.proposals.join(" · ")}</section> : null}
      {item.related.length ? <section><h3 className="px-section-label">Related records</h3><ul className="crm-related">
        {item.related.map(row => <li key={row.id}>
          <button className="px-admin-open" onClick={() => leave(() => onRelated(row.id))}>{sources[row.source]} · {row.row_num}</button>
          <span>{row.name} · {matchLabels[(row.match_kind ?? item.match_kind)!]}</span><span>{row.headline}</span>
        </li>)}
      </ul></section> : null}
      <section><h3 className="px-section-label"><a className="crm-quiet" target="_blank" rel="noreferrer" href={item.source_url}>View workbook row ↗</a></h3>
        <dl className="crm-facts">{Object.entries(item.fields).map(([key,value]) =>
          <div key={key}><dt>{key}</dt><dd><Value value={value} /></dd></div>)}</dl></section>
    </> : error ? <p role="alert" className="crm-form-error">{error}</p> : null}
  </PipelineDialog>;
}
