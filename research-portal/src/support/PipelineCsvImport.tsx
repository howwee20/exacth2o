import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { PipelineDialog } from "./PipelineLeadPanel";
import { buildImportRows, guessMapping, importFields, importTemplateCsv, parseCsv, type ImportFieldId, type ImportMapping } from "./pipelineCsv";
import { CrmError, defaultFilters, type Lead, type StaffMember } from "./pipeline";
import type { CrmStore } from "./crmStore";

const maxRows = 500;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Bring a spreadsheet of leads in: choose the file, match its columns, read every problem and
 * likely duplicate row by row, then import. The file is read in the browser; only the rows the
 * reader approves are sent, and they are saved together or not at all.
 */
export function PipelineCsvImport({ store, staff, today, userId, onClose, onImported }: {
  store: CrmStore; staff: readonly StaffMember[]; today: string; userId: string;
  onClose: () => void; onImported: (summary: string) => void;
}) {
  const [file, setFile] = useState<{ name: string; header: string[]; rows: string[][] } | null>(null);
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [existing, setExisting] = useState<Lead[]>([]);
  const [ownerId, setOwnerId] = useState(staff.some(member => member.id === userId) ? userId : "");
  const [nextAction, setNextAction] = useState("Review this imported lead");
  const [dueOn, setDueOn] = useState(today);
  const [include, setInclude] = useState<Record<number, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef(crypto.randomUUID());

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    if (!chosen) return;
    setError(null);
    try {
      const table = parseCsv(await chosen.text());
      if (table.length < 2) throw new Error("That file has no rows under its header.");
      if (table.length - 1 > maxRows) throw new Error(`Import up to ${maxRows} rows at a time. This file has ${table.length - 1}.`);
      // Every lead of the project, open and closed, to compare against.
      const known: Lead[] = [];
      for (const show of ["open", "closed"] as const) {
        for (let offset = 0; offset < 5000; offset += 200) {
          const page = await store.leads({ ...defaultFilters, show }, today, { offset, limit: 200 });
          known.push(...page.leads);
          if (page.leads.length < 200) break;
        }
      }
      setExisting(known);
      setFile({ name: chosen.name, header: table[0], rows: table.slice(1) });
      setMapping(guessMapping(table[0]));
      setInclude({});
      requestId.current = crypto.randomUUID();
    } catch (failure) {
      setFile(null);
      setError(failure instanceof Error ? failure.message : "That file could not be read as CSV.");
    }
  }

  const rows = useMemo(() => file && mapping ? buildImportRows(file.rows, mapping, { ownerId: ownerId || null, nextAction, dueOn }, staff, existing) : [],
    [file, mapping, ownerId, nextAction, dueOn, staff, existing]);
  // A clean row is imported unless unticked; a likely duplicate only when ticked.
  const chosen = rows.filter(row => !row.problems.length && (include[row.line] ?? !row.duplicate));
  const invalid = rows.filter(row => row.problems.length).length;
  const duplicates = rows.filter(row => !row.problems.length && row.duplicate).length;
  const newOrganizations = new Set(chosen.map(row => row.payload.organization!.trim().toLowerCase())
    .filter(name => !existing.some(lead => lead.organization.toLowerCase() === name))).size;

  async function run() {
    if (saving || !chosen.length) return;
    setSaving(true);
    setError(null);
    try {
      const result = await store.importLeads(requestId.current, chosen.map(row => row.payload));
      const skipped = rows.length - chosen.length;
      onImported(`Imported ${plural(result.created, "lead", "leads")}${newOrganizations ? `, adding ${plural(newOrganizations, "organization", "organizations")}` : ""}.${skipped ? ` ${plural(skipped, "row was", "rows were")} left out.` : ""}`);
    } catch (failure) {
      setError(failure instanceof CrmError ? failure.message : "The import did not finish. Nothing was added: retry to finish it.");
      setSaving(false);
    }
  }

  return <PipelineDialog className="crm-editor crm-import" labelledBy="crm-import-title" onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); void run(); }}>
      <header><h2 id="crm-import-title">Import leads from CSV</h2><button type="button" className="crm-quiet" onClick={onClose}>Cancel</button></header>
      <label>CSV file<input type="file" accept=".csv,text/csv" onChange={event => void choose(event)} /></label>
      {!file ? <p className="crm-editor-context">One lead per row, with a header row. Organization is required.{" "}
        <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(importTemplateCsv)}`} download="exacth2o-leads-template.csv">Download a blank template</a></p> : null}

      {file && mapping ? <>
        <fieldset><legend>Match the columns of {file.name}</legend>
          <div className="crm-mapping">{importFields.map(field => <label key={field.id}>{field.label}{"required" in field ? " (required)" : ""}
            <select value={mapping[field.id] ?? ""} onChange={event => setMapping({ ...mapping, [field.id as ImportFieldId]: event.target.value === "" ? null : Number(event.target.value) })}>
              <option value="">Not in this file</option>
              {file.header.map((cell, index) => <option key={index} value={index}>{cell || `Column ${index + 1}`}</option>)}
            </select></label>)}</div>
        </fieldset>
        <fieldset><legend>For rows without their own</legend>
          <div className="crm-pair">
            <label>Owner<select value={ownerId} onChange={event => setOwnerId(event.target.value)}>
              <option value="">Choose…</option>{staff.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
            <label>Due date<input type="date" value={dueOn} onChange={event => setDueOn(event.target.value)} /></label>
          </div>
          <label>Next action<input value={nextAction} onChange={event => setNextAction(event.target.value)} /></label>
        </fieldset>

        <p className="crm-editor-context" role="status">{plural(chosen.length, "lead", "leads")} will be added
          {newOrganizations ? `, with ${plural(newOrganizations, "new organization", "new organizations")}` : ""}.
          {invalid ? ` ${plural(invalid, "row needs", "rows need")} a fix and will be left out.` : ""}
          {duplicates ? ` ${plural(duplicates, "row looks", "rows look")} like a duplicate: tick it to import anyway.` : ""}</p>
        <div className="px-table-wrap px-quiet-table crm-preview-table"><table className="px-table">
          <thead><tr><th>Row</th><th>Import</th><th>Organization</th><th>Contact</th><th>Next action</th><th>Check</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.line}>
            <td>{row.line}</td>
            <td><input type="checkbox" aria-label={`Import row ${row.line}`} disabled={row.problems.length > 0}
              checked={!row.problems.length && (include[row.line] ?? !row.duplicate)}
              onChange={event => setInclude({ ...include, [row.line]: event.target.checked })} /></td>
            <td>{row.payload.organization || "—"}<small>{row.payload.lab ?? row.payload.title ?? ""}</small></td>
            <td>{row.payload.contact?.name ?? row.payload.contact?.email ?? "—"}</td>
            <td>{row.payload.next_action ?? "—"}<small>{row.payload.due_on ?? ""}</small></td>
            <td className={row.problems.length ? "is-fault" : undefined}>{row.problems.length ? row.problems.join(". ") : row.duplicate ?? "Ready"}</td>
          </tr>)}</tbody>
        </table></div>
      </> : null}

      {error ? <p className="crm-form-error" role="alert">{error}</p> : null}
      <footer><button type="button" className="crm-quiet" onClick={onClose}>Cancel</button>
        <button type="submit" className="px-button is-primary" disabled={saving || !chosen.length}>
          {saving ? "Importing…" : error && file ? "Retry" : chosen.length ? `Import ${plural(chosen.length, "lead", "leads")}` : "Import"}</button></footer>
    </form>
  </PipelineDialog>;
}
