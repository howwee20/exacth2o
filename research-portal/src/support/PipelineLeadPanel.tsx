import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  CrmError, activityLines, activityTitle, closed, dayLabel, dueState, fundingLabel, fundingOptions, moneyLabel, openStages, priorities, priorityLabel,
  sourceLabel, sources, stageLabel, timestampLabel, writeProblem,
  type Activity, type FundingId, type Lead, type LeadAction, type LeadPayload, type PriorityId, type SourceId, type StaffMember, type StageId,
} from "./pipeline";
import type { CrmStore, IntakeItem } from "./crmStore";

/**
 * A modal that is a real <dialog>: Escape closes it, focus stays inside while it is open and
 * returns to the control that opened it.
 */
export function PipelineDialog({ className, labelledBy, onClose, children }: {
  className: string; labelledBy: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return <dialog ref={ref} className={className} aria-labelledby={labelledBy}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onMouseDown={event => { if (event.target === ref.current) onClose(); }}>
    {children}
  </dialog>;
}

export type EditorMode = LeadAction;
export type EditorRequest = {
  mode: EditorMode;
  lead?: Lead;
  /** A website request being turned into a lead. */
  intake?: IntakeItem;
  prospect?: { name: string; email: string | null; institution: string };
  /** Log follow-up opened to close the lead from the board. */
  decision?: "won" | "lost";
};

type Draft = {
  organization: string; lab: string; contactName: string; contactEmail: string; contactPhone: string; contactTitle: string;
  title: string; source: SourceId; productInterest: string; priority: PriorityId;
  stage: StageId; funding: FundingId; fundingNote: string; expectedPurchaseOn: string;
  hardwareEstimate: string; softwareAnnualEstimate: string;
  ownerId: string; nextAction: string; dueOn: string; note: string;
  decision: "next" | "won" | "lost";
};

function startingDraft({ mode, lead, intake, decision, prospect }: EditorRequest, userId: string, staff: readonly StaffMember[]): Draft {
  const me = staff.some(member => member.id === userId) ? userId : "";
  const amount = (value: number | null | undefined) => value == null ? "" : String(value);
  const followUp = mode === "follow_up" || mode === "reopen";
  return {
    organization: lead?.organization ?? intake?.organization ?? prospect?.institution ?? "",
    lab: lead?.lab ?? "",
    contactName: lead?.contact?.name ?? intake?.contactName ?? prospect?.name ?? "",
    contactEmail: lead?.contact?.email ?? intake?.contactEmail ?? prospect?.email ?? "",
    contactPhone: lead?.contact?.phone ?? intake?.contactPhone ?? "",
    contactTitle: lead?.contact?.title ?? "",
    title: lead?.title ?? intake?.application ?? "",
    source: lead?.source ?? (intake ? "website_quote" : prospect ? "import" : "personal_contact"),
    productInterest: lead?.productInterest ?? "",
    priority: lead?.priority ?? "normal",
    stage: mode === "reopen" ? "contacted" : lead?.stage ?? (intake ? "quote_requested" : "new"),
    funding: lead?.funding ?? "unknown",
    fundingNote: lead?.fundingNote ?? "",
    expectedPurchaseOn: lead?.expectedPurchaseOn ?? "",
    hardwareEstimate: amount(lead?.hardwareEstimate),
    softwareAnnualEstimate: amount(lead?.softwareAnnualEstimate),
    ownerId: lead?.ownerId && staff.some(member => member.id === lead.ownerId) ? lead.ownerId : me,
    // A follow-up always names a new step: the finished one is not carried over.
    nextAction: followUp ? "" : lead?.nextAction ?? "",
    dueOn: followUp ? "" : lead?.dueOn ?? "",
    note: mode === "create" && intake ? intake.message : "",
    decision: decision ?? "next",
  };
}

const amountOf = (value: string) => {
  const text = value.trim().replace(/[$,\s]/g, "");
  return text === "" ? null : /^\d+(\.\d{1,2})?$/.test(text) ? Number(text) : Number.NaN;
};

function payloadOf(mode: EditorMode, draft: Draft, intake?: IntakeItem): LeadPayload {
  const note = draft.note.trim() || null;
  if (mode === "note") return { note };
  const next = { owner_id: draft.ownerId || null, next_action: draft.nextAction.trim() || null, due_on: draft.dueOn || null };
  if (mode === "follow_up") {
    return draft.decision === "next" ? { note, stage: draft.stage, funding_status: draft.funding, ...next } : { note, stage: draft.decision };
  }
  if (mode === "reopen") return { note, stage: draft.stage, ...next };
  const contactName = draft.contactName.trim(), contactEmail = draft.contactEmail.trim();
  return {
    organization: draft.organization.trim(),
    lab: draft.lab.trim() || null,
    contact: contactName || contactEmail
      ? { name: contactName || null, email: contactEmail || null, phone: draft.contactPhone.trim() || null, title: draft.contactTitle.trim() || null } : null,
    title: draft.title.trim(),
    source: draft.source,
    product_interest: draft.productInterest.trim() || null,
    priority: draft.priority,
    stage: draft.stage,
    funding_status: draft.funding,
    funding_note: draft.fundingNote.trim() || null,
    expected_purchase_on: draft.expectedPurchaseOn || null,
    hardware_estimate: amountOf(draft.hardwareEstimate),
    software_annual_estimate: amountOf(draft.softwareAnnualEstimate),
    owner_id: draft.ownerId || null,
    ...(closed(draft.stage) ? {} : { next_action: next.next_action, due_on: next.due_on }),
    note,
    ...(mode === "create" && intake ? { quote_request_id: intake.quoteRequestId } : {}),
  };
}

/**
 * For Edit: only what the person changed since the form opened. A teammate's change to another
 * field is then never undone by this save, including after "Load latest details".
 * The organization, lab and contact are one choice and travel together.
 */
function changedOnly(payload: LeadPayload, opened: LeadPayload): LeadPayload {
  const same = (key: keyof LeadPayload) => JSON.stringify(payload[key] ?? null) === JSON.stringify(opened[key] ?? null);
  const customer = (["organization", "lab", "contact"] as const).some(key => !same(key));
  return Object.fromEntries(Object.entries(payload).filter(([key]) =>
    key === "note" || (key === "organization" || key === "lab" || key === "contact" ? customer : !same(key as keyof LeadPayload)))) as LeadPayload;
}

const titles: Record<EditorMode, string> = { create: "New lead", edit: "Edit lead", follow_up: "Log follow-up", reopen: "Reopen lead", note: "Add note" };
const saveLabels: Record<EditorMode, string> = { create: "Save lead", edit: "Save changes", follow_up: "Save follow-up", reopen: "Reopen lead", note: "Save note" };

/**
 * New lead, Edit, Log follow-up, Reopen and Add note. A failed save keeps everything typed and
 * says what to retry; the same request id is sent again, so a retry cannot write twice.
 */
export function LeadEditor({ request, store, staff, userId, today, timezone, onSaved, onCancel, onRefresh }: {
  request: EditorRequest; store: CrmStore; staff: readonly StaffMember[]; userId: string; today: string; timezone: string;
  onSaved: (leadId: string) => void; onCancel: () => void;
  /** Load the latest version of the lead after a teammate's change, keeping this draft. */
  onRefresh: () => Promise<void>;
}) {
  const { mode, lead, intake } = request;
  const [draft, setDraft] = useState(() => startingDraft(request, userId, staff));
  const opened = useRef(draft);
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const requestId = useRef(crypto.randomUUID());
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(current => ({ ...current, [key]: value }));
  const customerFields = mode === "create" || mode === "edit";
  const choosingNext = mode === "reopen" || (mode === "follow_up" && draft.decision === "next") || (customerFields && !closed(draft.stage));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    const whole = payloadOf(mode, draft, intake);
    const invalidAmount = [whole.hardware_estimate, whole.software_annual_estimate].some(value => Number.isNaN(value));
    const payload = mode === "edit" ? changedOnly(whole, payloadOf(mode, opened.current, intake)) : whole;
    const problem = invalidAmount ? "Enter estimates as amounts of zero or more, or leave them blank." : writeProblem(mode, payload, lead ?? null, staff);
    if (problem) { setError({ message: problem, stale: false }); return; }
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await store.write({ requestId: requestId.current, action: mode, leadId: lead?.id, expectedVersion: lead?.version, lead: payload });
      onSaved(result.leadId);
    } catch (failure) {
      const known = failure instanceof CrmError ? failure : new CrmError("unavailable", "That save did not finish. Nothing was duplicated: retry to finish it.");
      setError({ message: known.message, stale: known.code === "stale" });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const input = (label: string, key: keyof Draft, props: { type?: string; required?: boolean; placeholder?: string; inputMode?: "decimal"; min?: string } = {}) =>
    <label>{label}<input type={props.type ?? "text"} value={draft[key]} required={props.required} placeholder={props.placeholder} inputMode={props.inputMode} min={props.min}
      onChange={event => set(key, event.target.value as never)} /></label>;
  const select = <T extends string>(label: string, key: keyof Draft, options: readonly { id: T; label: string }[]) =>
    <label>{label}<select value={draft[key]} onChange={event => set(key, event.target.value as never)}>
      {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select></label>;
  const stageOptions = mode === "follow_up" || mode === "reopen" ? openStages
    : [...openStages, { id: "won" as StageId, label: "Won" }, { id: "lost" as StageId, label: "Lost" }];

  return <PipelineDialog className="crm-editor" labelledBy="crm-editor-title" onClose={onCancel}>
    <form onSubmit={event => void save(event)} noValidate>
      <header>
        <h2 id="crm-editor-title">{titles[mode]}</h2>
        <button type="button" className="crm-quiet" onClick={onCancel}>Cancel</button>
      </header>

      {lead && mode !== "edit" ? <p className="crm-editor-context"><strong>{lead.organization}</strong>
        {mode === "follow_up" && lead.nextAction ? <> · {lead.nextAction} · due {dayLabel(lead.dueOn)}</> : null}
        {mode === "reopen" ? <> · closed as {stageLabel(lead.stage).toLowerCase()}</> : null}</p> : null}
      {intake ? <p className="crm-editor-context">From the website request “{intake.application}” received {timestampLabel(intake.receivedAt, timezone)}.</p> : null}

      {customerFields ? <>
        <fieldset><legend>Customer</legend>
          {input("Organization", "organization", { required: true })}
          <div className="crm-pair">{input("Lab", "lab")}{input("Contact name", "contactName")}</div>
          <div className="crm-pair">{input("Contact email", "contactEmail", { type: "email" })}{input("Contact phone", "contactPhone", { type: "tel" })}</div>
          {input("Contact title", "contactTitle")}
        </fieldset>
        <fieldset><legend>Opportunity</legend>
          {input("Opportunity", "title", { placeholder: "What they want to buy" })}
          <div className="crm-pair">{select("Lead source", "source", sources)}{select("Priority", "priority", priorities)}</div>
          {input("Product interest", "productInterest")}
          <div className="crm-pair">{select("Stage", "stage", stageOptions)}{select("Funding", "funding", fundingOptions)}</div>
          <div className="crm-pair">{input("Funding note", "fundingNote")}{input("Expected purchase date", "expectedPurchaseOn", { type: "date" })}</div>
          <div className="crm-pair">
            {input("Hardware estimate (USD, one-time)", "hardwareEstimate", { inputMode: "decimal", placeholder: "Leave blank if unknown" })}
            {input("Software estimate (USD per year)", "softwareAnnualEstimate", { inputMode: "decimal", placeholder: "Leave blank if unknown" })}
          </div>
        </fieldset>
      </> : null}

      {mode === "follow_up" ? <>
        <label>Outcome<textarea required value={draft.note} placeholder="What happened?" onChange={event => set("note", event.target.value)} /></label>
        <fieldset className="crm-decision"><legend>What happens next</legend>
          {([["next", "Assign the next step"], ["won", "Mark won"], ["lost", "Mark lost"]] as const).map(([value, label]) =>
            <label key={value}><input type="radio" name="crm-decision" checked={draft.decision === value} onChange={() => set("decision", value)} />{label}</label>)}
        </fieldset>
      </> : null}

      {choosingNext ? <fieldset><legend>{mode === "follow_up" ? "Next step" : "Next step and owner"}</legend>
        {input("Next action", "nextAction", { required: true, placeholder: "What needs to happen next?" })}
        <div className="crm-pair">
          <label>Owner<select value={draft.ownerId} required onChange={event => set("ownerId", event.target.value)}>
            <option value="">Choose…</option>
            {staff.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select></label>
          {input("Due date", "dueOn", { type: "date", required: true, min: mode === "create" ? undefined : today })}
        </div>
        {mode === "follow_up" || mode === "reopen" ? <div className="crm-pair">{select("Stage", "stage", stageOptions)}{mode === "follow_up" ? select("Funding", "funding", fundingOptions) : <span />}</div> : null}
      </fieldset> : null}

      {mode !== "follow_up" ? <label>{mode === "note" ? "Note" : mode === "reopen" ? "Why it is reopening" : "Note for the history"}
        <textarea required={mode === "note"} value={draft.note} placeholder={mode === "note" ? "A call, an email or anything a teammate should know" : "Optional"}
          onChange={event => set("note", event.target.value)} /></label> : null}

      {error ? <p className="crm-form-error" role="alert">{error.message}
        {error.stale ? <button type="button" className="crm-quiet" onClick={() => void onRefresh().then(() => setError({ message: "Latest details loaded. Check your draft, then save again.", stale: false }))}>Load latest details</button> : null}</p> : null}
      <footer>
        <button type="button" className="crm-quiet" onClick={onCancel}>Cancel</button>
        <button type="submit" className="px-button is-primary" disabled={saving}>{saving ? "Saving…" : error ? "Retry" : saveLabels[mode]}</button>
      </footer>
    </form>
  </PipelineDialog>;
}

/** The selected lead: who owns it, what happens next and when, then everything known and the history. */
export function LeadPanel({ leadId, store, staff, today, timezone, revision, onClose, onEdit }: {
  leadId: string; store: CrmStore; staff: readonly StaffMember[]; today: string; timezone: string;
  /** Changes whenever a save or a teammate's update may have altered the lead. */
  revision: number;
  onClose: () => void; onEdit: (request: EditorRequest) => void;
}) {
  const [lead, setLead] = useState<Lead | null>(null);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [quotes, setQuotes] = useState<IntakeItem[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    Promise.all([store.lead(leadId), store.activities(leadId), store.relatedQuotes(leadId)]).then(([nextLead, nextActivities, nextQuotes]) => {
      if (!current) return;
      setLead(nextLead);
      setActivities(nextActivities);
      setQuotes(nextQuotes);
      setState(nextLead ? "ready" : "missing");
    }).catch(() => { if (current) setState(previous => previous === "ready" ? "ready" : "error"); });
    return () => { current = false; };
  }, [store, leadId, revision, attempt]);

  const owner = (id: string | null) => id ? staff.find(member => member.id === id)?.name ?? "Former staff" : "Unassigned";
  const due = lead ? dueState(lead, today) : "none";
  const facts: [string, ReactNode][] = lead ? [
    ["Institution", lead.organization],
    ["Lab", lead.lab ?? "Not recorded"],
    ["Contact", lead.contact ? <>{lead.contact.name}{lead.contact.title ? <small>{lead.contact.title}</small> : null}
      {lead.contact.email ? <small><a href={`mailto:${lead.contact.email}`}>{lead.contact.email}</a></small> : null}
      {lead.contact.phone ? <small>{lead.contact.phone}</small> : null}</> : "Not recorded"],
    ["Opportunity", lead.title],
    ["Source", sourceLabel(lead.source)],
    ["Stage", stageLabel(lead.stage)],
    ["Funding", <>{fundingLabel(lead.funding)}{lead.fundingNote ? <small>{lead.fundingNote}</small> : null}</>],
    ["Product interest", lead.productInterest ?? "Not recorded"],
    ["Hardware estimate", <>{moneyLabel(lead.hardwareEstimate)}{lead.hardwareEstimate != null ? <small>One-time</small> : null}</>],
    ["Software estimate", <>{moneyLabel(lead.softwareAnnualEstimate)}{lead.softwareAnnualEstimate != null ? <small>Per year</small> : null}</>],
    ["Expected purchase", lead.expectedPurchaseOn ? dayLabel(lead.expectedPurchaseOn) : "Not recorded"],
    ["Priority", priorityLabel(lead.priority)],
  ] : [];

  return <PipelineDialog className="crm-panel" labelledBy="crm-panel-title" onClose={onClose}>
    <button type="button" className="px-home-button crm-panel-back" onClick={onClose}><ArrowLeft size={15} aria-hidden="true" />Sales pipeline</button>
    <header>
      <div>
        <p>{lead ? [lead.lab, lead.contact?.name].filter(Boolean).join(" · ") || "Lead" : "Lead"}</p>
        <h2 id="crm-panel-title">{lead?.organization ?? (state === "loading" ? "Loading…" : "Lead")}</h2>
      </div>
      <button type="button" className="crm-quiet crm-panel-close" onClick={onClose}>Close</button>
    </header>

    {state === "loading" ? <p role="status" className="crm-empty">Loading this lead…</p> : null}
    {state === "missing" ? <p role="status" className="crm-empty">This lead is not available. It may have been removed, or it belongs to another project.</p> : null}
    {state === "error" ? <p role="alert" className="crm-empty">This lead could not be loaded. <button type="button" className="crm-quiet" onClick={() => { setState("loading"); setAttempt(count => count + 1); }}>Retry</button></p> : null}

    {lead && state === "ready" ? <>
      <section className="crm-next" aria-label={closed(lead.stage) ? "Outcome" : "Next action"}>
        {closed(lead.stage) ? <>
          <p>Closed</p>
          <h3>{stageLabel(lead.stage)}</h3>
          <p>{lead.closedAt ? timestampLabel(lead.closedAt, timezone) : null}{lead.closeReason ? ` · ${lead.closeReason}` : ""}</p>
        </> : <>
          <p>Next action</p>
          <h3>{lead.nextAction ?? "No next action"}</h3>
          <p><time dateTime={lead.dueOn ?? undefined} className={due === "overdue" ? "is-fault" : undefined}>
            {due === "overdue" ? "Overdue · " : due === "today" ? "Due today · " : "Due "}{dayLabel(lead.dueOn)}</time> · {owner(lead.ownerId)}</p>
        </>}
      </section>
      <div className="crm-panel-actions">
        {closed(lead.stage)
          ? <button type="button" className="px-button is-primary" onClick={() => onEdit({ mode: "reopen", lead })}>Reopen</button>
          : <button type="button" className="px-button is-primary" onClick={() => onEdit({ mode: "follow_up", lead })}>Log follow-up</button>}
        <button type="button" className="px-button" onClick={() => onEdit({ mode: "note", lead })}>Add note</button>
        <button type="button" className="px-button" onClick={() => onEdit({ mode: "edit", lead })}>Edit</button>
      </div>

      <dl className="crm-facts">{facts.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}</dl>

      <section aria-label="Related quote requests">
        <h3 className="px-section-label">Related quote requests · {quotes.length}</h3>
        {quotes.length ? <ul className="crm-related">{quotes.map(quote => <li key={quote.quoteRequestId}>
          <strong>{quote.application}</strong>
          <span>{timestampLabel(quote.receivedAt, timezone)} · {quote.contactName}</span>
          <span>{quote.message}</span>
        </li>)}</ul> : <p className="crm-empty">None linked.</p>}
      </section>

      <section aria-label="Activity">
        <h3 className="px-section-label">Activity · {activities.length}</h3>
        <ol className="crm-activity">{activities.map(activity => <li key={activity.id}>
          <p><strong>{activityTitle(activity.kind)}</strong> · <time dateTime={activity.occurredAt}>{timestampLabel(activity.occurredAt, timezone)}</time>
            {activity.detail.actor_name ? ` · ${activity.detail.actor_name}` : ""}</p>
          {activity.body ? <p className="crm-activity-body">{activity.body}</p> : null}
          {activityLines(activity).map(line => <p key={line} className="crm-activity-line">{line}</p>)}
        </li>)}</ol>
      </section>
    </> : null}
  </PipelineDialog>;
}
