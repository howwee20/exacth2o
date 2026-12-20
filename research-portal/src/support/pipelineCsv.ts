import { csvEscape } from "../readingsExport";
import {
  dayLabel, fundingLabel, fundingOptions, isCalendarDay, priorities, priorityLabel, sourceLabel, sources, stageLabel, stages, writeProblem,
  type Lead, type LeadPayload, type StaffMember,
} from "./pipeline";

/** RFC 4180: quoted fields, doubled quotes, commas and line breaks inside quotes, CRLF or LF, an optional BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += char;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter(cells => cells.some(cell => cell.trim() !== ""));
}

/**
 * A cell a spreadsheet would run as a formula is stored as text instead.
 * Customer-entered text reaches these files, so every exported value goes through here.
 */
export function spreadsheetSafe(value: unknown) {
  const text = value == null ? "" : String(value);
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

export const exportColumns = ["Organization", "Lab", "Contact", "Email", "Phone", "Opportunity", "Stage", "Funding", "Source", "Owner",
  "Next action", "Due", "Expected purchase", "Hardware estimate (USD)", "Annual software estimate (USD)", "Priority", "Closed", "Last updated"] as const;

/** The leads the reader is allowed to see and has filtered to, as a spreadsheet. Blank means not recorded. */
export function leadsToCsv(leads: Lead[], staff: readonly StaffMember[]) {
  const owner = (id: string | null) => id ? staff.find(member => member.id === id)?.name ?? "Former staff" : "";
  const lines = leads.map(lead => [
    lead.organization, lead.lab, lead.contact?.name, lead.contact?.email, lead.contact?.phone, lead.title,
    stageLabel(lead.stage), fundingLabel(lead.funding), sourceLabel(lead.source), owner(lead.ownerId),
    lead.nextAction, lead.dueOn, lead.expectedPurchaseOn, lead.hardwareEstimate, lead.softwareAnnualEstimate,
    priorityLabel(lead.priority), lead.closedAt?.slice(0, 10), lead.updatedAt.slice(0, 10),
  ].map(value => csvEscape(spreadsheetSafe(value))).join(","));
  return [exportColumns.join(","), ...lines].join("\r\n");
}

export const importFields = [
  { id: "organization", label: "Organization", required: true, match: /^(organi[sz]ation|institution|university|company|account)$/ },
  { id: "lab", label: "Lab", match: /^(lab|laboratory|department|group)( name)?$/ },
  { id: "contact_name", label: "Contact name", match: /^(contact|contact name|name|pi|researcher|person)$/ },
  { id: "contact_email", label: "Contact email", match: /^(e-?mail|contact e-?mail|email address)$/ },
  { id: "contact_phone", label: "Contact phone", match: /^(phone|telephone|contact phone)( number)?$/ },
  { id: "contact_title", label: "Contact title", match: /^(title|role|position|contact title)$/ },
  { id: "title", label: "Opportunity", match: /^(opportunity|deal|project|opportunity name|lead)$/ },
  { id: "source", label: "Lead source", match: /^(source|lead source)$/ },
  { id: "product_interest", label: "Product interest", match: /^(product|product interest|interest|application)$/ },
  { id: "stage", label: "Stage", match: /^(stage|status)$/ },
  { id: "funding_status", label: "Funding", match: /^(funding|funding status|grant status)$/ },
  { id: "owner", label: "Owner", match: /^(owner|assigned to|assignee|rep)$/ },
  { id: "next_action", label: "Next action", match: /^(next action|next step|follow[- ]?up|task)$/ },
  { id: "due_on", label: "Due date", match: /^(due|due date|follow[- ]?up date|next date)$/ },
  { id: "expected_purchase_on", label: "Expected purchase date", match: /^(expected purchase|expected purchase date|purchase date|close date)$/ },
  { id: "hardware_estimate", label: "Hardware estimate", match: /^(hardware|hardware estimate|hardware value|one[- ]time)( \(usd\))?$/ },
  { id: "software_annual_estimate", label: "Annual software estimate", match: /^(software|annual software|annual software estimate|software estimate|subscription)( \(usd\))?$/ },
  { id: "priority", label: "Priority", match: /^priority$/ },
  { id: "note", label: "Note", match: /^(note|notes|comment|comments)$/ },
] as const;
export type ImportFieldId = typeof importFields[number]["id"];
/** Which column of the file feeds each field; null leaves the field empty. */
export type ImportMapping = Record<ImportFieldId, number | null>;

export function guessMapping(header: string[]): ImportMapping {
  const used = new Set<number>();
  const mapping = {} as ImportMapping;
  for (const field of importFields) {
    const column = header.findIndex((cell, index) => !used.has(index) && field.match.test(cell.trim().toLowerCase()));
    mapping[field.id] = column >= 0 ? column : null;
    if (column >= 0) used.add(column);
  }
  return mapping;
}

export type ImportDefaults = { ownerId: string | null; nextAction: string; dueOn: string };
export type ImportRow = {
  /** 1-based row of the file, counting the header. */
  line: number;
  payload: LeadPayload;
  problems: string[];
  /** Why this row looks like a lead that already exists, or repeats an earlier row. */
  duplicate: string | null;
};

const pick = <T extends { id: string; label: string }>(options: readonly T[], value: string) => {
  const wanted = value.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  return options.find(option => option.id.replace(/_/g, " ") === wanted || option.label.toLowerCase() === wanted)?.id as T["id"] | undefined;
};

/** 2027-01-06, 1/6/2027 or 01/06/27. Anything else is a problem to fix in the file. */
export function parseDay(value: string): string | null {
  const text = value.trim();
  if (isCalendarDay(text)) return text;
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
  if (!match) return null;
  const year = match[3].length === 2 ? `20${match[3]}` : match[3];
  const day = `${year}-${match[1].padStart(2, "0")}-${match[2].padStart(2, "0")}`;
  return isCalendarDay(day) ? day : null;
}

export function parseAmount(value: string): number | null | undefined {
  const text = value.trim().replace(/[$,\s]/g, "");
  if (!text) return null;
  return /^\d+(\.\d{1,2})?$/.test(text) ? Number(text) : undefined;
}

export const duplicateKey = (organization: string, contact: string | null | undefined, title: string | null | undefined) =>
  [organization, contact ?? "", title ?? ""].map(part => part.trim().toLowerCase()).join("|");

/** Turn mapped spreadsheet rows into saves, with every problem and likely duplicate named per row. */
export function buildImportRows(rows: string[][], mapping: ImportMapping, defaults: ImportDefaults, staff: readonly StaffMember[], existing: Lead[]): ImportRow[] {
  const known = new Map<string, string>();
  for (const lead of existing) {
    known.set(duplicateKey(lead.organization, lead.contact?.email ?? lead.contact?.name, lead.title), "Matches an existing lead");
    known.set(duplicateKey(lead.organization, lead.contact?.email ?? lead.contact?.name, ""), "Matches an existing lead for this contact");
  }
  return rows.map((cells, index) => {
    const cell = (field: ImportFieldId) => {
      const column = mapping[field];
      return column == null ? "" : (cells[column] ?? "").trim();
    };
    const problems: string[] = [];
    const payload: LeadPayload = { organization: cell("organization"), source: "import" };
    if (cell("lab")) payload.lab = cell("lab");
    if (cell("contact_name") || cell("contact_email"))
      payload.contact = { name: cell("contact_name") || null, email: cell("contact_email") || null, phone: cell("contact_phone") || null, title: cell("contact_title") || null };
    if (payload.contact?.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.contact.email)) problems.push("The email address is not valid");
    if (cell("title")) payload.title = cell("title");
    if (cell("product_interest")) payload.product_interest = cell("product_interest");
    if (cell("note")) payload.note = cell("note");
    const choose = <T extends { id: string; label: string }>(field: ImportFieldId, options: readonly T[], label: string) => {
      if (!cell(field)) return undefined;
      const found = pick(options, cell(field));
      if (!found) problems.push(`${label} “${cell(field)}” is not one of: ${options.map(option => option.label).join(", ")}`);
      return found;
    };
    const stage = choose("stage", stages, "Stage");
    if (stage) payload.stage = stage;
    const funding = choose("funding_status", fundingOptions, "Funding");
    if (funding) payload.funding_status = funding;
    const source = choose("source", sources, "Lead source");
    if (source) payload.source = source;
    const priority = choose("priority", priorities, "Priority");
    if (priority) payload.priority = priority;
    if (cell("owner")) {
      const owner = staff.find(member => member.name.toLowerCase() === cell("owner").toLowerCase());
      if (owner) payload.owner_id = owner.id;
      else problems.push(`Owner “${cell("owner")}” is not on the sales team`);
    } else payload.owner_id = defaults.ownerId;
    payload.next_action = cell("next_action") || defaults.nextAction;
    for (const field of ["due_on", "expected_purchase_on"] as const) {
      if (!cell(field)) continue;
      const day = parseDay(cell(field));
      if (day) payload[field] = day;
      else problems.push(`${field === "due_on" ? "Due date" : "Expected purchase date"} “${cell(field)}” is not a date`);
    }
    if (!payload.due_on && !cell("due_on")) payload.due_on = defaults.dueOn || null;
    for (const field of ["hardware_estimate", "software_annual_estimate"] as const) {
      const amount = parseAmount(cell(field));
      if (amount === undefined) problems.push(`${field === "hardware_estimate" ? "Hardware estimate" : "Annual software estimate"} “${cell(field)}” is not an amount`);
      else if (amount !== null) payload[field] = amount;
    }
    if (!problems.length) {
      const problem = writeProblem("create", payload, null, staff);
      if (problem) problems.push(problem);
    }
    const contactKey = payload.contact?.email ?? payload.contact?.name;
    const key = duplicateKey(payload.organization ?? "", contactKey, payload.title);
    const duplicate = known.get(key) ?? (contactKey ? known.get(duplicateKey(payload.organization ?? "", contactKey, "")) : undefined) ?? null;
    if (payload.organization) known.set(key, `Repeats row ${index + 2} of this file`);
    return { line: index + 2, payload, problems, duplicate };
  });
}

export const importTemplateCsv = [
  ["Organization", "Lab", "Contact name", "Contact email", "Opportunity", "Stage", "Funding", "Owner", "Next action", "Due date", "Hardware estimate", "Annual software estimate", "Notes"].join(","),
].join("\r\n");

/** Words for one day in a file name: the business day the export was taken. */
export const exportFileName = (today: string) => `exacth2o-sales-pipeline-${today}.csv`;
export const dueText = (day: string | null) => day ? dayLabel(day) : "";
