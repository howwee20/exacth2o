import { normalizedValveKey } from "../_shared/installation-field-map.mjs";
import type { FieldMapRow } from "../_shared/installation-field-map.d.mts";
import { machineRoute } from "../_shared/machines.mjs";
export type Probe = { id: number; key: string };
export type Choice = { pot: number; group: string; target: number | null };
export type Match = {
  pot: number;
  name: string;
  sensorKey: string;
  valveKey: string;
  delta: number;
  // This pot already had this pairing on the controller before the run.
  installed?: boolean;
};
// t is when the worker received the reading; c is when the controller captured it.
// Samples saved before capture time was kept have no c.
export type Sample = { v: number; raw?: number; t: number; c?: number };
// Why a probe has no usable measurement. "silent" means the reader asked and nothing valid came
// back. An empty address and a dead board give the same answer, so occupancy stays unknown.
export type ReadState =
  | "ok"
  | "silent"
  | "busy"
  | "timeout"
  | "identity"
  | "invalid"
  | "unreachable"
  | "fault";
// last is when this probe most recently gave a valid reading in this run.
export type ReadNote = {
  state: ReadState;
  t: number;
  detail?: string;
  last?: number;
};
// The operator's recorded decision that a board with no answering probe is unused.
export type CoverageDecision = {
  board: string;
  by: string;
  at: number;
  silent: number;
};
export type BoardCoverage = {
  board: string;
  eligible: number;
  attempted: number;
  responding: number;
  baseline: number;
  post: number;
  reasons: Record<string, number>;
  accepted?: CoverageDecision;
};
export type Coverage = {
  recorded: boolean; // false: saved before per-probe outcomes were kept
  eligible: number;
  attempted: number;
  responding: number;
  baseline: number;
  post: number;
  boards: BoardCoverage[];
  blind: string[]; // boards with eligible probes, no reading at all and no decision
  short: string[]; // probes that exist or may exist but lack a full series
  summary: string;
};
export type Rise = {
  key: string;
  delta: number;
  rawDelta: number;
  sustained: boolean;
  strong: boolean;
};
export type Setup = {
  name: string;
  mode: "calibration" | "controlled";
  curve: string;
  pots: Choice[];
  existing?: Choice[];
  // Water and measure pots that already have a pairing, instead of skipping them.
  retest?: boolean;
};
export type Pair = {
  name: string;
  Sensor?: { boardSerialId: string; address: string };
  Valve?: { relayAddress: string; address: string };
};
// A pot's valve comes from the map of the machine being calibrated, never from another machine.
export const route = (map: readonly FieldMapRow[], pot: number) =>
  machineRoute(map, pot);
export function validateSetup(input: Setup, map: readonly FieldMapRow[]) {
  if (
    !input || !input.name?.trim() || input.name.length > 120 ||
    !["calibration", "controlled"].includes(input.mode) ||
    !Array.isArray(input.pots) || !input.pots.length ||
    input.pots.length > map.length || !input.curve
  ) throw Error("Choose an experiment name, soil curve and pots.");
  const seen = new Set<number>();
  for (const p of input.pots) {
    route(map, p.pot);
    if (
      seen.has(p.pot) || !p.group?.trim() || p.group.length > 80 ||
      !(p.target === null ||
        (Number.isFinite(p.target) && p.target >= 0 && p.target <= 80))
    ) throw Error("Check each pot’s group and moisture target.");
    seen.add(p.pot);
  }
}
export function sensorId(p: Pair) {
  return p.Sensor ? p.Sensor.boardSerialId + ":" + p.Sensor.address : "";
}
export function valveId(p: Pair) {
  return p.Valve
    ? normalizedValveKey(p.Valve.relayAddress + ":" + p.Valve.address)
    : null;
}
function median(samples: number[]) {
  const values = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2
    ? values[middle]
    : (values[middle - 1] + values[middle]) / 2;
}

export function rankResponses(
  before: Record<string, Sample[]>,
  after: Record<string, Sample[]>,
  keys: string[],
): Rise[] {
  const rises: Rise[] = [];
  for (const key of keys) {
    const pre = before[key] ?? [], post = after[key] ?? [];
    if (
      pre.length < 3 || !post.length ||
      [...pre, ...post].some((s) => s.raw == null || !Number.isFinite(s.raw))
    ) continue;
    const raw = pre.map((s) => s.raw!),
      base = median(raw),
      center = median(pre.map((s) => s.v));
    const rawDelta = median(post.map((s) => s.raw!)) - base;
    const delta = median(post.map((s) => s.v)) - center;
    if (delta <= 0 || !rawDelta) continue;
    // The same raw change can imply different VWC changes on different parts of the curve.
    const direction = Math.sign(rawDelta);
    const noise = Math.max(
      .01,
      Math.max(...raw) - Math.min(...raw),
      1.4826 * median(raw.map((v) => Math.abs(v - base))),
    );
    // Water reaches a sensor over minutes, so the first reading may still be small. Every reading
    // must be on the wet side and the newest two must hold. A spike that falls back does not.
    const sustained = post.length >= 3 &&
      post.every((s) => s.v > center && (s.raw! - base) * direction > 0) &&
      post.slice(-2).every((s) =>
        (s.raw! - base) * direction >= Math.abs(rawDelta) * .5
      );
    rises.push({
      key,
      delta,
      rawDelta,
      sustained,
      strong: sustained && Math.abs(rawDelta) > 3 * noise,
    });
  }
  return rises.sort((a, b) => b.delta - a.delta);
}

export function clearResponse(rises: Rise[], complete: boolean): Rise | null {
  const best = rises[0];
  if (
    !complete || !best?.strong ||
    rises.slice(1).some((other) => other.delta >= .7 * best.delta)
  ) return null;
  return best;
}

const boardOf = (key: string) => key.slice(0, key.lastIndexOf(":"));

// Coverage is counted over every eligible identity, never over the probes that happened to answer.
export function coverage(
  eligible: string[],
  baseline: Record<string, Sample[]>,
  after: Record<string, Sample[]>,
  reads: Record<string, ReadNote> | undefined,
  need: { baseline: number; post: number },
  decisions: CoverageDecision[] = [],
): Coverage {
  const boards = new Map<string, BoardCoverage>();
  const short: string[] = [];
  for (const key of eligible) {
    const name = boardOf(key);
    let b = boards.get(name);
    if (!b) {
      b = {
        board: name,
        eligible: 0,
        attempted: 0,
        responding: 0,
        baseline: 0,
        post: 0,
        reasons: {},
      };
      boards.set(name, b);
    }
    const pre = baseline[key]?.length ?? 0, post = after[key]?.length ?? 0;
    const note = reads?.[key];
    const answered = pre > 0 || post > 0;
    b.eligible++;
    // Before outcomes were kept, the first pass still asked every eligible probe.
    if (answered || note || !reads) b.attempted++;
    if (answered) b.responding++;
    if (pre >= need.baseline) b.baseline++;
    if (need.post ? post >= need.post : post > 0) b.post++;
    if (!answered) {
      const why = note?.state ?? (reads ? "not read" : "not recorded");
      b.reasons[why] = (b.reasons[why] ?? 0) + 1;
    }
    // A silent address may be empty. Anything else points at a probe that could not be read.
    const exists = answered ||
      (!!note && (note.state !== "silent" || note.last != null));
    if (exists && (pre < need.baseline || post < need.post)) short.push(key);
  }
  return decide([...boards.values()], !!reads, short, decisions);
}

function decide(
  list: BoardCoverage[],
  recorded: boolean,
  short: string[],
  decisions: CoverageDecision[],
): Coverage {
  for (const b of list) {
    const accepted = decisions.findLast((d) => d.board === b.board);
    if (accepted && !b.responding) b.accepted = accepted;
  }
  const total = (pick: (b: BoardCoverage) => number) =>
    list.reduce((sum, b) => sum + pick(b), 0);
  const responding = total((b) => b.responding), eligible = total((b) =>
    b.eligible
  );
  return {
    recorded,
    eligible,
    attempted: total((b) => b.attempted),
    responding,
    baseline: total((b) => b.baseline),
    post: total((b) => b.post),
    boards: list,
    blind: list.filter((b) => !b.responding && !b.accepted).map((b) => b.board),
    short,
    summary: [
      responding + " of " + eligible + " responded",
      ...list.filter((b) => !b.responding).map((b) =>
        b.board + " 0/" + b.eligible + (b.accepted ? " (confirmed unused)" : "")
      ),
    ].join(" · "),
  };
}

// Apply a recorded decision to a saved coverage snapshot.
export function withDecision(c: Coverage, d: CoverageDecision): Coverage {
  return decide(
    c.boards.map((b) => ({ ...b })),
    c.recorded,
    c.short,
    [d],
  );
}

// A match needs the whole eligible inventory accounted for, not only the probes that answered.
export function coverageGap(c: Coverage): string {
  if (c.blind.length) {
    return "Coverage gap · " + c.blind.map((name) => {
      const b = c.boards.find((x) => x.board === name)!;
      return name + " 0/" + b.eligible;
    }).join(" · ");
  }
  if (c.short.length) {
    return "Incomplete readings · " + c.short.slice(0, 3).join(", ") +
      (c.short.length > 3 ? " and " + (c.short.length - 3) + " more" : "");
  }
  return "";
}
