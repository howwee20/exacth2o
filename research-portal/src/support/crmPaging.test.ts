import { describe, it, expect } from "vitest";
import { readWindow, type WindowRead } from "./crmPaging";

type Row = { id: string; receivedAt: number };
/** Newest first; the id settles a tie. The order the website queue is read in. */
const order = (a: Row, b: Row) => b.receivedAt - a.receivedAt || a.id.localeCompare(b.id);
const queueOf = (count: number): Row[] => Array.from({ length: count }, (_, index) => ({
  id: `request-${String(index + 1).padStart(3, "0")}`,
  // Requests 1 to 3 arrive in the same instant.
  receivedAt: index < 3 ? 1000 : 1000 + index,
})).sort(order);

/** A server that never answers with more than `cap` rows, whatever was asked: a project's row cap. */
function cappedServer(rows: Row[], cap: number) {
  const calls: WindowRead<Row>[] = [];
  let beforeRead: ((call: number) => void) | null = null;
  const answer = (matching: Row[], request: WindowRead<Row>) => {
    calls.push(request);
    beforeRead?.(calls.length);
    return matching;
  };
  return {
    rows, calls,
    onRead(run: (call: number) => void) { beforeRead = run; },
    /** Continue after the last row held: what the website queue does. */
    async after(request: WindowRead<Row>) {
      answer([], request);
      const sorted = rows.slice().sort(order);
      const rest = request.after ? sorted.filter(row => order(request.after!, row) < 0) : sorted;
      return { rows: rest.slice(0, Math.min(request.limit, cap)), total: request.after ? null : sorted.length };
    },
    /** Read by position: what the lead list and the directory do. */
    async byPosition(request: WindowRead<Row>) {
      answer([], request);
      const sorted = rows.slice().sort(order);
      return { rows: sorted.slice(request.offset, request.offset + Math.min(request.limit, cap)), total: sorted.length };
    },
  };
}
const ids = (rows: Row[]) => rows.map(row => row.id);

describe("reading a window in bounded requests", () => {
  it("reaches the last request when the server caps every answer below what was asked", async () => {
    const server = cappedServer(queueOf(60), 7);
    // Show more, step by step, as the screen asks for it: 10, 35, 60, then past the end.
    for (const limit of [10, 35, 60, 85]) {
      const { rows, total } = await readWindow({ offset: 0, limit }, (row: Row) => row.id, request => server.after(request));
      expect(total).toBe(60);
      expect(ids(rows)).toEqual(ids(queueOf(60)).slice(0, limit));
      expect(new Set(ids(rows)).size).toBe(rows.length);
    }
    // No request asked for more than a bounded page, and none went unanswered at the cap.
    expect(Math.max(...server.calls.map(call => call.limit))).toBeLessThanOrEqual(100);
    expect(ids((await readWindow({ offset: 0, limit: 60 }, (row: Row) => row.id, request => server.after(request))).rows).at(-1)).toBe("request-003");
  });

  it("stops at the cap only if the list ends there: a growing range from the start would stall at 7", async () => {
    const server = cappedServer(queueOf(60), 7);
    const stalled = await server.after({ offset: 0, limit: 60, after: null });
    expect(stalled.rows).toHaveLength(7);
    const { rows } = await readWindow({ offset: 0, limit: 60 }, (row: Row) => row.id, request => server.after(request));
    expect(rows).toHaveLength(60);
  });

  it("never asks for more than the bounded size in one request, however long the window", async () => {
    const server = cappedServer(queueOf(260), 1000);
    const { rows } = await readWindow({ offset: 0, limit: 260 }, (row: Row) => row.id, request => server.after(request), 100);
    expect(rows).toHaveLength(260);
    expect(server.calls.map(call => call.limit)).toEqual([100, 100, 60]);
  });

  it("skips and repeats nothing when requests are handled between two reads", async () => {
    const server = cappedServer(queueOf(40), 7);
    const handled = ["request-040", "request-038", "request-020"];
    // After the first answer (the newest 7), a teammate handles two of those and one further down.
    server.onRead(call => { if (call === 2) for (const id of handled) server.rows.splice(server.rows.findIndex(row => row.id === id), 1); });
    const { rows } = await readWindow({ offset: 0, limit: 40 }, (row: Row) => row.id, request => server.after(request));
    // Everything still waiting is there once, in order; the two already read stay until the next refresh.
    const expected = ids(queueOf(40)).filter(id => id !== "request-020");
    expect(ids(rows)).toEqual(expected);
    expect(new Set(ids(rows)).size).toBe(rows.length);
    // The oldest request is reachable.
    expect(ids(rows).at(-1)).toBe("request-003");
  });

  it("does not show a request twice when a new one arrives between two reads", async () => {
    const server = cappedServer(queueOf(20), 7);
    server.onRead(call => { if (call === 2) server.rows.push({ id: "request-new", receivedAt: 5000 }); });
    const { rows } = await readWindow({ offset: 0, limit: 20 }, (row: Row) => row.id, request => server.after(request));
    expect(ids(rows)).toEqual(ids(queueOf(20)));
  });

  it("reads a window by position past the cap, and a later window after it", async () => {
    const server = cappedServer(queueOf(60), 7);
    const first = await readWindow({ offset: 0, limit: 50 }, (row: Row) => row.id, request => server.byPosition(request));
    const rest = await readWindow({ offset: 50, limit: 50 }, (row: Row) => row.id, request => server.byPosition(request));
    expect(first.rows).toHaveLength(50);
    expect(rest.rows).toHaveLength(10);
    expect(ids([...first.rows, ...rest.rows])).toEqual(ids(queueOf(60)));
    expect(first.total).toBe(60);
  });

  it("keeps a row once when the list shifts under a read by position", async () => {
    const server = cappedServer(queueOf(30), 7);
    // A new row at the top pushes every position down by one: the next answer starts with a row already held.
    server.onRead(call => { if (call === 3) server.rows.push({ id: "request-new", receivedAt: 5000 }); });
    const { rows } = await readWindow({ offset: 0, limit: 30 }, (row: Row) => row.id, request => server.byPosition(request));
    expect(new Set(ids(rows)).size).toBe(rows.length);
  });

  it("returns nothing, and asks once, for an empty list", async () => {
    const server = cappedServer([], 7);
    expect(await readWindow({ offset: 0, limit: 10 }, (row: Row) => row.id, request => server.after(request))).toEqual({ rows: [], total: 0 });
    expect(server.calls).toHaveLength(1);
  });
});
