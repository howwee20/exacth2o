import { describe, it, expect } from "vitest";
import {
  CrmError, activityLines, calendarDay, compareLeads, dayLabel, defaultFilters, dueState, estimateLabel, included, queue, summarize, writeProblem,
  type Lead, type LeadFilters,
} from "./pipeline";
import { fixtureCrmStore, fixtureStaff, fixtureTimeZone } from "./crmFixtureStore";
import { buildImportRows, guessMapping, leadsToCsv, parseAmount, parseCsv, parseDay, spreadsheetSafe } from "./pipelineCsv";

const [berkley, binod, ej] = fixtureStaff;
const penn = "f6000000-0000-4000-8000-000000000001";
const umass = "f6000000-0000-4000-8000-000000000002";
const filters = (change: Partial<LeadFilters> = {}): LeadFilters => ({ ...defaultFilters, ...change });
const at = (iso: string) => () => new Date(iso);
// Noon in Detroit on each day of the walkthrough.
const dec19 = at("2026-12-19T17:00:00Z"), jan6 = at("2027-01-06T17:00:00Z"), jan15 = at("2027-01-15T17:00:00Z");
let request = 0;
const requestId = () => `test-request-${++request}`;

const lead = (change: Partial<Lead> = {}): Lead => ({
  id: "a", version: 1, title: "System", organizationId: "o-a", organization: "Lab A", labId: null, lab: null, contactId: null, contact: null,
  source: "website_quote", productInterest: null, priority: "normal", ownerId: berkley.id, stage: "quote_sent", funding: "grant_pending", fundingNote: null,
  expectedPurchaseOn: null, hardwareEstimate: null, softwareAnnualEstimate: null, nextAction: "Check grant", dueOn: "2027-01-15",
  closedAt: null, closeReason: null, createdAt: "2026-12-01T12:00:00Z", updatedAt: "2026-12-01T12:00:00Z", ...change,
});

describe("Sales pipeline rules", () => {
  it("takes the business day from the business time zone, not from UTC or the browser", () => {
    // 04:30 UTC on Jan 7 is still the evening of Jan 6 in Detroit.
    expect(calendarDay(new Date("2027-01-07T04:30:00Z"), "America/Detroit")).toBe("2027-01-06");
    expect(calendarDay(new Date("2027-01-07T05:00:00Z"), "America/Detroit")).toBe("2027-01-07");
    expect(calendarDay(new Date("2027-01-07T04:30:00Z"), "UTC")).toBe("2027-01-07");
    // Across the spring clock change the day still turns at local midnight.
    expect(calendarDay(new Date("2027-03-14T04:59:00Z"), "America/Detroit")).toBe("2027-03-13");
    expect(calendarDay(new Date("2027-03-15T03:59:00Z"), "America/Detroit")).toBe("2027-03-14");
    expect(dayLabel("2027-01-06")).toBe("Jan 6, 2027");
    expect(dayLabel("2027-02-30")).toBe("—");
  });

  it("counts a lead as due on its date and overdue the day after", () => {
    const item = lead({ dueOn: "2027-01-06" });
    expect(dueState(item, "2027-01-05")).toBe("upcoming");
    expect(dueState(item, "2027-01-06")).toBe("today");
    expect(dueState(item, "2027-01-07")).toBe("overdue");
    expect(dueState(lead({ stage: "won", dueOn: null }), "2027-01-07")).toBe("none");
  });

  it("orders by due date, keeps funding apart from stage, and filters", () => {
    const a = lead(), b = lead({ id: "b", organization: "Lab B", organizationId: "o-b", funding: "unknown", nextAction: "Review quote", dueOn: "2027-01-06", ownerId: ej.id });
    const won = lead({ id: "c", organization: "Lab C", organizationId: "o-c", stage: "won", nextAction: null, dueOn: null, closedAt: "2026-12-20T12:00:00Z" });
    const day = "2027-01-06";
    expect(queue([a, won, b], filters(), day).map(item => item.id)).toEqual(["b", "a"]);
    expect(queue([a, b, won], filters({ show: "due_now" }), day)).toEqual([b]);
    expect(queue([a, b, won], filters({ show: "upcoming" }), day)).toEqual([a]);
    expect(queue([a, b, won], filters({ show: "overdue" }), "2027-01-07")).toEqual([b]);
    expect(queue([a, b, won], filters({ show: "closed" }), day)).toEqual([won]);
    expect(queue([a, b, won], filters({ funding: "grant_pending" }), day)).toEqual([a]);
    expect(queue([a, b, won], filters({ stage: "quote_sent", ownerId: ej.id }), day)).toEqual([b]);
    expect(queue([a, b, won], filters({ query: "review" }), day)).toEqual([b]);
    expect(queue([a, b, won], filters({ source: "conference" }), day)).toEqual([]);
    expect(included(b, filters({ show: "due_now" }), "2027-01-07")).toBe(true);
    // Same date: a stable order by organization.
    expect([lead({ id: "z", organization: "Zed" }), lead({ id: "y", organization: "Alpha" })].sort(compareLeads).map(item => item.id)).toEqual(["y", "z"]);
  });

  it("sums only the estimates that were entered and counts won customers once", () => {
    const leads = [
      lead({ hardwareEstimate: 18500, softwareAnnualEstimate: 2400 }),
      lead({ id: "b" }),
      lead({ id: "c", stage: "won", nextAction: null, dueOn: null, closedAt: "2026-12-01T00:00:00Z", hardwareEstimate: 9000 }),
      lead({ id: "d", stage: "won", nextAction: null, dueOn: null, closedAt: "2026-12-02T00:00:00Z" }),
    ];
    const summary = summarize(leads, "2026-12-19", fixtureTimeZone, 0);
    expect(summary).toMatchObject({ openLeads: 2, closed: 2, won: 2, wonCustomers: 1, openHardwareTotal: 18500, openHardwareKnown: 1, openSoftwareAnnualTotal: 2400 });
    expect(estimateLabel(summary.openHardwareTotal, summary.openHardwareKnown, summary.openLeads)).toBe("$18,500 · 1 of 2 leads estimated");
    expect(estimateLabel(null, 0, 2)).toBe("No estimates yet");
    expect(estimateLabel(null, 0, 0)).toBe("No open leads");
  });

  it("names what a save is missing", () => {
    const open = lead();
    const next = { next_action: "Call again", due_on: "2027-02-01" };
    expect(writeProblem("create", { organization: " " }, null, fixtureStaff)).toBe("Enter an organization.");
    expect(writeProblem("create", { organization: "Lab", owner_id: berkley.id }, null, fixtureStaff)).toBe("An open lead needs a next action and a due date.");
    expect(writeProblem("create", { organization: "Lab", ...next }, null, fixtureStaff)).toBe("Choose an owner from the sales team.");
    expect(writeProblem("create", { organization: "Lab", owner_id: "someone-else", ...next }, null, fixtureStaff)).toBe("Choose an owner from the sales team.");
    expect(writeProblem("create", { organization: "Lab", owner_id: berkley.id, next_action: "Call", due_on: "2027-02-30" }, null, fixtureStaff)).toBe("Enter the due date as a calendar date.");
    expect(writeProblem("create", { organization: "Lab", owner_id: berkley.id, ...next, hardware_estimate: -1 }, null, fixtureStaff)).toMatch(/zero or more/);
    expect(writeProblem("create", { organization: "Lab", owner_id: berkley.id, ...next }, null, fixtureStaff)).toBeNull();
    expect(writeProblem("follow_up", next, open, fixtureStaff)).toBe("Record the outcome of the follow-up.");
    expect(writeProblem("follow_up", { note: "Spoke" }, open, fixtureStaff)).toMatch(/Set the next action/);
    expect(writeProblem("follow_up", { note: "Spoke", ...next }, open, fixtureStaff)).toBeNull();
    expect(writeProblem("follow_up", { note: "Signed", stage: "won" }, open, fixtureStaff)).toBeNull();
    const done = lead({ stage: "lost", nextAction: null, dueOn: null, closedAt: "2027-01-01T00:00:00Z" });
    expect(writeProblem("reopen", { stage: "contacted", owner_id: berkley.id }, done, fixtureStaff)).toBe("An open lead needs a next action and a due date.");
    expect(writeProblem("reopen", { stage: "won" }, done, fixtureStaff)).toBe("Choose an open stage to reopen this lead.");
    expect(writeProblem("reopen", { stage: "contacted", ...next }, done, fixtureStaff)).toBeNull();
    expect(writeProblem("note", { note: "" }, open, fixtureStaff)).toBe("Write the note before saving.");
  });
});

describe("Sales pipeline walkthrough on fixtures", () => {
  it("starts with two open leads, nothing due, two quotes sent and one grant pending, both Berkley's", async () => {
    const store = fixtureCrmStore({ now: dec19 });
    const summary = await store.summary();
    expect(summary).toMatchObject({ today: "2026-12-19", timezone: "America/Detroit", openLeads: 2, dueNow: 0, quotesSent: 2, grantPending: 1, closed: 0, intakeUnassigned: 2 });
    const { leads, total } = await store.leads(filters(), summary.today, { offset: 0, limit: 50 });
    expect(total).toBe(2);
    expect(leads.map(item => [item.organization, item.dueOn, item.ownerId])).toEqual([["Penn State", "2027-01-06", berkley.id], ["UMass Amherst", "2027-01-15", berkley.id]]);
    // Unknown estimates stay unknown.
    expect(summary.openHardwareTotal).toBe(18500);
    expect(summary.openHardwareKnown).toBe(1);
  });

  it("Penn State on Jan 6: due, outcome recorded, reassigned to EJ, and Berkley stays in the history", async () => {
    const store = fixtureCrmStore({ now: jan6, actorId: berkley.id });
    const before = await store.summary();
    expect(before).toMatchObject({ today: "2027-01-06", dueNow: 1, dueToday: 1, upcoming: 1 });
    expect((await store.leads(filters({ show: "due_now" }), before.today, { offset: 0, limit: 50 })).leads.map(item => item.organization)).toEqual(["Penn State"]);
    expect((await store.leads(filters({ show: "upcoming" }), before.today, { offset: 0, limit: 50 })).leads.map(item => item.organization)).toEqual(["UMass Amherst"]);

    const current = (await store.lead(penn))!;
    // No outcome: refused, and nothing changes.
    await expect(store.write({ requestId: requestId(), action: "follow_up", leadId: penn, expectedVersion: current.version,
      lead: { owner_id: ej.id, next_action: "Send the revised quote", due_on: "2027-01-20" } })).rejects.toMatchObject({ code: "validation" });
    expect((await store.lead(penn))!.version).toBe(current.version);

    await store.write({ requestId: requestId(), action: "follow_up", leadId: penn, expectedVersion: current.version,
      lead: { note: "Spoke with Dr. Morgan. They want a revised quote for 64 pots.", owner_id: ej.id, next_action: "Send the revised quote", due_on: "2027-01-20" } });
    const after = (await store.lead(penn))!;
    expect(after).toMatchObject({ ownerId: ej.id, nextAction: "Send the revised quote", dueOn: "2027-01-20", stage: "quote_sent", version: current.version + 1 });
    expect(await store.summary()).toMatchObject({ dueNow: 0, upcoming: 2, openLeads: 2 });

    const [latest, ...older] = await store.activities(penn);
    expect(latest).toMatchObject({ kind: "follow_up", actorId: berkley.id, body: "Spoke with Dr. Morgan. They want a revised quote for 64 pots." });
    expect(latest.detail.completed_task).toMatchObject({ title: "Follow up on the quote", due_on: "2027-01-06", owner_name: "Berkley" });
    expect(latest.detail.owner).toMatchObject({ from_name: "Berkley", to_name: "EJ" });
    expect(latest.detail.next_task).toMatchObject({ title: "Send the revised quote", due_on: "2027-01-20", owner_name: "EJ" });
    expect(activityLines(latest)).toEqual(["Completed: Follow up on the quote", "Owner: Berkley → EJ", "Next: Send the revised quote · Jan 20, 2027 · EJ"]);
    // Earlier entries are untouched.
    expect(older.map(item => item.detail.actor_name)).toEqual(["Berkley", "Berkley"]);
    expect(older[0].detail.stage).toEqual({ from: "quote_requested", to: "quote_sent" });
  });

  it("UMass on Jan 15: the grant check-in is due, and funding changes without touching the stage", async () => {
    const store = fixtureCrmStore({ now: jan15, actorId: berkley.id });
    const summary = await store.summary();
    expect((await store.leads(filters({ show: "today" }), summary.today, { offset: 0, limit: 50 })).leads.map(item => item.organization)).toEqual(["UMass Amherst"]);
    expect(summary).toMatchObject({ overdue: 1, dueToday: 1, dueNow: 2 });
    const current = (await store.lead(umass))!;
    await store.write({ requestId: requestId(), action: "follow_up", leadId: umass, expectedVersion: current.version,
      lead: { note: "Award letter expected in March.", funding_status: "grant_awarded", next_action: "Confirm the purchase order", due_on: "2027-03-15" } });
    expect(await store.lead(umass)).toMatchObject({ stage: "quote_sent", funding: "grant_awarded", dueOn: "2027-03-15", ownerId: berkley.id });
    expect(await store.summary()).toMatchObject({ grantPending: 0, quotesSent: 2 });
    expect(activityLines((await store.activities(umass))[0])).toContain("Funding: Grant pending → Grant awarded");
  });

  it("closes as won or lost without a pending reminder, and reopens only with a new next step", async () => {
    const store = fixtureCrmStore({ now: jan6, actorId: ej.id });
    let current = (await store.lead(penn))!;
    await store.write({ requestId: requestId(), action: "follow_up", leadId: penn, expectedVersion: current.version, lead: { note: "Purchase order received.", stage: "won" } });
    current = (await store.lead(penn))!;
    expect(current).toMatchObject({ stage: "won", nextAction: null, dueOn: null, closeReason: "Purchase order received." });
    expect(current.closedAt).not.toBeNull();
    expect(await store.summary()).toMatchObject({ openLeads: 1, closed: 1, won: 1, wonCustomers: 1, dueNow: 0, openHardwareTotal: null });
    expect((await store.leads(filters(), "2027-01-06", { offset: 0, limit: 50 })).leads.map(item => item.id)).toEqual([umass]);
    expect((await store.leads(filters({ show: "closed" }), "2027-01-06", { offset: 0, limit: 50 })).leads.map(item => item.id)).toEqual([penn]);

    // Lost through an edit cancels the reminder that was open.
    const other = (await store.lead(umass))!;
    await store.write({ requestId: requestId(), action: "edit", leadId: umass, expectedVersion: other.version, lead: { stage: "lost", close_reason: "Grant not funded" } });
    expect(await store.lead(umass)).toMatchObject({ stage: "lost", nextAction: null, dueOn: null, closeReason: "Grant not funded" });
    expect((await store.activities(umass))[0].detail.cancelled_task).toMatchObject({ title: "Check on the grant application" });

    await expect(store.write({ requestId: requestId(), action: "reopen", leadId: penn, expectedVersion: current.version, lead: { stage: "qualified" } }))
      .rejects.toMatchObject({ code: "validation", message: "An open lead needs a next action and a due date." });
    await store.write({ requestId: requestId(), action: "reopen", leadId: penn, expectedVersion: current.version,
      lead: { stage: "qualified", note: "Second greenhouse approved.", next_action: "Scope the second system", due_on: "2027-02-01", owner_id: ej.id } });
    expect(await store.lead(penn)).toMatchObject({ stage: "qualified", closedAt: null, closeReason: null, nextAction: "Scope the second system" });
    const history = await store.activities(penn);
    expect(history.map(item => item.kind)).toEqual(["reopened", "follow_up", "follow_up", "created"]);
    expect(history[1].detail.stage).toEqual({ from: "quote_sent", to: "won" });
  });

  it("refuses a save made from an out-of-date copy and keeps the teammate's change", async () => {
    const store = fixtureCrmStore({ now: jan6 });
    const mine = (await store.lead(penn))!;
    await store.write({ requestId: requestId(), action: "edit", leadId: penn, expectedVersion: mine.version, lead: { owner_id: binod.id } });
    const stale = store.write({ requestId: requestId(), action: "edit", leadId: penn, expectedVersion: mine.version, lead: { owner_id: ej.id } });
    await expect(stale).rejects.toBeInstanceOf(CrmError);
    await expect(stale).rejects.toMatchObject({ code: "stale" });
    expect((await store.lead(penn))!.ownerId).toBe(binod.id);
  });

  it("applies a retried save once, whether the first try was lost before or after it was stored", async () => {
    let failure: "before" | "after" | null = "before";
    const store = fixtureCrmStore({ now: jan6, fail: () => failure });
    const current = (await store.lead(penn))!;
    const save = { requestId: requestId(), action: "follow_up" as const, leadId: penn, expectedVersion: current.version,
      lead: { note: "Left a voicemail.", next_action: "Call again", due_on: "2027-01-08" } };
    await expect(store.write(save)).rejects.toMatchObject({ code: "unavailable" });
    expect(await store.lead(penn)).toMatchObject({ version: current.version, dueOn: "2027-01-06" });
    failure = "after";
    await expect(store.write(save)).rejects.toMatchObject({ code: "unavailable" });
    failure = null;
    // The same request again: answered from the first, not applied a second time and not stale.
    await expect(store.write(save)).resolves.toMatchObject({ leadId: penn, version: current.version + 1 });
    await store.write(save);
    expect((await store.activities(penn)).filter(item => item.body === "Left a voicemail.")).toHaveLength(1);
    expect(await store.lead(penn)).toMatchObject({ version: current.version + 1, dueOn: "2027-01-08" });
  });

  it("keeps changes for a second session on the same storage, and can be reset", async () => {
    const memory = new Map<string, string>();
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
      getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => void memory.set(key, value) } });
    try {
      const first = fixtureCrmStore({ now: jan6, storageKey: "crm-test" });
      const current = (await first.lead(penn))!;
      await first.write({ requestId: requestId(), action: "note", leadId: penn, lead: { note: "Prefers email." } });
      await first.write({ requestId: requestId(), action: "edit", leadId: penn, expectedVersion: current.version, lead: { funding_status: "budget_approved" } });
      const second = fixtureCrmStore({ now: jan6, storageKey: "crm-test" });
      expect(await second.lead(penn)).toMatchObject({ funding: "budget_approved" });
      expect((await second.activities(penn)).map(item => item.kind).slice(0, 2)).toEqual(["updated", "note"]);
      second.reset!();
      expect(await fixtureCrmStore({ storageKey: "crm-test" }).lead(penn)).toMatchObject({ funding: "unknown" });
    } finally {
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });

  it("pages a website queue of more than 25: stable order, an accurate count, and an older request after a newer one is handled", async () => {
    const store = fixtureCrmStore({ now: dec19 });
    const template = store.state().quotes[0];
    // 30 more waiting requests; three share one instant, so only the id orders them.
    for (let n = 1; n <= 30; n++) store.state().quotes.push({ ...template, quoteRequestId: `f1000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`,
      receivedAt: n <= 3 ? "2026-12-10T14:00:00.000Z" : new Date(Date.UTC(2026, 11, 10, 14, n)).toISOString(), contactName: `Queue Person ${String(n).padStart(2, "0")}` });
    const everyone = (await store.intake(100)).items.map(item => item.contactName);
    expect(everyone).toHaveLength(32);
    expect(everyone.slice(0, 3)).toEqual(["A. Lee", "J. Taylor", "Queue Person 30"]);
    expect(everyone.slice(-3)).toEqual(["Queue Person 01", "Queue Person 02", "Queue Person 03"]);
    const first = await store.intake(10);
    expect(first.total).toBe(32);
    expect(first.items.map(item => item.contactName)).toEqual(everyone.slice(0, 10));
    // Handle the newest. The eleventh moves into the first page; the count follows.
    await store.resolveIntake(requestId(), first.items[0].quoteRequestId, "dismiss");
    const next = await store.intake(10);
    expect(next.total).toBe(31);
    expect(next.items.map(item => item.contactName)).toEqual(everyone.slice(1, 11));
    // Show more reaches the oldest, each request once.
    const all = await store.intake(35);
    expect(all.items.map(item => item.contactName)).toEqual(everyone.slice(1));
    expect(new Set(all.items.map(item => item.quoteRequestId)).size).toBe(31);
    const oldest = all.items.at(-1)!;
    await store.write({ requestId: requestId(), action: "create", lead: { organization: "Queue Lab 03", contact: { name: oldest.contactName },
      title: "Oldest request", source: "website_quote", stage: "quote_requested", owner_id: berkley.id, next_action: "Reply", due_on: "2026-12-22",
      quote_request_id: oldest.quoteRequestId } });
    expect((await store.intake(35)).total).toBe(30);
    expect((await store.summary()).intakeUnassigned).toBe(30);
  });

  it("captures a website request once, as one lead, and takes it out of the queue", async () => {
    const store = fixtureCrmStore({ now: dec19 });
    const [first] = (await store.intake(25)).items;
    expect(first).toMatchObject({ organization: "Sample University", contactName: "A. Lee" });
    const create = { requestId: requestId(), action: "create" as const, lead: { organization: "Sample University", contact: { name: "A. Lee", email: "lee@example.invalid" },
      title: "Greenhouse study", source: "website_quote" as const, stage: "quote_requested" as const, owner_id: berkley.id,
      next_action: "Prepare the quote", due_on: "2026-12-22", quote_request_id: first.quoteRequestId } };
    const { leadId } = await store.write(create);
    await store.write(create);
    expect((await store.summary()).openLeads).toBe(3);
    expect((await store.intake(25)).total).toBe(1);
    expect((await store.relatedQuotes(leadId)).map(item => item.quoteRequestId)).toEqual([first.quoteRequestId]);
    // A second lead cannot claim the same request.
    await expect(store.write({ ...create, requestId: requestId() })).rejects.toMatchObject({ code: "validation" });
    expect((await store.summary()).openLeads).toBe(3);
    // The other request can be linked to an existing lead, or set aside.
    const [second] = (await store.intake(25)).items;
    await store.resolveIntake(requestId(), second.quoteRequestId, "link", umass);
    expect((await store.activities(umass))[0].kind).toBe("quote_linked");
    expect((await store.summary()).intakeUnassigned).toBe(0);
  });

  it("counts every lead and reaches the ones past the first page", async () => {
    const store = fixtureCrmStore({ now: dec19 });
    const rows = Array.from({ length: 58 }, (_, index) => ({ organization: `Imported Org ${String(index + 1).padStart(2, "0")}`, source: "import" as const,
      owner_id: index % 2 ? binod.id : berkley.id, next_action: "Introduce ExactH2O", due_on: `2027-02-${String((index % 28) + 1).padStart(2, "0")}` }));
    const run = requestId();
    expect(await store.importLeads(run, rows)).toEqual({ created: 58 });
    expect(await store.importLeads(run, rows)).toEqual({ created: 58 });
    expect((await store.summary()).openLeads).toBe(60);
    const first = await store.leads(filters(), "2026-12-19", { offset: 0, limit: 50 });
    const rest = await store.leads(filters(), "2026-12-19", { offset: 50, limit: 50 });
    expect([first.total, first.leads.length, rest.leads.length]).toEqual([60, 50, 10]);
    const order = [...first.leads, ...rest.leads];
    expect(new Set(order.map(item => item.id)).size).toBe(60);
    expect(order.map(item => item.dueOn)).toEqual(order.map(item => item.dueOn).sort());
    // Search finds a lead that is not on the first page.
    expect((await store.leads(filters({ query: "Imported Org 57" }), "2026-12-19", { offset: 0, limit: 50 })).leads.map(item => item.organization)).toEqual(["Imported Org 57"]);
    expect((await store.leads(filters({ ownerId: binod.id }), "2026-12-19", { offset: 0, limit: 50 })).total).toBe(29);
    expect((await store.directory("imported", { offset: 0, limit: 50 })).total).toBe(58);
    // One bad row stops the whole file.
    await expect(store.importLeads(requestId(), [rows[0], { organization: "" }])).rejects.toMatchObject({ code: "validation", message: expect.stringMatching(/^Row 2: /) });
    expect((await store.summary()).openLeads).toBe(60);
  });
});

describe("Sales pipeline CSV", () => {
  it("reads quoted cells, embedded commas, quotes and line breaks", () => {
    expect(parseCsv('\uFEFFOrganization,Notes\r\n"Sample, University","Said ""yes""\nthen left"\r\nPlain,\r\n')).toEqual([
      ["Organization", "Notes"], ["Sample, University", 'Said "yes"\nthen left'], ["Plain", ""]]);
  });

  it("exports text a spreadsheet will not run as a formula", () => {
    for (const cell of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"]) expect(spreadsheetSafe(cell)).toBe(`'${cell}`);
    expect(spreadsheetSafe("Penn State")).toBe("Penn State");
    expect(spreadsheetSafe(18500)).toBe("18500");
    const csv = leadsToCsv([lead({ organization: '=HYPERLINK("http://x","y")', nextAction: "Call, then email", hardwareEstimate: 18500 })], fixtureStaff);
    const [header, row] = parseCsv(csv);
    expect(header.slice(0, 3)).toEqual(["Organization", "Lab", "Contact"]);
    expect(row[0]).toBe(`'=HYPERLINK("http://x","y")`);
    expect(row).toContain("Call, then email");
    expect(row).toContain("Berkley");
    expect(row).toContain("Quote sent");
    expect(row).toContain("Grant pending");
  });

  it("maps columns, validates each row and names likely duplicates", () => {
    const file = parseCsv([
      "Institution,Contact,Email,Opportunity,Stage,Funding,Owner,Next step,Due date,Hardware",
      "Sample University,A. Lee,lee@example.invalid,Greenhouse study,Qualified,Grant pending,EJ,Send overview,1/20/2027,\"$12,500\"",
      "Penn State,Dr. Alex Morgan,alex.morgan@pennstate.example.invalid,Greenhouse irrigation system,,,,,,",
      "Example Institute,,not-an-email,,Negotiating,,Nobody,,13/45/2027,lots",
      "Sample University,A. Lee,lee@example.invalid,Greenhouse study,,,,,,",
      ",No Organization,,,,,,,,",
      ",,,,,,,,,",
    ].join("\n"));
    // A row with nothing in it is not a row.
    expect(file).toHaveLength(6);
    const mapping = guessMapping(file[0]);
    expect(mapping).toMatchObject({ organization: 0, contact_name: 1, contact_email: 2, title: 3, stage: 4, funding_status: 5, owner: 6, next_action: 7, due_on: 8, hardware_estimate: 9 });
    const existing = fixtureCrmStore().state().leads;
    const rows = buildImportRows(file.slice(1), mapping, { ownerId: berkley.id, nextAction: "Introduce ExactH2O", dueOn: "2027-01-11" }, fixtureStaff, existing);
    expect(rows[0]).toMatchObject({ line: 2, problems: [], duplicate: null });
    expect(rows[0].payload).toMatchObject({ organization: "Sample University", stage: "qualified", funding_status: "grant_pending", owner_id: ej.id,
      next_action: "Send overview", due_on: "2027-01-20", hardware_estimate: 12500, source: "import" });
    // Blank cells take the defaults chosen for the file.
    expect(rows[1]).toMatchObject({ problems: [], duplicate: "Matches an existing lead" });
    expect(rows[1].payload).toMatchObject({ owner_id: berkley.id, next_action: "Introduce ExactH2O", due_on: "2027-01-11" });
    expect(rows[2].problems).toHaveLength(5);
    expect(rows[2].problems.join(" | ")).toMatch(/email address is not valid.*Stage “Negotiating”.*Owner “Nobody”.*Due date “13\/45\/2027”.*Hardware estimate “lots”/);
    expect(rows[3].duplicate).toBe("Repeats row 2 of this file");
    expect(rows[4].problems).toEqual(["Enter an organization."]);
    expect(parseDay("01/06/27")).toBe("2027-01-06");
    expect(parseDay("2027-02-30")).toBeNull();
    expect([parseAmount(""), parseAmount("$2,400.50"), parseAmount("-5")]).toEqual([null, 2400.5, undefined]);
  });
});
