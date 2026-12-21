import { AlertTriangle, ArrowLeft, Plus } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supportPollMs } from "../portalConstants";
import { setPortalQuery, usePortalQueryValue } from "../portalRoute";
import { scheduleVisiblePolling } from "../visiblePolling";
import { LeadEditor, LeadPanel, PipelineDialog, type EditorRequest } from "./PipelineLeadPanel";
import { PipelineCsvImport } from "./PipelineCsvImport";
import { exportFileName, leadsToCsv } from "./pipelineCsv";
import {
  CrmError, closed, dayLabel, defaultFilters, dueState, estimateLabel, fundingLabel, fundingOptions, isCalendarDay, openStages, showOptions, sources,
  stageLabel, stages, timestampLabel,
  type FundingId, type Lead, type LeadFilters, type PipelineSummary, type ShowId, type SourceId, type StaffMember, type StageId,
} from "./pipeline";
import type { CrmStore, DirectoryOrganization, IntakeItem } from "./crmStore";
import "./pipeline.css";

const pageSize = 50;
/** Website requests show a short first page, so the leads under them stay within reach on a phone. */
const intakeFirstPage = 10;
const intakeMore = 25;
type View = "list" | "board" | "directory";
const viewOf = (value: string | null): View => value === "board" || value === "directory" ? value : "list";
const failureText = (error: unknown, fallback: string) => error instanceof CrmError ? error.message : fallback;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Read every page of the current filter, for the board and for export. */
async function allLeads(store: CrmStore, filters: LeadFilters, today: string, cap = 2000) {
  const leads: Lead[] = [];
  for (;;) {
    const page = await store.leads(filters, today, { offset: leads.length, limit: 200 });
    leads.push(...page.leads);
    // The store answers a window in full unless the list ends inside it.
    if (page.leads.length < 200 || leads.length >= (page.total ?? Infinity) || leads.length >= cap) return leads;
  }
}

/**
 * Sales pipeline: the leads of one project, ordered by what is due. The list, the board and the
 * directory read the same records. `store` decides where they live.
 */
export default function SalesPipelineView({ store, userId, onBack, allowAsOf = false }: {
  store: CrmStore;
  userId: string;
  onBack: () => void;
  /** Development only: look at the queue as of another day. */
  allowAsOf?: boolean;
}) {
  const view = viewOf(usePortalQueryValue("crm"));
  const selectedId = usePortalQueryValue("lead");
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [summary, setSummary] = useState<PipelineSummary | null>(null);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [filters, setFilters] = useState<LeadFilters>(defaultFilters);
  const [search, setSearch] = useState("");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [limit, setLimit] = useState(pageSize);
  const [intake, setIntake] = useState<{ items: IntakeItem[]; total: number | null }>({ items: [], total: null });
  const [intakeLimit, setIntakeLimit] = useState(intakeFirstPage);
  const intakeHeading = useRef<HTMLHeadingElement>(null);
  const [jumpToIntake, setJumpToIntake] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<EditorRequest | null>(null);
  const [linking, setLinking] = useState<IntakeItem | null>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const loadId = useRef(0);
  const loaded = useRef(false);

  // Typing filters once the reader pauses, not on every key.
  useEffect(() => {
    const timer = window.setTimeout(() => setFilters(current => current.query === search ? current : { ...current, query: search }), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(async (silent: boolean) => {
    const id = ++loadId.current;
    if (!silent) { setLoading(true); setError(null); }
    try {
      const [nextSummary, nextStaff] = await Promise.all([store.summary(asOf), store.staff()]);
      if (id !== loadId.current) return;
      setSummary(nextSummary);
      setSummaryFailed(false);
      setStaff(nextStaff);
      const boardFilters = view === "board" && filters.show === "closed" ? { ...filters, show: "open" as ShowId } : filters;
      const [page, queue] = await Promise.all([
        view === "board" ? allLeads(store, boardFilters, nextSummary.today).then(all => ({ leads: all, total: all.length }))
          : store.leads(filters, nextSummary.today, { offset: 0, limit }),
        // The queue down to the last row shown is read again each time, newest first. A request
        // handled meanwhile moves the rest up, and none is skipped or shown twice.
        view === "list" ? store.intake(intakeLimit) : Promise.resolve(null),
      ]);
      if (id !== loadId.current) return;
      setLeads(page.leads);
      setTotal(page.total);
      if (queue) setIntake(queue);
      setError(null);
      loaded.current = true;
    } catch (failure) {
      if (id !== loadId.current) return;
      // A background refresh that fails keeps what is on screen; only a first load shows the error.
      if (!silent || !loaded.current) {
        setError(failureText(failure, "The sales pipeline could not be loaded."));
        if (!loaded.current) setSummaryFailed(true);
      }
    } finally {
      if (id === loadId.current) setLoading(false);
    }
  }, [store, asOf, filters, limit, intakeLimit, view]);

  // A teammate's change or the poll refreshes quietly; a new filter or view shows that it is loading.
  const seenRevision = useRef(revision);
  useEffect(() => {
    const background = seenRevision.current !== revision && loaded.current;
    seenRevision.current = revision;
    void load(background);
  }, [load, revision]);
  useEffect(() => store.subscribe(() => setRevision(count => count + 1)), [store]);
  useEffect(() => scheduleVisiblePolling(() => setRevision(count => count + 1), supportPollMs), []);

  const intakeShown = view === "list" && intake.items.length > 0;
  useEffect(() => {
    if (!jumpToIntake || !intakeShown) return;
    setJumpToIntake(false);
    intakeHeading.current?.scrollIntoView({ block: "start" });
    intakeHeading.current?.focus({ preventScroll: true });
  }, [jumpToIntake, intakeShown]);

  const today = summary?.today ?? "";
  const timezone = summary?.timezone ?? "UTC";
  const ownerName = useCallback((id: string | null) => id ? staff.find(member => member.id === id)?.name ?? "Former staff" : "Unassigned", [staff]);
  const openLead = (id: string | null) => setPortalQuery({ lead: id }, { push: true });
  const setView = (next: View) => setPortalQuery({ crm: next === "list" ? "pipeline" : next, lead: null }, { push: true });
  const patch = (change: Partial<LeadFilters>) => { setLimit(pageSize); setFilters(current => ({ ...current, ...change })); };
  const refresh = () => setRevision(count => count + 1);

  const counts: { label: string; value: number; active: boolean; apply: () => void }[] = summary ? [
    { label: summary.openLeads === 1 ? "open lead" : "open leads", value: summary.openLeads,
      active: filters.show === "open" && !filters.stage && !filters.funding, apply: () => patch({ show: "open", stage: null, funding: null }) },
    { label: "due now", value: summary.dueNow, active: filters.show === "due_now", apply: () => patch({ show: "due_now", stage: null, funding: null }) },
    { label: summary.quotesSent === 1 ? "quote sent" : "quotes sent", value: summary.quotesSent,
      active: filters.stage === "quote_sent" && filters.show === "open", apply: () => patch({ show: "open", stage: "quote_sent", funding: null }) },
    { label: summary.grantPending === 1 ? "grant pending" : "grants pending", value: summary.grantPending,
      active: filters.funding === "grant_pending" && filters.show === "open", apply: () => patch({ show: "open", stage: null, funding: "grant_pending" }) },
  ] : [];
  // The queue's own count when it is on screen; the summary's count on the board.
  const waiting = view === "list" && intake.total != null ? intake.total : summary?.intakeUnassigned ?? 0;
  const showIntake = () => { if (view !== "list") setView("list"); setJumpToIntake(true); };
  const filtered = filters.show !== "open" || filters.stage || filters.funding || filters.source || filters.ownerId || filters.query.trim();
  const extraFilters = [filters.stage, filters.funding, filters.source, filters.show !== "open" ? filters.show : null].filter(Boolean).length;

  async function changeStage(lead: Lead, stage: StageId) {
    if (stage === lead.stage) return;
    if (closed(stage)) { setEditor({ mode: "follow_up", lead, decision: stage as "won" | "lost" }); return; }
    setBusy(lead.id);
    setNotice(null);
    try {
      await store.write({ requestId: crypto.randomUUID(), action: "edit", leadId: lead.id, expectedVersion: lead.version, lead: { stage } });
    } catch (failure) {
      setNotice(`${lead.organization} was not moved. ${failureText(failure, "Retry in a moment.")}`);
    } finally {
      setBusy(null);
      refresh();
    }
  }

  async function dismissIntake(item: IntakeItem) {
    if (!window.confirm(`Set aside the website request “${item.application}” from ${item.contactName}? It stays under Quotes on Sales & support.`)) return;
    setBusy(item.quoteRequestId);
    setNotice(null);
    try {
      await store.resolveIntake(crypto.randomUUID(), item.quoteRequestId, "dismiss");
    } catch (failure) {
      setNotice(failureText(failure, "That request was not changed. Retry in a moment."));
    } finally {
      setBusy(null);
      refresh();
    }
  }

  async function exportCsv() {
    if (!summary) return;
    setBusy("export");
    setNotice(null);
    try {
      const rows = await allLeads(store, filters, summary.today);
      const url = URL.createObjectURL(new Blob([leadsToCsv(rows, staff)], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = exportFileName(summary.today);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Exported ${plural(rows.length, "lead", "leads")} matching the current filters.`);
    } catch (failure) {
      setNotice(failureText(failure, "The export did not finish. Retry in a moment."));
    } finally {
      setBusy(null);
    }
  }

  const closedView = filters.show === "closed";
  const isDue = (lead: Lead) => { const due = today ? dueState(lead, today) : "none"; return due === "overdue" || due === "today"; };
  // Among open leads, what is overdue or due today comes before the website requests. The order is
  // by due date, so those rows are the start of the list.
  const dueCount = filters.show === "open" ? leads.findIndex(lead => !isDue(lead)) : 0;
  const dueFirst = dueCount < 0 ? leads.length : dueCount;
  const moreToLoad = total != null && leads.length < total;
  const row = (lead: Lead) => {
    const due = today ? dueState(lead, today) : "none";
    return <tr key={lead.id} className={lead.id === selectedId ? "is-selected" : undefined}>
      <td><button type="button" className="px-admin-open" onClick={() => openLead(lead.id)}>{lead.organization}</button>
        <small>{[lead.lab, lead.contact?.name].filter(Boolean).join(" · ") || lead.title}</small></td>
      <td>{stageLabel(lead.stage)}{lead.funding !== "unknown" ? <small>{fundingLabel(lead.funding)}</small> : null}</td>
      <td>{closedView ? lead.closeReason ?? "No reason recorded" : lead.nextAction ?? "No next action"}</td>
      <td>{ownerName(lead.ownerId)}</td>
      <td>{closedView ? (lead.closedAt ? dayLabel(lead.closedAt.slice(0, 10)) : "—")
        : <><time dateTime={lead.dueOn ?? undefined}>{dayLabel(lead.dueOn)}</time>
          {due === "overdue" ? <small className="is-fault">Overdue</small> : due === "today" ? <small>Today</small> : null}</>}</td>
    </tr>;
  };
  const leadHead = <thead><tr><th>Organization</th><th>Stage</th><th>{closedView ? "Reason" : "Next action"}</th><th>Owner</th><th>{closedView ? "Closed" : "Due"}</th></tr></thead>;
  const dueRows = leads.slice(0, dueFirst).map(row);
  const rows = leads.slice(dueFirst).map(row);
  const more = moreToLoad ? <p className="crm-more">Showing {leads.length} of {total}.
    <button type="button" className="crm-quiet" onClick={() => setLimit(current => current + pageSize)}>Show more</button></p> : null;
  // Every row read so far is due and more remain: the full number is not known yet.
  const dueOpenEnded = moreToLoad && dueFirst === leads.length;
  const emptyText = loading ? "Loading leads…"
    : filters.query.trim() ? "No leads match that search."
    : filters.show === "due_now" ? "All caught up. No follow-ups are due."
    : filtered ? "No leads match these filters."
    : "No leads yet. Add the first one with New lead.";

  return <section className="sales-support-main px-admin-page crm-page" aria-label="Sales pipeline">
    <div className="px-page-home">
      <button type="button" className="px-home-button" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />Sales &amp; support</button>
    </div>
    <header className="px-admin-head crm-head">
      <div>
        <h1 className="px-title">Sales pipeline</h1>
        <p role="status">{summary ? counts.map((count, index) => <Fragment key={count.label}>
          {index ? " · " : null}
          <button type="button" className="crm-count" aria-pressed={count.active} onClick={count.apply}>{count.value} {count.label}</button>
        </Fragment>) : summaryFailed ? "Counts unavailable" : "Loading…"}
          {summary && waiting > 0 ? <> · <button type="button" className="crm-count" onClick={showIntake}
            aria-label={`${plural(waiting, "website request", "website requests")} to assign. Go to the queue.`}>{plural(waiting, "website request", "website requests")}</button></> : null}</p>
      </div>
      <div className="crm-toolbar">
        {!store.fixtures ? <>
          <button className="crm-quiet" type="button" onClick={() => setPortalQuery({ crm: "prospects", lead: null }, { push: true })}>Prospects</button>
          <button className="crm-quiet" type="button" onClick={() => setPortalQuery({ crm: "grants", lead: null }, { push: true })}>Grant proposals</button>
        </> : null}
      <button type="button" className="px-button is-primary" onClick={() => setEditor({ mode: "create" })}><Plus size={16} aria-hidden="true" />New lead</button>
      </div>
    </header>

    {import.meta.env.DEV && store.fixtures ? <p className="crm-demo">Sample data · Saved in this tab only · No email is sent
      <button type="button" className="crm-quiet" onClick={() => {
        if (!window.confirm("Reset the sample leads and remove your local changes?")) return;
        store.reset?.();
        setPortalQuery({ lead: null });
      }}>Reset</button></p> : null}
    {import.meta.env.DEV && allowAsOf ? <p className="crm-demo"><label>View as of <input type="date" value={asOf ?? ""} onChange={event => setAsOf(isCalendarDay(event.target.value) ? event.target.value : null)} /></label>
      {asOf ? <button type="button" className="crm-quiet" onClick={() => setAsOf(null)}>Back to today</button> : null}
      <span>Development only{summary ? ` · showing ${dayLabel(summary.today)}` : ""}</span></p> : null}

    {error ? <div className="banner error" role="alert"><AlertTriangle size={18} aria-hidden="true" />{error}
      <button type="button" className="crm-quiet" onClick={() => void load(false)}>Retry</button></div> : null}
    {notice ? <p className="crm-notice" role="status">{notice} <button type="button" className="crm-quiet" onClick={() => setNotice(null)}>Dismiss</button></p> : null}

    <div className="crm-toolbar">
      {view === "directory" ? <span className="crm-toolbar-label">Organizations, labs and contacts</span> : <>
        <input type="search" className="crm-search" aria-label="Search leads" placeholder="Search organization, lab or contact" value={search}
          onChange={event => { setLimit(pageSize); setSearch(event.target.value); }} />
        <select aria-label="Owner" value={filters.ownerId ?? ""} onChange={event => patch({ ownerId: event.target.value || null })}>
          <option value="">All owners</option>
          {staff.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
        <details className="crm-filter">
          <summary>Filter{extraFilters ? ` · ${extraFilters}` : ""}</summary>
          <div>
            <label>Show<select value={filters.show} onChange={event => patch({ show: event.target.value as ShowId })}>
              {showOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
            <label>Stage<select value={filters.stage ?? ""} onChange={event => patch({ stage: (event.target.value || null) as StageId | null })}>
              <option value="">Any stage</option>{(closedView ? stages.filter(stage => closed(stage.id)) : openStages).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
            <label>Funding<select value={filters.funding ?? ""} onChange={event => patch({ funding: (event.target.value || null) as FundingId | null })}>
              <option value="">Any funding</option>{fundingOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
            <label>Source<select value={filters.source ?? ""} onChange={event => patch({ source: (event.target.value || null) as SourceId | null })}>
              <option value="">Any source</option>{sources.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
            {filtered ? <button type="button" className="crm-quiet" onClick={() => { setSearch(""); setLimit(pageSize); setFilters(defaultFilters); }}>Clear filters</button> : null}
          </div>
        </details>
      </>}
      <div className="chart-view-toggle crm-views" aria-label="Pipeline view">
        {(["list", "board", "directory"] as const).map(option =>
          <button key={option} type="button" className={view === option ? "is-selected" : ""} aria-pressed={view === option} onClick={() => setView(option)}>
            {option === "list" ? "List" : option === "board" ? "Board" : "Directory"}</button>)}
      </div>
    </div>

    {view === "list" && dueRows.length ? <section aria-label="Due now">
      <h2 className="px-section-label">Due now · {dueOpenEnded ? `first ${dueRows.length}` : dueRows.length} · most overdue first</h2>
      <div className="px-table-wrap px-quiet-table crm-rows crm-leads" aria-busy={loading}><table className="px-table">
        {leadHead}
        <tbody>{dueRows}</tbody>
      </table></div>
      {rows.length ? null : more}
    </section> : null}

    {intakeShown ? <section aria-label="Website requests to assign">
      <h2 className="px-section-label" id="crm-intake" tabIndex={-1} ref={intakeHeading}>Website requests to assign · {intake.total ?? intake.items.length} · newest first</h2>
      <div className="px-table-wrap px-quiet-table crm-rows crm-intake"><table className="px-table">
        <thead><tr><th>Request</th><th>Customer</th><th>Organization</th><th>Received</th><th aria-label="Actions" /></tr></thead>
        <tbody>{intake.items.map(item => <tr key={item.quoteRequestId}>
          <td>{item.application}<small>{item.message}</small></td>
          <td>{item.contactName}<small>{item.contactEmail}</small></td>
          <td>{item.organization ?? "Not provided"}</td>
          <td>{timestampLabel(item.receivedAt, timezone)}</td>
          <td className="px-admin-actions">
            <button type="button" disabled={busy !== null} onClick={() => setEditor({ mode: "create", intake: item })} aria-label={`Assign the request from ${item.contactName}`}>Assign</button>
            <button type="button" disabled={busy !== null} onClick={() => setLinking(item)} aria-label={`Link the request from ${item.contactName} to a lead`}>Link</button>
            <button type="button" disabled={busy !== null} onClick={() => void dismissIntake(item)} aria-label={`Set aside the request from ${item.contactName}`}>Set aside</button>
          </td>
        </tr>)}</tbody>
      </table></div>
      {intake.total != null && intake.items.length < intake.total ? <p className="crm-more">Showing {intake.items.length} of {intake.total}.
        <button type="button" className="crm-quiet" onClick={() => setIntakeLimit(current => current + intakeMore)}>Show more requests</button></p> : null}
    </section> : null}

    {view === "list" && (rows.length || !dueRows.length) ? <section aria-label="Leads">
      <h2 className="px-section-label">{dueRows.length ? "Upcoming" : showOptions.find(option => option.id === filters.show)?.label}{total != null ? ` · ${total - dueRows.length}` : ""}
        {closedView ? "" : " · next due first"}</h2>
      <div className="px-table-wrap px-quiet-table crm-rows crm-leads" aria-busy={loading}><table className="px-table">
        {leadHead}
        <tbody>{rows.length ? rows : <tr className="crm-empty-row"><td colSpan={5}>{error && !leads.length ? "Leads unavailable." : emptyText}
          {filtered && !loading ? <> <button type="button" className="crm-quiet" onClick={() => { setSearch(""); setFilters(defaultFilters); }}>Show open leads</button></> : null}</td></tr>}</tbody>
      </table></div>
      {more}
    </section> : null}

    {view === "board" ? <section aria-label="Stage board" className="crm-board" aria-busy={loading}>
      {openStages.map(stage => {
        const cards = leads.filter(lead => lead.stage === stage.id);
        return <section key={stage.id} className="crm-column" aria-label={`${stage.label}, ${plural(cards.length, "lead", "leads")}`}
          onDragOver={event => event.preventDefault()}
          onDrop={event => {
            event.preventDefault();
            const lead = leads.find(item => item.id === event.dataTransfer.getData("text/plain"));
            if (lead) void changeStage(lead, stage.id);
          }}>
          <h2 className="px-section-label">{stage.label} · {cards.length}</h2>
          {cards.map(lead => {
            const due = today ? dueState(lead, today) : "none";
            return <article key={lead.id} className="crm-card" draggable onDragStart={event => event.dataTransfer.setData("text/plain", lead.id)}>
              <button type="button" className="px-admin-open" onClick={() => openLead(lead.id)}>{lead.organization}</button>
              <span>{lead.nextAction}</span>
              <span className={due === "overdue" ? "is-fault" : undefined}>{ownerName(lead.ownerId)} · {due === "overdue" ? "Overdue · " : due === "today" ? "Today · " : ""}{dayLabel(lead.dueOn)}</span>
              <label>Stage<select value={lead.stage} disabled={busy === lead.id} aria-label={`Stage for ${lead.organization}`}
                onChange={event => void changeStage(lead, event.target.value as StageId)}>
                {stages.map(option => <option key={option.id} value={option.id}>{closed(option.id) ? `${option.label}…` : option.label}</option>)}
              </select></label>
            </article>;
          })}
          {!cards.length ? <p className="crm-empty">{loading ? "Loading…" : "None"}</p> : null}
        </section>;
      })}
    </section> : null}

    {view === "directory" ? <Directory store={store} revision={revision} onOpenLead={openLead} /> : null}

    {view !== "directory" && summary ? <details className="crm-reports">
      <summary>Reports</summary>
      <dl>
        <div><dt>Tasks due today</dt><dd>{summary.dueToday}</dd></div>
        <div><dt>Customers with a won deal</dt><dd>{summary.wonCustomers}</dd></div>
        <div><dt>Estimated open hardware value</dt><dd>{estimateLabel(summary.openHardwareTotal, summary.openHardwareKnown, summary.openLeads)}</dd></div>
        <div><dt>Estimated open software value, per year</dt><dd>{estimateLabel(summary.openSoftwareAnnualTotal, summary.openSoftwareKnown, summary.openLeads)}</dd></div>
      </dl>
    </details> : null}

    {view !== "directory" ? <p className="px-admin-actions crm-footer">
      <button type="button" onClick={() => setImporting(true)}>Import CSV</button>
      <button type="button" disabled={busy === "export" || !summary} onClick={() => void exportCsv()}>{busy === "export" ? "Exporting…" : "Export CSV"}</button>
    </p> : null}

    {selectedId && summary ? <LeadPanel key={selectedId} leadId={selectedId} store={store} staff={staff} today={today} timezone={timezone} revision={revision}
      onClose={() => openLead(null)} onEdit={setEditor} /> : null}
    {editor && summary ? <LeadEditor key={`${editor.mode}:${editor.lead?.id ?? editor.intake?.quoteRequestId ?? "new"}`} request={editor} store={store} staff={staff}
      userId={userId} today={today} timezone={timezone}
      onCancel={() => setEditor(null)}
      onRefresh={async () => {
        const latest = editor.lead ? await store.lead(editor.lead.id) : null;
        if (latest) setEditor(current => current ? { ...current, lead: latest } : current);
        refresh();
      }}
      onSaved={leadId => {
        const created = editor.mode === "create";
        setEditor(null);
        refresh();
        if (created) openLead(leadId);
      }} /> : null}
    {linking && summary ? <LinkRequest item={linking} store={store} today={today}
      onClose={() => setLinking(null)} onLinked={leadId => { setLinking(null); refresh(); openLead(leadId); }} /> : null}
    {importing && summary ? <PipelineCsvImport store={store} staff={staff} today={today} userId={userId}
      onClose={() => setImporting(false)} onImported={message => { setImporting(false); setNotice(message); refresh(); }} /> : null}
  </section>;
}

/** Institutions with their labs, people and opportunities. The same records as the list and the board. */
function Directory({ store, revision, onOpenLead }: { store: CrmStore; revision: number; onOpenLead: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [state, setState] = useState<{ organizations: DirectoryOrganization[]; total: number | null; status: "loading" | "ready" | "error" }>({ organizations: [], total: null, status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      store.directory(query, { offset: 0, limit }).then(result => { if (current) setState({ ...result, status: "ready" }); })
        .catch(() => { if (current) setState(previous => ({ ...previous, status: previous.status === "ready" ? "ready" : "error" })); });
    }, query ? 250 : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [store, query, limit, revision, attempt]);
  const labName = (organization: DirectoryOrganization, labId: string | null) => organization.labs.find(lab => lab.id === labId)?.name;

  return <section aria-label="Directory" className="crm-stack">
    <div className="crm-toolbar"><input type="search" className="crm-search" aria-label="Search organizations" placeholder="Search organizations" value={query}
      onChange={event => { setLimit(pageSize); setQuery(event.target.value); }} /></div>
    <h2 className="px-section-label">Organizations{state.total != null ? ` · ${state.total}` : ""}</h2>
    <div className="px-table-wrap px-quiet-table crm-rows crm-directory"><table className="px-table">
      <thead><tr><th>Organization</th><th>Labs</th><th>Contacts</th><th>Opportunities</th></tr></thead>
      <tbody>{state.organizations.length ? state.organizations.map(organization => <tr key={organization.id}>
        <td>{organization.name}</td>
        <td>{organization.labs.length ? organization.labs.map(lab => <span key={lab.id}>{lab.name}</span>) : "None recorded"}</td>
        <td>{organization.contacts.length ? organization.contacts.map(contact => <span key={contact.id}>{contact.name}
          <small>{[contact.title, labName(organization, contact.labId), contact.email].filter(Boolean).join(" · ")}</small></span>) : "None recorded"}</td>
        <td>{organization.opportunities.length ? organization.opportunities.map(item => <span key={item.id}>
          <button type="button" className="px-admin-open" onClick={() => onOpenLead(item.id)}>{item.title}</button>
          <small>{[stageLabel(item.stage), labName(organization, item.labId)].filter(Boolean).join(" · ")}</small></span>) : "None"}</td>
      </tr>) : <tr className="crm-empty-row"><td colSpan={4}>{state.status === "loading" ? "Loading the directory…"
        : state.status === "error" ? <>The directory could not be loaded. <button type="button" className="crm-quiet" onClick={() => { setState(previous => ({ ...previous, status: "loading" })); setAttempt(count => count + 1); }}>Retry</button></>
        : query ? "No organizations match that search." : "No organizations yet. They are added with each lead."}</td></tr>}</tbody>
    </table></div>
    {state.total != null && state.organizations.length < state.total ? <p className="crm-more">Showing {state.organizations.length} of {state.total}.
      <button type="button" className="crm-quiet" onClick={() => setLimit(current => current + pageSize)}>Show more</button></p> : null}
  </section>;
}

/** Attach a website request to a lead that already exists, instead of making a second one. */
function LinkRequest({ item, store, today, onClose, onLinked }: {
  item: IntakeItem; store: CrmStore; today: string; onClose: () => void; onLinked: (leadId: string) => void;
}) {
  const [query, setQuery] = useState(item.organization ?? "");
  const [matches, setMatches] = useState<Lead[]>([]);
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  const filters = useMemo(() => ({ ...defaultFilters, query }), [query]);
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      store.leads(filters, today, { offset: 0, limit: 20 }).then(page => { if (current) setMatches(page.leads); })
        .catch(failure => { if (current) setError(failureText(failure, "Leads could not be searched. Retry in a moment.")); });
    }, 200);
    return () => { current = false; window.clearTimeout(timer); };
  }, [store, filters, today]);

  async function link() {
    if (!chosen || saving) return;
    setSaving(true);
    setError(null);
    try {
      await store.resolveIntake(requestId.current, item.quoteRequestId, "link", chosen);
      onLinked(chosen);
    } catch (failure) {
      setError(failureText(failure, "The request was not linked. Retry in a moment."));
      setSaving(false);
    }
  }

  return <PipelineDialog className="crm-editor" labelledBy="crm-link-title" onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); void link(); }}>
      <header><h2 id="crm-link-title">Link to a lead</h2><button type="button" className="crm-quiet" onClick={onClose}>Cancel</button></header>
      <p className="crm-editor-context">“{item.application}” from {item.contactName}{item.organization ? `, ${item.organization}` : ""}.</p>
      <label>Find an open lead<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Organization, lab or contact" /></label>
      <fieldset className="crm-decision"><legend>Open leads</legend>
        {matches.length ? matches.map(lead => <label key={lead.id}>
          <input type="radio" name="crm-link" checked={chosen === lead.id} onChange={() => setChosen(lead.id)} />
          {lead.organization} · {lead.title} · {stageLabel(lead.stage)}</label>) : <p className="crm-empty">No open lead matches. Use Assign to create one.</p>}
      </fieldset>
      {error ? <p className="crm-form-error" role="alert">{error}</p> : null}
      <footer><button type="button" className="crm-quiet" onClick={onClose}>Cancel</button>
        <button type="submit" className="px-button is-primary" disabled={!chosen || saving}>{saving ? "Linking…" : error ? "Retry" : "Link request"}</button></footer>
    </form>
  </PipelineDialog>;
}
