// Run: deno test supabase/functions/rhee-discovery/record_test.ts
import { isRunId, isSavedStatus, OPEN_STATUSES, savedRecord } from "./record.ts";

const check = (ok: unknown, why: string) => {
  if (!ok) throw Error(why);
};

Deno.test("a saved record turns every control off and keeps what was saved", () => {
  const shown = {
    id: "r",
    status: "closed",
    owner: true,
    canClose: true,
    trace: { pot: 1 },
    scan: { pass: 1 },
    soakUntil: 5,
    preview: [{ key: "A" }],
    watch: { live: true, sweeps: 3 },
    continuation: { pots: [8, 9], canStart: true },
    matches: [{ pot: 1, sensorKey: "B:A" }],
    setup: { name: "Dec 1" },
  };
  const record = savedRecord(shown, "2026-12-02T03:41:00Z", [6, 1, 6]);
  check(record.readOnly === true && record.owner === false && record.canClose === false, "no ownership, no closing");
  check(!("trace" in record) && !("scan" in record) && !("soakUntil" in record) && record.preview.length === 0, "nothing live");
  check(record.watch?.live === false && record.watch.sweeps === 3, "live readings are marked ended, their count kept");
  check(record.continuation?.canStart === false && JSON.stringify(record.continuation.pots) === "[8,9]", "the sequence cannot be started");
  check(record.matches === shown.matches && record.setup === shown.setup && record.status === "closed", "matches, setup and status are untouched");
  check(JSON.stringify(record.tracedPots) === "[1,6]" && record.closedAt === "2026-12-02T03:41:00Z", "traced pots once each, in order");
  check(shown.owner === true && shown.watch.live === true, "the input is not modified");
});

Deno.test("only finished statuses are records and only uuids are run ids", () => {
  check(isSavedStatus("closed") && isSavedStatus("failed"), "closed and failed are records");
  for (const status of OPEN_STATUSES) check(!isSavedStatus(status), status + " is an open run");
  check(isRunId("11111111-1111-4111-8111-111111111111"), "a uuid");
  check(!isRunId("11111111-1111-4111-8111-111111111111,status.eq.running") && !isRunId(null) && !isRunId(7), "nothing else");
});
