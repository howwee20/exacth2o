import { supabase } from "../supabase";
import { withSupabaseTimeout } from "../supabaseTimeout";
import { supabaseQueryTimeoutMs } from "../portalConstants";
import { crmFailure, type CrmStore } from "./crmStore";
import { CrmError } from "./pipeline";

export const sources = {
  contacts: "All Contacts", awards: "Active Grants", faculty: "New Asst Profs", moves: "Recently Moved",
  platform: "Plant-Ditech Users", papers: "Publication Interest", hiring: "Departments Hiring",
};
export const reviews = { new: "New", verify: "Verify", shortlist: "Shortlist", hold: "On hold", exclude: "Excluded" };
export const statuses = { draft: "Draft", submitted: "Submitted", awarded: "Awarded", declined: "Declined", withdrawn: "Withdrawn" };
export const matchLabels = { name: "Name only", email: "Email only", exact: "Name and email", ambiguous: "Ambiguous name" };
export type Prospect = {
  id: string; name: string; source: keyof typeof sources; score: number | null; institution: string;
  email: string | null; row_num: number; flag: string; review: keyof typeof reviews; headline: string;
  match_kind: keyof typeof matchLabels | null; opportunity_id: string | null;
};
export type ProspectDetail = Prospect & {
  source_url: string; fields: Record<string, string | number>; version: number; notes: string;
  related: Pick<Prospect, "id" | "name" | "source" | "row_num" | "headline" | "match_kind">[];
  proposals: string[];
};
export type Link = { kind: "lead" | "prospect"; id: string; label: string };
export type Proposal = {
  id: string; version: number; reference: string; title: string; institution: string; owner_id: string | null;
  sponsor: string; cycle: string; status: keyof typeof statuses; confirmed_on: string | null; evidence: string | null;
  submitted_on: string | null; decision_on: string | null; next_action: string | null; due_on: string | null;
  notes: string; links: Link[];
};
export type Prospects = { total: number; counts: Record<string, number> | null; rows: Prospect[] };
export type Grants = { all: number; confirmed: number; submitted: number; awarded: number; total: number; rows: Proposal[] };
export const pageSize = 40;
export const formatCount = (value: number) => value.toLocaleString("en-US");
export function newProposal(userId: string, detail?: ProspectDetail): Proposal {
  return {
    id: crypto.randomUUID(), version: 0, reference: "", title: "", institution: detail?.institution ?? "",
    sponsor: "", cycle: "", owner_id: userId, status: "draft", confirmed_on: null, evidence: null,
    submitted_on: null, decision_on: null, next_action: null, due_on: null, notes: "",
    links: detail ? [{ kind: "prospect", id: detail.id, label: [detail.name, detail.institution].join(" · ") }] : [],
  };
}
export function proposalProblem(draft: Proposal) {
  if ([draft.title, draft.sponsor, draft.reference, draft.cycle, draft.institution].some(s => !s.trim())) return "Complete the proposal details.";
  if (Boolean(draft.confirmed_on) !== Boolean(draft.evidence?.trim())) return "Enter both the confirmation date and evidence.";
  if (Boolean(draft.next_action?.trim()) !== Boolean(draft.due_on)) return "Enter both the next action and due date.";
  if (draft.submitted_on && draft.decision_on && draft.decision_on < draft.submitted_on) return "Decision precedes submission.";
  return "";
}

export function researchStore(projectId: string) {
  async function rpc<T>(name: string, params: Record<string, unknown>): Promise<T> {
    const { data, error } = await withSupabaseTimeout(supabase.rpc(name, { p_project_id: projectId, ...params }), supabaseQueryTimeoutMs, "Sales & support");
    if (error?.code === "40001") throw new CrmError("validation", error.message);
    if (error) throw crmFailure(error, "This request");
    if (data == null) throw new CrmError("missing", "Record unavailable.");
    return data as T;
  }
  return {
    prospects: (search: string, source: string, filter: string, offset: number) =>
      rpc<Prospects>("crm_prospect_page", { p_search: search, p_source: source, p_filter: filter, p_offset: offset }),
    detail: (id: string) => rpc<ProspectDetail>("crm_prospect_detail", { p_id: id }),
    review: (item: ProspectDetail) => rpc<number>("crm_review_prospect", {
      p_id: item.id, p_version: item.version, p_review: item.review, p_notes: item.notes,
    }),
    forContact: (store: CrmStore, item: ProspectDetail): CrmStore => ({
      ...store,
      async write(request) {
        const result = await rpc<{ opportunity_id: string; version: number }>("crm_prospect_lead", {
          p_id: item.id, p_version: item.version, p_request_id: request.requestId, p_lead: request.lead,
        });
        return { leadId: result.opportunity_id, version: result.version };
      },
    }),
    grants: (search: string, status: string, included: boolean, offset: number) =>
      rpc<Grants>("crm_grant_page", { p_search: search, p_status: status, p_included: included, p_offset: offset }),
    options: (search: string) => rpc<Link[]>("crm_grant_options", { p_search: search }),
    save: (item: Proposal) => rpc<string>("crm_save_proposal", { p_id: item.id, p_version: item.version, p_data: item }),
  };
}
export type ResearchStore = ReturnType<typeof researchStore>;
export const issue = (error: unknown) => error instanceof CrmError ? error.message : "Request failed. Check your connection and retry.";
