import {replay} from "../supabase/functions/_shared/autopair-replay.mjs";
import type {Trial} from "../supabase/functions/_shared/autopair-replay.d.mts";
export {replay, type Trial};
if (import.meta.main) {
  if (Deno.args.length !== 1) {
    throw Error("Pass an extracted pulse-trials.json file");
  }
  const rows = JSON.parse(
    await Deno.readTextFile(Deno.args[0]),
  ) as (Trial & { accepted_match?: { probe: string } })[];
  const sorted = rows.toSorted((a, b) =>
    Date.parse(a.receipt.startedAt) - Date.parse(b.receipt.startedAt)
  );
  console.log(JSON.stringify(
    sorted.map((t, i) => ({
      ...replay(t, i ? Date.parse(sorted[i - 1].receipt.closedAt) : undefined),
      fieldConfirmed: t.accepted_match?.probe ?? null,
    })),
    null,
    2,
  ));
}
