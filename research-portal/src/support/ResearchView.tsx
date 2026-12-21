import { ArrowLeft, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { setPortalQuery } from "../portalRoute";
import type { CrmStore } from "./crmStore";
import { dayLabel, type StaffMember } from "./pipeline";
import { LeadEditor } from "./PipelineLeadPanel";
import { GrantEditor } from "./GrantEditor";
import { ProspectPanel } from "./ProspectPanel";
import {
  formatCount, issue, matchLabels, newProposal, pageSize, researchStore, reviews, sources, statuses,
  type Grants, type Proposal, type ProspectDetail, type Prospects,
} from "./research";
import "./pipeline.css";
import "./research.css";

const reviewFilters = { ...reviews, missing: "Missing email", address: "Check email", repeat: "Repeated names", uncertain: "Check match", linked: "Linked to lead" };
function navigate(crm: string, lead: string | null = null) {
  setPortalQuery({ crm, lead }, { push: true });
  window.scrollTo(0, 0);
}

export default function ResearchView({ area, projectId, userId, store, onBack }: {
  area: "prospects" | "grants"; projectId: string; userId: string; store: CrmStore; onBack: () => void;
}) {
  const api = useMemo(() => researchStore(projectId), [projectId]);
  const isGrant = area === "grants";
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [staffError, setStaffError] = useState("");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [filter, setFilter] = useState("");
  const [included, setIncluded] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [contact, setContact] = useState<ProspectDetail | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [leadMeta, setLeadMeta] = useState<{ today: string; timezone: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loaded, setLoaded] = useState<{ key: string; data: Prospects | Grants }>();
  const query = search.trim();
  const key = JSON.stringify([query,source,filter,included,offset,revision]);
  const result = key === loaded?.key ? loaded.data : null;
  const grants = result && "all" in result ? result : null;
  const prospects = result && "counts" in result ? result : null;
  const counts = loaded && "counts" in loaded.data ? loaded.data.counts : null;
  const refresh = () => setRevision(v => v + 1);
  useEffect(() => {
    let current = true;
    void store.staff().then(list => { if (current) { setStaff(list); setStaffError(""); } },
      e => { if (current) setStaffError(issue(e)); });
    return () => { current = false; };
  }, [store, revision]);
  useEffect(() => {
    let active = true;
    setLoadError("");
    const timer = window.setTimeout(() => {
      const read = isGrant ? api.grants(query, filter, included, offset) : api.prospects(query, source, filter, offset);
      void read.then(data => {
        if (!active) return;
        if (offset && data.total <= offset) { setOffset(0); return; }
        setLoaded({ key, data });
      }, e => { if (active) setLoadError(issue(e)); });
    }, query ? 220 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [api, isGrant, key, query, source, filter, included, offset]);
  function clear() {
    setSearch(""); setSource(""); setFilter(""); setOffset(0); setIncluded(false);
  }
  const title = isGrant ? "Grant proposals" : "Prospects";
  const buttons = grants ? [
    { label: "total", n: grants.all, status: "", confirmed: false },
    { label: "confirmed inclusions", n: grants.confirmed, status: "", confirmed: true },
    { label: "submitted", n: grants.submitted, status: "submitted", confirmed: false },
    { label: "awarded", n: grants.awarded, status: "awarded", confirmed: false },
  ] : [];
  return <section className="sales-support-main px-admin-page crm-page research-page" aria-label={title}>
    <div className="px-page-home">
      <button type="button" className="px-home-button" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />Sales &amp; support</button>
    </div>
    <header className="px-admin-head crm-head">
      <div><h1 className="px-title">{title}</h1>
        <p role="status">{isGrant ? buttons.map(b =>
          <button type="button" key={b.label} className="crm-count" aria-pressed={b.confirmed === included && b.status === filter}
            onClick={() => { clear(); setFilter(b.status); setIncluded(b.confirmed); }}>{formatCount(b.n)} {b.label}</button>)
          : counts ? formatCount(counts.contacts ?? 0) + " contacts · " + formatCount(Object.values(counts).reduce((a,b) => a+b,0)) + " records" : ""}</p>
      </div>
      <div className="crm-toolbar">
        <button className="crm-quiet" onClick={() => navigate("pipeline")}>Sales pipeline</button>
        <button className="crm-quiet" onClick={() => navigate(isGrant ? "prospects" : "grants")}>{isGrant ? "Prospects" : "Grant proposals"}</button>
        {isGrant ? <button className="px-button is-primary" disabled={!staff.length} onClick={() => setProposal(newProposal(userId))}>
          <Plus size={16} aria-hidden="true" />New proposal</button> : null}
      </div>
    </header>
    <div className="crm-toolbar">
      <input type="search" className="crm-search" maxLength={180} aria-label={"Search " + title.toLowerCase()}
        placeholder={isGrant ? "Search proposals, labs or contacts" : "Search names, labs, awards or papers"}
        value={search} onChange={e => { setSearch(e.target.value); setOffset(0); }} />
      {!isGrant ? <select aria-label="Source tab" value={source} onChange={e => { setSource(e.target.value); setOffset(0); }}>
        <option value="">All sources</option>
        {Object.entries(sources).map(([id,label]) => <option key={id} value={id}>{label}{counts ? " (" + formatCount(counts[id] ?? 0) + ")" : ""}</option>)}
      </select> : null}
      <select aria-label={isGrant ? "Proposal status" : "Review filter"} value={filter} onChange={e => { setFilter(e.target.value); setOffset(0); }}>
        <option value="">{isGrant ? "All statuses" : "All records"}</option>
        {Object.entries(isGrant ? statuses : reviewFilters).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      {isGrant ? <label className="research-check"><input type="checkbox" checked={included} onChange={e => { setIncluded(e.target.checked); setOffset(0); }} />Confirmed only</label> : null}
      {query || source || filter || included ? <button className="crm-quiet" onClick={clear}>Clear</button> : null}
      <button className="crm-quiet" onClick={refresh}>Refresh</button>
    </div>
    {staffError || loadError ? <p role="alert" className="crm-form-error">{staffError || loadError}</p> : null}
    {notice ? <p className="crm-notice" role="status">{notice}<button className="crm-quiet" onClick={() => setNotice("")}>Dismiss</button></p> : null}
    {result ? <div className="research-list">
      <div className="research-pagebar">
        <span>{result.total ? formatCount(offset+1) + "–" + formatCount(offset+result.rows.length) + " of " + formatCount(result.total) : "0 results"}</span>
        {result.total > pageSize ? <>
          <button className="crm-quiet" disabled={!offset} onClick={() => setOffset(offset-pageSize)}>Previous</button>
          <button className="crm-quiet" disabled={offset+pageSize >= result.total} onClick={() => setOffset(offset+pageSize)}>Next</button>
        </> : null}
      </div>
      {!result.total ? <p className="research-empty">{query || source || filter || included ? "No matches." : isGrant ? "No proposals yet." : "No prospects yet."}</p> : null}
      {prospects?.total ? <div className="px-table-wrap px-quiet-table crm-rows"><table className="px-table">
        <thead><tr><th>Prospect</th><th>Source</th><th>Research</th><th>Review</th></tr></thead>
        <tbody>{prospects.rows.map(r => <tr key={r.id}>
          <td><button className="px-admin-open" onClick={() => { setSelected(r.id); setNotice(""); }}>{r.name || r.institution}</button>
            {r.institution !== r.name ? <small>{r.institution}</small> : null}</td>
          <td>{sources[r.source]}<small>{r.score != null ? "Score " + r.score : "Row " + r.row_num}</small></td>
          <td><span className="research-summary">{r.headline || "—"}</span></td>
          <td>{r.opportunity_id ? "Linked to lead" : reviews[r.review]}
            <small>{r.flag || (r.match_kind && r.match_kind !== "exact" ? matchLabels[r.match_kind] : "")}</small></td>
        </tr>)}</tbody>
      </table></div> : null}
      {grants?.total ? <div className="px-table-wrap px-quiet-table crm-rows"><table className="px-table">
        <thead><tr><th>Proposal</th><th>Status</th><th>Next action</th><th>Owner</th></tr></thead>
        <tbody>{grants.rows.map(g => <tr key={g.id}>
          <td><button className="px-admin-open" onClick={() => setProposal(g)}>{g.title}</button>
            <small>{g.institution} · {g.sponsor} · {g.reference}</small></td>
          <td>{statuses[g.status]}<small>{g.confirmed_on ? "Included " + dayLabel(g.confirmed_on) : "Unconfirmed"}</small></td>
          <td>{g.next_action || "—"}<small>{g.due_on ? dayLabel(g.due_on) : ""}</small></td>
          <td>{staff.find(s => s.id === g.owner_id)?.name ?? "—"}</td>
        </tr>)}</tbody>
      </table></div> : null}
    </div> : !loadError ? <p className="crm-notice" role="status">Loading…</p> : null}
    {selected && !contact && !proposal ? <ProspectPanel id={selected} key={selected} api={api} onClose={() => setSelected(null)}
      onRelated={setSelected} onReview={refresh} openLead={id => navigate("pipeline", id)}
      onGrant={item => setProposal(newProposal(userId,item))}
      onLead={item => {
        setContact(item); setLeadMeta(null);
        void store.summary().then(setLeadMeta, e => { setContact(null); setNotice(issue(e)); });
      }} /> : null}
    {contact && !leadMeta ? <p role="status">Loading lead form…</p> : null}
    {contact && leadMeta ? <LeadEditor request={{ mode: "create", prospect: contact }} staff={staff} userId={userId}
      today={leadMeta.today} timezone={leadMeta.timezone} store={api.forContact(store,contact)}
      onCancel={() => setContact(null)} onSaved={id => navigate("pipeline", id)} onRefresh={async () => refresh()} /> : null}
    {proposal ? <GrantEditor initial={proposal} api={api} staff={staff} onClose={() => setProposal(null)}
      onSaved={() => { setProposal(null); setSelected(null); setNotice("Proposal saved."); refresh(); }} /> : null}
  </section>;
}
