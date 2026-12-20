/** Rows asked of the server in one request. Well under any row cap a Supabase project is given. */
export const readSize = 100;

export type WindowRead<T> = {
  /** Where this request starts when the query is read by position. */
  offset: number;
  /** The most rows this request may return. */
  limit: number;
  /** The last row already held, for a query that continues after a row instead of from a position. */
  after: T | null;
};

/**
 * Rows `offset` to `offset + limit` of an ordered query, read in bounded requests.
 *
 * A server may answer with fewer rows than it was asked for (a project's row cap), so a short
 * answer is not the end of the list. Each request continues from the rows that actually arrived,
 * and reading stops only at the end of the window, at the total the first answer reported, or on
 * an empty answer. A row is kept once, by `key`.
 */
export async function readWindow<T>(
  window: { offset: number; limit: number },
  key: (row: T) => string,
  read: (request: WindowRead<T>) => Promise<{ rows: T[]; total: number | null }>,
  size = readSize,
): Promise<{ rows: T[]; total: number | null }> {
  const rows: T[] = [];
  const seen = new Set<string>();
  let total: number | null = null;
  let received = 0;
  let after: T | null = null;
  while (rows.length < window.limit) {
    const answer = await read({ offset: window.offset + received, limit: Math.min(size, window.limit - rows.length), after });
    if (received === 0) total = answer.total;
    if (!answer.rows.length) break;
    for (const row of answer.rows) {
      const id = key(row);
      if (!seen.has(id) && rows.length < window.limit) { seen.add(id); rows.push(row); }
    }
    received += answer.rows.length;
    after = answer.rows[answer.rows.length - 1];
    if (total != null && window.offset + received >= total) break;
  }
  return { rows, total };
}
