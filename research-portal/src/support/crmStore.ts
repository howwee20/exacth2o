import { supabaseQueryTimeoutMs } from "../portalConstants";
import { supabase } from "../supabase";
import { withSupabaseTimeout } from "../supabaseTimeout";
import { readWindow } from "./crmPaging";
import {
  CrmError, staleMessage,
  type Activity, type FundingId, type Lead, type LeadAction, type LeadFilters, type LeadPayload,
  type PipelineSummary, type PriorityId, type SourceId, type StaffMember, type StageId,
} from "./pipeline";

/** A website quote request waiting for an owner, or linked to a lead. */
export type IntakeItem = {
  quoteRequestId: string;
  receivedAt: string;
  status: "unassigned" | "assigned" | "dismissed";
  organization: string | null;
  contactName: string;
  contactEmail: string;
  contactPhone: string | null;
  application: string;
  timeline: string | null;
  message: string;
};

export type DirectoryOrganization = {
  id: string;
  name: string;
  labs: { id: string; name: string }[];
  contacts: { id: string; name: string; email: string | null; phone: string | null; title: string | null; labId: string | null }[];
  opportunities: { id: string; title: string; stage: StageId; labId: string | null; contactId: string | null }[];
};

export type LeadWrite = {
  /** Made once per draft and sent again on a retry, so a repeated save writes nothing twice. */
  requestId: string;
  action: LeadAction;
  leadId?: string;
  expectedVersion?: number;
  lead: LeadPayload;
};

export type Page = { offset: number; limit: number };
export type LeadPage = { leads: Lead[]; total: number | null };

/** Everything the pipeline screen asks of its data. One implementation reads Supabase; a second holds local fixtures. */
export type CrmStore = {
  /** True only for the local fixture store. The screen then shows the demo label and Reset. */
  readonly fixtures: boolean;
  staff(): Promise<StaffMember[]>;
  summary(asOf?: string | null): Promise<PipelineSummary>;
  leads(filters: LeadFilters, today: string, page: Page): Promise<LeadPage>;
  lead(id: string): Promise<Lead | null>;
  activities(leadId: string): Promise<Activity[]>;
  relatedQuotes(leadId: string): Promise<IntakeItem[]>;
  write(request: LeadWrite): Promise<{ leadId: string; version: number }>;
  /** The newest `limit` website requests still waiting, and how many wait in all. */
  intake(limit: number): Promise<{ items: IntakeItem[]; total: number | null }>;
  resolveIntake(requestId: string, quoteRequestId: string, action: "link" | "dismiss", leadId?: string): Promise<void>;
  directory(query: string, page: Page): Promise<{ organizations: DirectoryOrganization[]; total: number | null }>;
  importLeads(requestId: string, rows: LeadPayload[]): Promise<{ created: number }>;
  /** Calls back when a teammate's change may be visible. Returns the unsubscribe. */
  subscribe(onChange: () => void): () => void;
  /** Fixture store only: put the sample leads back. */
  reset?(): void;
};

type LeadRow = {
  id: string; version: number; title: string; stage: StageId; funding_status: FundingId; funding_note: string | null;
  source: SourceId; product_interest: string | null; priority: PriorityId; owner_id: string | null;
  expected_purchase_on: string | null; hardware_estimate: number | string | null; software_annual_estimate: number | string | null;
  closed_at: string | null; close_reason: string | null; created_at: string; updated_at: string;
  organization_id: string; organization_name: string; lab_id: string | null; lab_name: string | null;
  contact_id: string | null; contact_name: string | null; contact_email: string | null; contact_phone: string | null; contact_title: string | null;
  next_action: string | null; due_on: string | null;
};

const leadColumns = "id, version, title, stage, funding_status, funding_note, source, product_interest, priority, owner_id, expected_purchase_on, hardware_estimate, software_annual_estimate, closed_at, close_reason, created_at, updated_at, organization_id, organization_name, lab_id, lab_name, contact_id, contact_name, contact_email, contact_phone, contact_title, next_action, due_on";

const amount = (value: number | string | null) => value == null || value === "" ? null : Number(value);

function toLead(row: LeadRow): Lead {
  return {
    id: row.id, version: row.version, title: row.title,
    organizationId: row.organization_id, organization: row.organization_name,
    labId: row.lab_id, lab: row.lab_name,
    contactId: row.contact_id,
    contact: row.contact_id && row.contact_name ? { name: row.contact_name, email: row.contact_email, phone: row.contact_phone, title: row.contact_title } : null,
    source: row.source, productInterest: row.product_interest, priority: row.priority, ownerId: row.owner_id,
    stage: row.stage, funding: row.funding_status, fundingNote: row.funding_note, expectedPurchaseOn: row.expected_purchase_on,
    hardwareEstimate: amount(row.hardware_estimate), softwareAnnualEstimate: amount(row.software_annual_estimate),
    nextAction: row.next_action, dueOn: row.due_on, closedAt: row.closed_at, closeReason: row.close_reason,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

type ApiError = { code?: string; message?: string; status?: number } | null;

/** Words the screen can show. The draft stays on screen for every one of these. */
export function crmFailure(error: unknown, doing: string): CrmError {
  if (error instanceof CrmError) return error;
  const api = (error && typeof error === "object" ? error : null) as ApiError;
  const message = api?.message ?? "";
  // The database answers 409 (PT409) when the lead changed after this copy was read.
  if (api?.code === "PT409") return new CrmError("stale", staleMessage);
  if (api?.code === "42501" || api?.code === "PGRST301" || /JWT|permission denied/i.test(message))
    return new CrmError("forbidden", "Sales & Support access is required. Sign in again with an approved account.");
  if (api?.code === "P0002") return new CrmError("missing", message || "This lead no longer exists.");
  if (api?.code === "22023" || api?.code === "23505" || api?.code === "23514" || api?.code === "22007" || api?.code === "22P02")
    return new CrmError("validation", message || "Check the highlighted details and save again.");
  return new CrmError("unavailable", `${doing} did not reach the server. Nothing was saved. Check the connection, then retry.`);
}

type QuoteEmbed = { name: string; email: string; phone: string | null; organization: string | null; application: string; timeline: string | null; message: string } | null;
type IntakeRow = { quote_request_id: string; received_at: string; status: IntakeItem["status"]; quote_requests: QuoteEmbed | QuoteEmbed[] };

function toIntake(row: IntakeRow): IntakeItem | null {
  const quote = Array.isArray(row.quote_requests) ? row.quote_requests[0] : row.quote_requests;
  if (!quote) return null;
  return {
    quoteRequestId: row.quote_request_id, receivedAt: row.received_at, status: row.status,
    organization: quote.organization?.trim() || null, contactName: quote.name, contactEmail: quote.email, contactPhone: quote.phone,
    application: quote.application, timeline: quote.timeline, message: quote.message,
  };
}
/** A list that shrank between two reads: the next position is past its end. That is the end, not a failure. */
const pastTheEnd = (error: { code?: string } | null | undefined) => error?.code === "PGRST103";
const intakeColumns = "quote_request_id, received_at, status, quote_requests(name, email, phone, organization, application, timeline, message)";

/** `%` and `_` are wildcards to ILIKE; `,()` would end the filter. Search for the words themselves. */
const likeTerm = (query: string) => `%${query.trim().toLowerCase().replace(/[%_\\]/g, "\\$&").replace(/[,()]/g, " ")}%`;

/**
 * The live store. Every query names the project; row level security decides who may read, and
 * every save is one database function call, so a save and its history line land together.
 */
export function supabaseCrmStore(projectId: string): CrmStore {
  const call = async <T>(label: string, run: () => PromiseLike<{ data: T; error: ApiError }>): Promise<T> => {
    let response: { data: T; error: ApiError };
    try {
      response = await withSupabaseTimeout(run(), supabaseQueryTimeoutMs, label);
    } catch (error) {
      throw crmFailure(error, label);
    }
    if (response.error) throw crmFailure(response.error, label);
    return response.data;
  };

  return {
    fixtures: false,

    async staff() {
      const rows = await call("The staff list", () => supabase.rpc("crm_staff", { p_project_id: projectId }));
      return ((rows ?? []) as { user_id: string; display_name: string }[]).map(row => ({ id: row.user_id, name: row.display_name }));
    },

    async summary(asOf) {
      const row = await call("The pipeline summary", () => supabase.rpc("crm_pipeline_summary", { p_project_id: projectId, p_as_of: asOf ?? null })) as Record<string, number | string | null>;
      const count = (key: string) => Number(row[key] ?? 0);
      return {
        today: String(row.today), timezone: String(row.timezone),
        openLeads: count("open_leads"), dueNow: count("due_now"), overdue: count("overdue"), dueToday: count("due_today"), upcoming: count("upcoming"),
        quotesSent: count("quotes_sent"), grantPending: count("grant_pending"), closed: count("closed"), won: count("won"), lost: count("lost"),
        wonCustomers: count("won_customers"),
        openHardwareTotal: amount(row.open_hardware_total), openHardwareKnown: count("open_hardware_known"),
        openSoftwareAnnualTotal: amount(row.open_software_annual_total), openSoftwareKnown: count("open_software_known"),
        intakeUnassigned: count("intake_unassigned"),
      };
    },

    async leads(filters, today, page) {
      // A fresh query for each bounded request; the order is total (the id breaks ties).
      const ordered = () => {
        let query = supabase.from("crm_leads").select(leadColumns, { count: "exact" }).eq("project_id", projectId);
        query = query.eq("is_closed", filters.show === "closed");
        if (filters.show === "due_now") query = query.lte("due_on", today);
        if (filters.show === "overdue") query = query.lt("due_on", today);
        if (filters.show === "today") query = query.eq("due_on", today);
        if (filters.show === "upcoming") query = query.gt("due_on", today);
        if (filters.ownerId) query = query.eq("owner_id", filters.ownerId);
        if (filters.stage) query = query.eq("stage", filters.stage);
        if (filters.funding) query = query.eq("funding_status", filters.funding);
        if (filters.source) query = query.eq("source", filters.source);
        if (filters.query.trim()) query = query.ilike("search_text", likeTerm(filters.query));
        return filters.show === "closed"
          ? query.order("closed_at", { ascending: false }).order("organization_name").order("id")
          : query.order("due_on", { ascending: true, nullsFirst: false }).order("organization_name").order("id");
      };
      const { rows, total } = await readWindow<LeadRow>(page, row => row.id, async request => {
        const response = await withSupabaseTimeout(ordered().range(request.offset, request.offset + request.limit - 1), supabaseQueryTimeoutMs, "Leads")
          .catch(error => { throw crmFailure(error, "The lead list"); });
        if (pastTheEnd(response.error)) return { rows: [], total: null };
        if (response.error) throw crmFailure(response.error, "The lead list");
        return { rows: (response.data ?? []) as unknown as LeadRow[], total: response.count ?? null };
      });
      return { leads: rows.map(toLead), total };
    },

    async lead(id) {
      const row = await call("The lead", () => supabase.from("crm_leads").select(leadColumns).eq("project_id", projectId).eq("id", id).maybeSingle());
      return row ? toLead(row as unknown as LeadRow) : null;
    },

    async activities(leadId) {
      const rows = await call("The activity history", () => supabase.from("crm_activities")
        .select("id, kind, body, detail, actor_id, occurred_at").eq("project_id", projectId).eq("opportunity_id", leadId)
        .order("occurred_at", { ascending: false }).order("id").limit(200));
      return ((rows ?? []) as { id: string; kind: Activity["kind"]; body: string | null; detail: Activity["detail"]; actor_id: string | null; occurred_at: string }[])
        .map(row => ({ id: row.id, kind: row.kind, body: row.body, detail: row.detail ?? {}, actorId: row.actor_id, occurredAt: row.occurred_at }));
    },

    async relatedQuotes(leadId) {
      const rows = await call("Related quote requests", () => supabase.from("crm_quote_intake").select(intakeColumns)
        .eq("project_id", projectId).eq("opportunity_id", leadId).order("received_at", { ascending: false }));
      return ((rows ?? []) as unknown as IntakeRow[]).map(toIntake).filter((item): item is IntakeItem => item !== null);
    },

    async write(request) {
      const result = await call("That save", () => supabase.rpc("crm_write_lead", {
        p_project_id: projectId, p_request_id: request.requestId, p_action: request.action,
        p_opportunity_id: request.leadId ?? null, p_expected_version: request.expectedVersion ?? null, p_lead: request.lead,
      })) as { opportunity_id?: string; version?: number } | null;
      if (!result?.opportunity_id) throw new CrmError("unavailable", "That save was not confirmed. Nothing was duplicated: retry to finish it.");
      return { leadId: result.opportunity_id, version: Number(result.version ?? 1) };
    },

    async intake(limit) {
      // Newest first; two requests can arrive in the same instant, so the id settles their order.
      // Each further request continues after the last row held, not from a position, so a request
      // a teammate handles meanwhile cannot push another one past the reader.
      const { rows, total } = await readWindow<IntakeRow>({ offset: 0, limit }, row => row.quote_request_id, async request => {
        let query = supabase.from("crm_quote_intake").select(intakeColumns, request.after ? undefined : { count: "exact" })
          .eq("project_id", projectId).eq("status", "unassigned");
        if (request.after) query = query.or(
          `received_at.lt."${request.after.received_at}",and(received_at.eq."${request.after.received_at}",quote_request_id.gt.${request.after.quote_request_id})`);
        const response = await withSupabaseTimeout(
          query.order("received_at", { ascending: false }).order("quote_request_id", { ascending: true }).limit(request.limit),
          supabaseQueryTimeoutMs, "Website requests").catch(error => { throw crmFailure(error, "The website request queue"); });
        if (response.error) throw crmFailure(response.error, "The website request queue");
        return { rows: (response.data ?? []) as unknown as IntakeRow[], total: response.count ?? null };
      });
      return { items: rows.map(toIntake).filter((item): item is IntakeItem => item !== null), total };
    },

    async resolveIntake(requestId, quoteRequestId, action, leadId) {
      await call("That change", () => supabase.rpc("crm_resolve_intake", {
        p_project_id: projectId, p_request_id: requestId, p_quote_request_id: quoteRequestId, p_action: action, p_opportunity_id: leadId ?? null,
      }));
    },

    async directory(query, page) {
      const ordered = () => {
        const request = supabase.from("crm_organizations")
          .select("id, name, crm_labs(id, name), crm_contacts(id, name, email, phone, title, lab_id), crm_opportunities(id, title, stage, lab_id, contact_id)", { count: "exact" })
          .eq("project_id", projectId);
        return (query.trim() ? request.ilike("name", likeTerm(query)) : request).order("name").order("id");
      };
      type Row = { id: string; name: string; crm_labs: { id: string; name: string }[] | null;
        crm_contacts: { id: string; name: string; email: string | null; phone: string | null; title: string | null; lab_id: string | null }[] | null;
        crm_opportunities: { id: string; title: string; stage: StageId; lab_id: string | null; contact_id: string | null }[] | null };
      const { rows, total } = await readWindow<Row>(page, row => row.id, async part => {
        const response = await withSupabaseTimeout(ordered().range(part.offset, part.offset + part.limit - 1), supabaseQueryTimeoutMs, "Directory")
          .catch(error => { throw crmFailure(error, "The directory"); });
        if (pastTheEnd(response.error)) return { rows: [], total: null };
        if (response.error) throw crmFailure(response.error, "The directory");
        return { rows: (response.data ?? []) as unknown as Row[], total: response.count ?? null };
      });
      return {
        total,
        organizations: rows.map(row => ({
          id: row.id, name: row.name,
          labs: (row.crm_labs ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)),
          contacts: (row.crm_contacts ?? []).map(contact => ({ id: contact.id, name: contact.name, email: contact.email, phone: contact.phone, title: contact.title, labId: contact.lab_id }))
            .sort((a, b) => a.name.localeCompare(b.name)),
          opportunities: (row.crm_opportunities ?? []).map(item => ({ id: item.id, title: item.title, stage: item.stage, labId: item.lab_id, contactId: item.contact_id })),
        })),
      };
    },

    async importLeads(requestId, rows) {
      const result = await call("The import", () => supabase.rpc("crm_import_leads", { p_project_id: projectId, p_request_id: requestId, p_rows: rows })) as { created?: number } | null;
      return { created: Number(result?.created ?? 0) };
    },

    subscribe(onChange) {
      const channel = supabase.channel(`exacth2o-crm-live-${projectId}`);
      for (const table of ["crm_opportunities", "crm_tasks", "crm_quote_intake"]) {
        channel.on("postgres_changes", { event: "*", schema: "public", table, filter: `project_id=eq.${projectId}` }, onChange);
      }
      channel.subscribe();
      return () => { void supabase.removeChannel(channel); };
    },
  };
}
