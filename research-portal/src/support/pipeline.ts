/**
 * Sales pipeline rules shared by the screen, the Supabase store and the local fixture store.
 * Pure: no React, no network. The database functions in
 * supabase/migrations/20261219120000_create_crm_pipeline.sql enforce the same rules on save.
 */

export const stages = [
  { id: "new", label: "New" },
  { id: "contacted", label: "Contacted" },
  { id: "qualified", label: "Qualified" },
  { id: "quote_requested", label: "Quote requested" },
  { id: "quote_sent", label: "Quote sent" },
  { id: "written_into_grant", label: "Written into grant" },
  { id: "won", label: "Won" },
  { id: "lost", label: "Lost" },
] as const;
export type StageId = typeof stages[number]["id"];
export const openStages = stages.filter(stage => stage.id !== "won" && stage.id !== "lost");

/** Funding is tracked apart from the stage: a sent quote can be waiting on a grant decision. */
export const fundingOptions = [
  { id: "unknown", label: "Unknown" },
  { id: "grant_pending", label: "Grant pending" },
  { id: "grant_awarded", label: "Grant awarded" },
  { id: "budget_approved", label: "Budget approved" },
  { id: "other", label: "Other" },
] as const;
export type FundingId = typeof fundingOptions[number]["id"];

export const sources = [
  { id: "website_quote", label: "Website quote request" },
  { id: "personal_contact", label: "Personal contact" },
  { id: "conference", label: "Conference" },
  { id: "referral", label: "Referral" },
  { id: "email", label: "Email" },
  { id: "import", label: "Imported list" },
  { id: "other", label: "Other" },
] as const;
export type SourceId = typeof sources[number]["id"];

export const priorities = [
  { id: "low", label: "Low" },
  { id: "normal", label: "Normal" },
  { id: "high", label: "High" },
] as const;
export type PriorityId = typeof priorities[number]["id"];

const labelOf = (options: readonly { id: string; label: string }[], id: string | null | undefined) =>
  options.find(option => option.id === id)?.label ?? (id ? id : "—");
export const stageLabel = (id: string | null | undefined) => labelOf(stages, id);
export const fundingLabel = (id: string | null | undefined) => labelOf(fundingOptions, id);
export const sourceLabel = (id: string | null | undefined) => labelOf(sources, id);
export const priorityLabel = (id: string | null | undefined) => labelOf(priorities, id);

export type LeadContact = { name: string; email: string | null; phone: string | null; title: string | null };

export type Lead = {
  id: string;
  /** Raised by every saved change. A save names the version it was based on. */
  version: number;
  title: string;
  organizationId: string;
  organization: string;
  labId: string | null;
  lab: string | null;
  contactId: string | null;
  contact: LeadContact | null;
  source: SourceId;
  productInterest: string | null;
  priority: PriorityId;
  /** An approved staff account id. Names come from the staff lookup. */
  ownerId: string | null;
  stage: StageId;
  funding: FundingId;
  fundingNote: string | null;
  expectedPurchaseOn: string | null;
  /** Null until someone enters an estimate. Never derived from a price list. */
  hardwareEstimate: number | null;
  softwareAnnualEstimate: number | null;
  /** The one open task. Both are null once the lead is won or lost. */
  nextAction: string | null;
  dueOn: string | null;
  closedAt: string | null;
  closeReason: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StaffMember = { id: string; name: string };

export type TaskDetail = { title: string; due_on: string; owner_id?: string | null; owner_name?: string | null };
export type ActivityDetail = {
  actor_name?: string | null;
  stage?: { from?: string; to: string };
  funding?: { from?: string; to: string };
  owner?: { from?: string | null; from_name?: string | null; to?: string | null; to_name?: string | null };
  completed_task?: TaskDetail;
  cancelled_task?: TaskDetail;
  next_task?: TaskDetail;
  task_change?: { from: TaskDetail; to: TaskDetail };
  fields?: string[];
  quote_request_id?: string;
};
export type ActivityKind = "created" | "imported" | "note" | "follow_up" | "updated" | "closed" | "reopened" | "quote_linked" | "quote_unlinked";
export type Activity = { id: string; kind: ActivityKind; body: string | null; detail: ActivityDetail; actorId: string | null; occurredAt: string };

/** The body of a save, in the shape the database function reads. A key that is absent is left as it was. */
export type LeadPayload = {
  organization?: string;
  lab?: string | null;
  contact?: { name?: string | null; email?: string | null; phone?: string | null; title?: string | null } | null;
  title?: string;
  source?: SourceId;
  product_interest?: string | null;
  priority?: PriorityId;
  stage?: StageId;
  funding_status?: FundingId;
  funding_note?: string | null;
  expected_purchase_on?: string | null;
  hardware_estimate?: number | null;
  software_annual_estimate?: number | null;
  owner_id?: string | null;
  next_action?: string | null;
  due_on?: string | null;
  note?: string | null;
  close_reason?: string | null;
  quote_request_id?: string | null;
};
export type LeadAction = "create" | "edit" | "follow_up" | "reopen" | "note";

export type PipelineSummary = {
  /** The business day the counts were taken for, as a calendar date. */
  today: string;
  timezone: string;
  openLeads: number;
  dueNow: number;
  overdue: number;
  dueToday: number;
  upcoming: number;
  quotesSent: number;
  grantPending: number;
  closed: number;
  won: number;
  lost: number;
  wonCustomers: number;
  /** Sums cover only the leads that have an estimate; the `Known` counts say how many that is. */
  openHardwareTotal: number | null;
  openHardwareKnown: number;
  openSoftwareAnnualTotal: number | null;
  openSoftwareKnown: number;
  intakeUnassigned: number;
};

export const showOptions = [
  { id: "open", label: "Open leads" },
  { id: "due_now", label: "Due now" },
  { id: "overdue", label: "Overdue" },
  { id: "today", label: "Due today" },
  { id: "upcoming", label: "Upcoming" },
  { id: "closed", label: "Closed" },
] as const;
export type ShowId = typeof showOptions[number]["id"];

export type LeadFilters = {
  query: string;
  ownerId: string | null;
  show: ShowId;
  stage: StageId | null;
  funding: FundingId | null;
  source: SourceId | null;
};
export const defaultFilters: LeadFilters = { query: "", ownerId: null, show: "open", stage: null, funding: null, source: null };

/** A calendar date in one time zone. Due dates are compared with the business day, never with UTC. */
export function calendarDay(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const isDay = (value: string | null | undefined): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
export const isCalendarDay = isDay;

/** "Jan 6, 2027". The year is always shown: a follow-up can sit across New Year. */
export function dayLabel(day: string | null | undefined) {
  if (!isDay(day)) return "—";
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function timestampLabel(value: string, timeZone: string) {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return "—";
  return time.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone });
}

export const closed = (stage: StageId) => stage === "won" || stage === "lost";

export type DueState = "overdue" | "today" | "upcoming" | "none";
export function dueState(lead: Pick<Lead, "stage" | "dueOn">, today: string): DueState {
  if (closed(lead.stage) || !lead.dueOn) return "none";
  return lead.dueOn < today ? "overdue" : lead.dueOn === today ? "today" : "upcoming";
}

export function included(lead: Lead, filters: LeadFilters, today: string) {
  const due = dueState(lead, today);
  const shown = filters.show === "closed" ? closed(lead.stage)
    : closed(lead.stage) ? false
    : filters.show === "due_now" ? due === "overdue" || due === "today"
    : filters.show === "open" ? true
    : due === filters.show;
  if (!shown) return false;
  if (filters.ownerId && lead.ownerId !== filters.ownerId) return false;
  if (filters.stage && lead.stage !== filters.stage) return false;
  if (filters.funding && lead.funding !== filters.funding) return false;
  if (filters.source && lead.source !== filters.source) return false;
  const term = filters.query.trim().toLowerCase();
  if (!term) return true;
  return [lead.organization, lead.lab, lead.contact?.name, lead.contact?.email, lead.title, lead.nextAction]
    .some(value => value?.toLowerCase().includes(term));
}

/** Overdue first, then today, then upcoming: one ascending date order. Closed leads: most recent first. */
export function compareLeads(a: Lead, b: Lead) {
  const aClosed = closed(a.stage), bClosed = closed(b.stage);
  if (aClosed !== bClosed) return aClosed ? 1 : -1;
  if (aClosed) return (b.closedAt ?? "").localeCompare(a.closedAt ?? "") || a.organization.localeCompare(b.organization);
  return (a.dueOn ?? "9999-12-31").localeCompare(b.dueOn ?? "9999-12-31") || a.organization.localeCompare(b.organization) || a.id.localeCompare(b.id);
}

export function queue(leads: Lead[], filters: LeadFilters, today: string) {
  return leads.filter(lead => included(lead, filters, today)).sort(compareLeads);
}

export function summarize(leads: Lead[], today: string, timezone: string, intakeUnassigned: number): PipelineSummary {
  const open = leads.filter(lead => !closed(lead.stage));
  const known = (values: (number | null)[]) => values.filter((value): value is number => value != null);
  const hardware = known(open.map(lead => lead.hardwareEstimate));
  const software = known(open.map(lead => lead.softwareAnnualEstimate));
  const sum = (values: number[]) => values.length ? values.reduce((total, value) => total + value, 0) : null;
  const due = (state: DueState) => open.filter(lead => dueState(lead, today) === state).length;
  return {
    today, timezone,
    openLeads: open.length,
    overdue: due("overdue"), dueToday: due("today"), upcoming: due("upcoming"),
    dueNow: due("overdue") + due("today"),
    quotesSent: open.filter(lead => lead.stage === "quote_sent").length,
    grantPending: open.filter(lead => lead.funding === "grant_pending").length,
    closed: leads.length - open.length,
    won: leads.filter(lead => lead.stage === "won").length,
    lost: leads.filter(lead => lead.stage === "lost").length,
    wonCustomers: new Set(leads.filter(lead => lead.stage === "won").map(lead => lead.organizationId)).size,
    openHardwareTotal: sum(hardware), openHardwareKnown: hardware.length,
    openSoftwareAnnualTotal: sum(software), openSoftwareKnown: software.length,
    intakeUnassigned,
  };
}

/** A failure the screen can explain. `stale` means a teammate saved first; the draft is kept. */
export class CrmError extends Error {
  constructor(readonly code: "validation" | "stale" | "forbidden" | "missing" | "unavailable", message: string) {
    super(message);
    this.name = "CrmError";
  }
}

export const staleMessage = "A teammate changed this lead after you opened it. Your draft is kept: review the latest details, then save again.";

/**
 * What a save must contain, checked before it is sent and again by the database.
 * Returns the first problem in words, or null.
 */
export function writeProblem(action: LeadAction, payload: LeadPayload, previous: Lead | null, staff: readonly StaffMember[]): string | null {
  const text = (value: string | null | undefined) => value?.trim() ?? "";
  if (action === "note") return text(payload.note) ? null : "Write the note before saving.";
  if (action === "create" && !text(payload.organization)) return "Enter an organization.";
  if (action === "edit" && "organization" in payload && !text(payload.organization)) return "Enter an organization.";
  const stage = payload.stage ?? previous?.stage ?? "new";
  const ownerId = "owner_id" in payload ? payload.owner_id ?? null : previous?.ownerId ?? null;
  const nextAction = "next_action" in payload ? text(payload.next_action) : previous?.nextAction ?? "";
  const dueOn = "due_on" in payload ? payload.due_on ?? "" : previous?.dueOn ?? "";
  if (action === "follow_up") {
    if (!previous || closed(previous.stage) || !previous.nextAction) return "This lead has no open follow-up to complete.";
    if (!text(payload.note)) return "Record the outcome of the follow-up.";
    if (!closed(stage) && nextAction.toLowerCase() === previous.nextAction.toLowerCase() && dueOn === previous.dueOn)
      return "Set the next action or change its date, or mark this lead won or lost.";
  }
  if (action === "reopen") {
    if (!previous || !closed(previous.stage)) return "This lead is already open.";
    if (closed(stage)) return "Choose an open stage to reopen this lead.";
  }
  for (const key of ["hardware_estimate", "software_annual_estimate"] as const) {
    const value = payload[key];
    if (value != null && (!Number.isFinite(value) || value < 0)) return "Enter estimates as amounts of zero or more, or leave them blank.";
  }
  if (payload.expected_purchase_on && !isDay(payload.expected_purchase_on)) return "Enter the expected purchase date as a calendar date.";
  if (ownerId && !staff.some(member => member.id === ownerId) && ownerId !== previous?.ownerId) return "Choose an owner from the sales team.";
  if (closed(stage)) return null;
  if (!ownerId || !staff.some(member => member.id === ownerId)) return "Choose an owner from the sales team.";
  if (!nextAction || !dueOn) return "An open lead needs a next action and a due date.";
  if (!isDay(dueOn)) return "Enter the due date as a calendar date.";
  return null;
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const moneyLabel = (value: number | null | undefined) => value == null ? "Not estimated" : money.format(value);

/** A sum with how much of the pipeline it covers. A missing estimate is left out, never counted as zero. */
export function estimateLabel(total: number | null, known: number, open: number) {
  if (!open) return "No open leads";
  if (!known || total == null) return "No estimates yet";
  return `${money.format(total)} · ${known} of ${open} ${open === 1 ? "lead" : "leads"} estimated`;
}

const taskLine = (task: TaskDetail) => `${task.title} · ${dayLabel(task.due_on)}${task.owner_name ? ` · ${task.owner_name}` : ""}`;

/** The facts of one history entry, one per line, built from what the save recorded. */
export function activityLines(activity: Activity): string[] {
  const detail = activity.detail ?? {};
  const lines: string[] = [];
  if (activity.kind === "created") lines.push("Lead created");
  if (activity.kind === "imported") lines.push("Imported from a spreadsheet");
  if (activity.kind === "quote_linked") lines.push("Website request linked");
  if (activity.kind === "reopened") lines.push("Reopened");
  if (detail.completed_task) lines.push(`Completed: ${detail.completed_task.title}`);
  if (detail.stage) {
    if (detail.stage.to === "won" || detail.stage.to === "lost") lines.push(`Closed as ${stageLabel(detail.stage.to).toLowerCase()}`);
    else lines.push(detail.stage.from ? `Stage: ${stageLabel(detail.stage.from)} → ${stageLabel(detail.stage.to)}` : `Stage: ${stageLabel(detail.stage.to)}`);
  }
  if (detail.funding && (detail.funding.from || detail.funding.to !== "unknown"))
    lines.push(detail.funding.from ? `Funding: ${fundingLabel(detail.funding.from)} → ${fundingLabel(detail.funding.to)}` : `Funding: ${fundingLabel(detail.funding.to)}`);
  if (detail.owner) {
    const to = detail.owner.to_name ?? "Unassigned";
    lines.push(detail.owner.from_name ? `Owner: ${detail.owner.from_name} → ${to}` : `Owner: ${to}`);
  }
  if (detail.cancelled_task) lines.push(`No longer needed: ${detail.cancelled_task.title}`);
  if (detail.task_change) lines.push(`Next step changed: ${taskLine(detail.task_change.from)} → ${taskLine(detail.task_change.to)}`);
  if (detail.next_task) lines.push(`Next: ${taskLine(detail.next_task)}`);
  if (detail.fields?.length) lines.push(`Updated ${detail.fields.join(", ")}`);
  return lines;
}

export const activityTitle = (kind: ActivityKind) => ({
  created: "Created", imported: "Imported", note: "Note", follow_up: "Follow-up", updated: "Updated",
  closed: "Closed", reopened: "Reopened", quote_linked: "Website request", quote_unlinked: "Website request",
} as const)[kind];
