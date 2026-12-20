// LOCAL PREVIEW AND TESTS ONLY. Loaded by a dynamic import that exists only in a development
// build started with VITE_CRM_PREVIEW=true, so none of this reaches a release bundle.
//
// An in-memory stand-in for the sales pipeline tables and functions. It follows the same rules
// as the database (pipeline.ts states them once), so the screen behaves the same on fixtures.
// Institutions are named as in the build brief; every lab, person, address and amount is made up.

import {
  CrmError, calendarDay, closed, queue, staleMessage, summarize, writeProblem,
  type Activity, type ActivityDetail, type Lead, type LeadPayload, type StaffMember, type TaskDetail,
} from "./pipeline";
import type { CrmStore, DirectoryOrganization, IntakeItem, LeadWrite } from "./crmStore";

/** The business time zone of the fixture world. The live store asks the database instead. */
export const fixtureTimeZone = "America/Detroit";

export const fixtureStaff: StaffMember[] = [
  { id: "f0000000-0000-4000-8000-0000000000e1", name: "Berkley" },
  { id: "f0000000-0000-4000-8000-0000000000e2", name: "Binod" },
  { id: "f0000000-0000-4000-8000-0000000000e3", name: "EJ" },
  { id: "f0000000-0000-4000-8000-0000000000e4", name: "Jake" },
];
const [berkley] = fixtureStaff;

type Quote = IntakeItem & { leadId: string | null };
type State = { leads: Lead[]; activities: Record<string, Activity[]>; quotes: Quote[]; requests: Record<string, { leadId: string; version: number }>; counter: number };

const task = (title: string, due_on: string, owner: StaffMember): TaskDetail => ({ title, due_on, owner_id: owner.id, owner_name: owner.name });

function initialState(): State {
  const penn: Lead = {
    id: "f6000000-0000-4000-8000-000000000001", version: 2, title: "Greenhouse irrigation system",
    organizationId: "f3000000-0000-4000-8000-000000000001", organization: "Penn State",
    labId: "f4000000-0000-4000-8000-000000000001", lab: "Controlled Environment Lab",
    contactId: "f5000000-0000-4000-8000-000000000001",
    contact: { name: "Dr. Alex Morgan", email: "alex.morgan@pennstate.example.invalid", phone: "555-0101", title: "Associate Professor" },
    source: "website_quote", productInterest: "48 pots with moisture control", priority: "normal", ownerId: berkley.id,
    stage: "quote_sent", funding: "unknown", fundingNote: null, expectedPurchaseOn: null,
    hardwareEstimate: 18500, softwareAnnualEstimate: 2400,
    nextAction: "Follow up on the quote", dueOn: "2027-01-06", closedAt: null, closeReason: null,
    createdAt: "2026-12-08T14:55:00.000Z", updatedAt: "2026-12-15T15:30:00.000Z",
  };
  const umass: Lead = {
    id: "f6000000-0000-4000-8000-000000000002", version: 1, title: "Grant-funded drought study system",
    organizationId: "f3000000-0000-4000-8000-000000000002", organization: "UMass Amherst",
    labId: "f4000000-0000-4000-8000-000000000002", lab: "Plant Stress Physiology Lab",
    contactId: "f5000000-0000-4000-8000-000000000002",
    contact: { name: "Dr. Jamie Rivera", email: "jamie.rivera@umass.example.invalid", phone: "555-0102", title: "Principal Investigator" },
    source: "personal_contact", productInterest: "Sensors and irrigation for a drought study", priority: "normal", ownerId: berkley.id,
    stage: "quote_sent", funding: "grant_pending", fundingNote: null, expectedPurchaseOn: null,
    hardwareEstimate: null, softwareAnnualEstimate: null,
    nextAction: "Check on the grant application", dueOn: "2027-01-15", closedAt: null, closeReason: null,
    createdAt: "2026-12-15T16:05:00.000Z", updatedAt: "2026-12-15T16:05:00.000Z",
  };
  const quote = (id: string, receivedAt: string, fields: Partial<Quote>): Quote => ({
    quoteRequestId: id, receivedAt, status: "unassigned", organization: null, contactName: "", contactEmail: "", contactPhone: null,
    application: "", timeline: null, message: "", leadId: null, ...fields,
  });
  return {
    leads: [penn, umass],
    activities: {
      [penn.id]: [
        { id: "f7000000-0000-4000-8000-000000000002", kind: "follow_up", actorId: berkley.id, occurredAt: "2026-12-15T15:30:00.000Z",
          body: "Quote sent. Check whether the lab has questions about pricing or installation.",
          detail: { actor_name: berkley.name, stage: { from: "quote_requested", to: "quote_sent" },
            completed_task: task("Prepare and send the quote", "2026-12-15", berkley), next_task: task("Follow up on the quote", "2027-01-06", berkley) } },
        { id: "f7000000-0000-4000-8000-000000000001", kind: "created", actorId: berkley.id, occurredAt: "2026-12-08T14:55:00.000Z",
          body: "Website quote request for a greenhouse irrigation system.",
          detail: { actor_name: berkley.name, stage: { to: "quote_requested" }, funding: { to: "unknown" }, owner: { to: berkley.id, to_name: berkley.name },
            next_task: task("Prepare and send the quote", "2026-12-15", berkley), quote_request_id: "f1000000-0000-4000-8000-000000000003" } },
      ],
      [umass.id]: [
        { id: "f7000000-0000-4000-8000-000000000003", kind: "created", actorId: berkley.id, occurredAt: "2026-12-15T16:05:00.000Z",
          body: "Quote requested for a grant application. Ask about the funding timeline at the next check-in.",
          detail: { actor_name: berkley.name, stage: { to: "quote_sent" }, funding: { to: "grant_pending" }, owner: { to: berkley.id, to_name: berkley.name },
            next_task: task("Check on the grant application", "2027-01-15", berkley) } },
      ],
    },
    quotes: [
      quote("f1000000-0000-4000-8000-000000000001", "2026-12-18T15:25:00.000Z", { organization: "Sample University", contactName: "A. Lee",
        contactEmail: "lee@example.invalid", application: "Greenhouse study", timeline: "Spring 2027", message: "Request for a 100-pot system" }),
      quote("f1000000-0000-4000-8000-000000000002", "2026-12-17T15:25:00.000Z", { contactName: "J. Taylor",
        contactEmail: "taylor@example.invalid", application: "Field trial", message: "Pricing for a field study" }),
      quote("f1000000-0000-4000-8000-000000000003", "2026-12-08T14:40:00.000Z", { status: "assigned", leadId: penn.id, organization: "Penn State",
        contactName: "Dr. Alex Morgan", contactEmail: "alex.morgan@pennstate.example.invalid", application: "Greenhouse irrigation system",
        timeline: "Early 2027", message: "Quote for 48 pots with moisture control" }),
    ],
    requests: {},
    counter: 0,
  };
}

type Options = {
  /** sessionStorage key. Omit to keep changes in memory only. */
  storageKey?: string;
  /** The signed-in person, for the "who made each change" record. */
  actorId?: string;
  now?: () => Date;
  /** Tests: make the next saves fail before or after they are applied, as a dropped connection would. */
  fail?: () => "before" | "after" | null;
};

const text = (value: string | null | undefined) => value?.trim() || null;

/** The fixture store. `state` is exposed for tests; the screen only uses the CrmStore methods. */
export function fixtureCrmStore(options: Options = {}): CrmStore & { state(): State } {
  const now = options.now ?? (() => new Date());
  const actor = fixtureStaff.find(member => member.id === options.actorId) ?? fixtureStaff[2];
  const listeners = new Set<() => void>();
  let state = initialState();
  if (options.storageKey) {
    try {
      const saved = sessionStorage.getItem(options.storageKey);
      if (saved) state = JSON.parse(saved) as State;
    } catch { /* A local file preview may disallow storage: keep changes in memory. */ }
  }
  const commit = (next: State) => {
    state = next;
    if (options.storageKey) {
      try { sessionStorage.setItem(options.storageKey, JSON.stringify(state)); } catch { /* In memory only. */ }
    }
    listeners.forEach(listener => listener());
  };
  const id = (prefix: string, draft: State) => `${prefix}${String(++draft.counter).padStart(6, "0")}-0000-4000-8000-000000000000`;
  const name = (staffId: string | null | undefined) => fixtureStaff.find(member => member.id === staffId)?.name ?? (staffId ? "Former staff" : null);
  const taskOf = (title: string, due: string, ownerId: string | null): TaskDetail => ({ title, due_on: due, owner_id: ownerId, owner_name: name(ownerId) });
  const clone = (): State => JSON.parse(JSON.stringify(state)) as State;

  /** Find or add the organization, lab and contact a payload names, as the database does. */
  function customer(draft: State, payload: LeadPayload) {
    const organization = payload.organization!.trim();
    const sameOrg = draft.leads.find(lead => lead.organization.toLowerCase() === organization.toLowerCase());
    const organizationId = sameOrg?.organizationId ?? id("f3", draft);
    const lab = text(payload.lab);
    const sameLab = lab ? draft.leads.find(lead => lead.organizationId === organizationId && lead.lab?.toLowerCase() === lab.toLowerCase()) : undefined;
    const contactName = text(payload.contact?.name) ?? text(payload.contact?.email);
    const sameContact = contactName ? draft.leads.find(lead => lead.organizationId === organizationId && lead.contact
      && (lead.contact.name.toLowerCase() === contactName.toLowerCase() || (payload.contact?.email && lead.contact.email === payload.contact.email.trim().toLowerCase()))) : undefined;
    const contact = contactName ? { name: contactName, email: text(payload.contact?.email)?.toLowerCase() ?? null, phone: text(payload.contact?.phone), title: text(payload.contact?.title) } : null;
    if (sameContact && contact) {
      // One person, one record: every lead that points at the contact sees the correction.
      for (const lead of draft.leads) if (lead.contactId === sameContact.contactId) lead.contact = contact;
    }
    return {
      organizationId, organization: sameOrg?.organization ?? organization,
      labId: lab ? sameLab?.labId ?? id("f4", draft) : null, lab: lab ? sameLab?.lab ?? lab : null,
      contactId: contact ? sameContact?.contactId ?? id("f5", draft) : null, contact,
    };
  }

  function create(draft: State, payload: LeadPayload, kind: "created" | "imported", at: string): Lead {
    const problem = writeProblem("create", payload, null, fixtureStaff);
    if (problem) throw new CrmError("validation", problem);
    const stage = payload.stage ?? "new";
    const isClosed = closed(stage);
    const lead: Lead = {
      id: id("f6", draft), version: 1,
      title: text(payload.title) ?? text(payload.product_interest) ?? "Sales opportunity",
      ...customer(draft, payload),
      source: payload.source ?? "other", productInterest: text(payload.product_interest), priority: payload.priority ?? "normal",
      ownerId: payload.owner_id ?? null, stage, funding: payload.funding_status ?? "unknown", fundingNote: text(payload.funding_note),
      expectedPurchaseOn: payload.expected_purchase_on ?? null,
      hardwareEstimate: payload.hardware_estimate ?? null, softwareAnnualEstimate: payload.software_annual_estimate ?? null,
      nextAction: isClosed ? null : payload.next_action!.trim(), dueOn: isClosed ? null : payload.due_on!,
      closedAt: isClosed ? at : null, closeReason: isClosed ? text(payload.close_reason) ?? text(payload.note) : null,
      createdAt: at, updatedAt: at,
    };
    const detail: ActivityDetail = { actor_name: actor.name, stage: { to: lead.stage }, funding: { to: lead.funding } };
    if (lead.ownerId) detail.owner = { to: lead.ownerId, to_name: name(lead.ownerId) };
    if (!isClosed) detail.next_task = taskOf(lead.nextAction!, lead.dueOn!, lead.ownerId);
    if (payload.quote_request_id) {
      const quote = draft.quotes.find(item => item.quoteRequestId === payload.quote_request_id);
      if (!quote) throw new CrmError("missing", "This website request is no longer in the queue.");
      if (quote.leadId) throw new CrmError("validation", "That website request is already linked to a lead.");
      quote.status = "assigned";
      quote.leadId = lead.id;
      detail.quote_request_id = quote.quoteRequestId;
    }
    draft.leads.push(lead);
    draft.activities[lead.id] = [{ id: id("f7", draft), kind, body: text(payload.note), detail, actorId: actor.id, occurredAt: at }];
    return lead;
  }

  function change(draft: State, request: LeadWrite, at: string) {
    const lead = draft.leads.find(item => item.id === request.leadId);
    if (!lead) throw new CrmError("missing", "This lead no longer exists.");
    const payload = request.lead;
    const note = text(payload.note);
    const history = draft.activities[lead.id] ??= [];
    if (request.action === "note") {
      if (!note) throw new CrmError("validation", "Write the note before saving.");
      history.unshift({ id: id("f7", draft), kind: "note", body: note, detail: { actor_name: actor.name }, actorId: actor.id, occurredAt: at });
      return lead;
    }
    if (request.expectedVersion !== lead.version) throw new CrmError("stale", staleMessage);
    const before = { ...lead };
    const problem = writeProblem(request.action, payload, before, fixtureStaff);
    if (problem) throw new CrmError("validation", problem);

    const wasClosed = closed(before.stage);
    lead.stage = payload.stage ?? before.stage;
    lead.funding = payload.funding_status ?? before.funding;
    lead.ownerId = "owner_id" in payload ? payload.owner_id ?? null : before.ownerId;
    const isClosed = closed(lead.stage);
    const fields: string[] = [];
    if (request.action === "edit") {
      if ("organization" in payload) Object.assign(lead, customer(draft, payload));
      const set = <K extends keyof Lead>(key: K, present: boolean, value: Lead[K], label: string) => {
        if (present && lead[key] !== value) { lead[key] = value; fields.push(label); }
      };
      if (lead.organizationId !== before.organizationId) fields.push("organization");
      if (lead.labId !== before.labId) fields.push("lab");
      if (lead.contactId !== before.contactId) fields.push("contact");
      set("title", "title" in payload, text(payload.title) ?? before.title, "title");
      set("source", "source" in payload, payload.source ?? before.source, "source");
      set("productInterest", "product_interest" in payload, text(payload.product_interest), "product interest");
      set("priority", "priority" in payload, payload.priority ?? before.priority, "priority");
      set("fundingNote", "funding_note" in payload, text(payload.funding_note), "funding note");
      set("expectedPurchaseOn", "expected_purchase_on" in payload, payload.expected_purchase_on ?? null, "expected purchase date");
      set("hardwareEstimate", "hardware_estimate" in payload, payload.hardware_estimate ?? null, "hardware estimate");
      set("softwareAnnualEstimate", "software_annual_estimate" in payload, payload.software_annual_estimate ?? null, "annual software estimate");
    }
    const detail: ActivityDetail = {};
    if (lead.stage !== before.stage) detail.stage = { from: before.stage, to: lead.stage };
    if (lead.funding !== before.funding) detail.funding = { from: before.funding, to: lead.funding };
    if (lead.ownerId !== before.ownerId) detail.owner = { from: before.ownerId, from_name: name(before.ownerId), to: lead.ownerId, to_name: name(lead.ownerId) };
    if (fields.length) detail.fields = fields;

    const nextAction = "next_action" in payload ? text(payload.next_action) : before.nextAction;
    const dueOn = "due_on" in payload ? payload.due_on ?? null : before.dueOn;
    let hasTask = !wasClosed && Boolean(before.nextAction);
    if (request.action === "follow_up") {
      detail.completed_task = taskOf(before.nextAction!, before.dueOn!, before.ownerId);
      hasTask = false;
    }
    if (isClosed) {
      // A closed lead keeps no pending reminder.
      if (hasTask) detail.cancelled_task = taskOf(before.nextAction!, before.dueOn!, before.ownerId);
      lead.nextAction = null;
      lead.dueOn = null;
      lead.closedAt = before.closedAt ?? at;
      lead.closeReason = text(payload.close_reason) ?? note ?? before.closeReason;
    } else {
      lead.closedAt = null;
      lead.closeReason = null;
      lead.nextAction = nextAction;
      lead.dueOn = dueOn;
      if (!hasTask) detail.next_task = taskOf(nextAction!, dueOn!, lead.ownerId);
      else if (nextAction !== before.nextAction || dueOn !== before.dueOn)
        detail.task_change = { from: taskOf(before.nextAction!, before.dueOn!, before.ownerId), to: taskOf(nextAction!, dueOn!, lead.ownerId) };
    }
    if (!Object.keys(detail).length && !note) return lead;
    lead.version = before.version + 1;
    lead.updatedAt = at;
    const kind = request.action === "follow_up" ? "follow_up" : isClosed && !wasClosed ? "closed" : wasClosed && !isClosed ? "reopened" : "updated";
    history.unshift({ id: id("f7", draft), kind, body: note, detail: { ...detail, actor_name: actor.name }, actorId: actor.id, occurredAt: at });
    return lead;
  }

  const store: CrmStore & { state(): State } = {
    fixtures: true,
    state: () => state,
    async staff() { return fixtureStaff; },
    async summary(asOf) {
      return summarize(state.leads, asOf ?? calendarDay(now(), fixtureTimeZone), fixtureTimeZone, state.quotes.filter(quote => quote.status === "unassigned").length);
    },
    async leads(filters, today, page) {
      const all = queue(state.leads, filters, today);
      return { leads: all.slice(page.offset, page.offset + page.limit).map(lead => ({ ...lead })), total: all.length };
    },
    async lead(leadId) {
      const lead = state.leads.find(item => item.id === leadId);
      return lead ? { ...lead } : null;
    },
    async activities(leadId) { return (state.activities[leadId] ?? []).map(activity => ({ ...activity })); },
    async relatedQuotes(leadId) { return state.quotes.filter(quote => quote.leadId === leadId).map(quote => ({ ...quote })); },

    async write(request) {
      const replay = state.requests[request.requestId];
      if (replay) return replay;
      const failure = options.fail?.() ?? null;
      if (failure === "before") throw new CrmError("unavailable", "That save did not reach the server. Nothing was saved. Check the connection, then retry.");
      const draft = clone();
      const at = now().toISOString();
      const lead = request.action === "create" ? create(draft, request.lead, "created", at) : change(draft, request, at);
      const result = { leadId: lead.id, version: lead.version };
      draft.requests[request.requestId] = result;
      commit(draft);
      // The change is stored but the answer is lost. A retry with the same request id must not repeat it.
      if (failure === "after") throw new CrmError("unavailable", "That save did not reach the server. Nothing was saved. Check the connection, then retry.");
      return result;
    },

    async intake(limit) {
      const waiting = state.quotes.filter(quote => quote.status === "unassigned").sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.quoteRequestId.localeCompare(b.quoteRequestId));
      return { items: waiting.slice(0, limit).map(quote => ({ ...quote })), total: waiting.length };
    },
    async resolveIntake(requestId, quoteRequestId, action, leadId) {
      if (state.requests[requestId]) return;
      const draft = clone();
      const quote = draft.quotes.find(item => item.quoteRequestId === quoteRequestId);
      if (!quote) throw new CrmError("missing", "This website request is no longer in the queue.");
      if (quote.status === "assigned") throw new CrmError("validation", "That website request is already linked to a lead.");
      if (action === "dismiss") quote.status = "dismissed";
      else {
        const lead = draft.leads.find(item => item.id === leadId);
        if (!lead) throw new CrmError("validation", "Choose a lead to link this request to.");
        quote.status = "assigned";
        quote.leadId = lead.id;
        (draft.activities[lead.id] ??= []).unshift({ id: id("f7", draft), kind: "quote_linked", body: null,
          detail: { actor_name: actor.name, quote_request_id: quoteRequestId }, actorId: actor.id, occurredAt: now().toISOString() });
      }
      draft.requests[requestId] = { leadId: leadId ?? "", version: 0 };
      commit(draft);
    },

    async directory(query, page) {
      const term = query.trim().toLowerCase();
      const byId = new Map<string, DirectoryOrganization>();
      for (const lead of state.leads) {
        const entry = byId.get(lead.organizationId) ?? { id: lead.organizationId, name: lead.organization, labs: [], contacts: [], opportunities: [] };
        byId.set(lead.organizationId, entry);
        if (lead.labId && lead.lab && !entry.labs.some(lab => lab.id === lead.labId)) entry.labs.push({ id: lead.labId, name: lead.lab });
        if (lead.contactId && lead.contact && !entry.contacts.some(contact => contact.id === lead.contactId))
          entry.contacts.push({ id: lead.contactId, ...lead.contact, labId: lead.labId });
        entry.opportunities.push({ id: lead.id, title: lead.title, stage: lead.stage, labId: lead.labId, contactId: lead.contactId });
      }
      const all = [...byId.values()].filter(entry => !term || entry.name.toLowerCase().includes(term)).sort((a, b) => a.name.localeCompare(b.name));
      return { organizations: all.slice(page.offset, page.offset + page.limit), total: all.length };
    },

    async importLeads(requestId, rows) {
      const replay = state.requests[requestId];
      if (replay) return { created: replay.version };
      const draft = clone();
      const at = now().toISOString();
      rows.forEach((row, index) => {
        try { create(draft, { ...row, quote_request_id: undefined }, "imported", at); }
        catch (error) { throw new CrmError("validation", `Row ${index + 1}: ${(error as Error).message}`); }
      });
      draft.requests[requestId] = { leadId: "", version: rows.length };
      commit(draft);
      return { created: rows.length };
    },

    subscribe(onChange) {
      listeners.add(onChange);
      return () => { listeners.delete(onChange); };
    },
    reset() { commit(initialState()); },
  };
  return store;
}

let preview: ReturnType<typeof fixtureCrmStore> | null = null;
/** The one fixture store of a local preview: the tile and the pipeline read the same sample leads. Kept for the tab's session. */
export function previewCrmStore() {
  preview ??= fixtureCrmStore({ storageKey: "exacth2o-crm-preview-v2" });
  return preview;
}
/** Who the preview acts as. */
export const previewUserId = fixtureStaff[2].id;
