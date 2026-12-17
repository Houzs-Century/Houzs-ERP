import { describe, expect, it } from 'vitest';
import { PAGE, paginateAfter, paginateAll } from './paginate-all';

type Row = { id: string; n: number };

const idOf = (r: Row): string => r.id;
const rowsOf = (count: number): Row[] =>
  Array.from({ length: count }, (_, n) => ({ id: `id-${String(n).padStart(6, '0')}`, n }));

/** What Postgres does with `id > after ORDER BY id LIMIT PAGE`. */
const table = (rows: Row[]) => {
  const calls: Array<string | null> = [];
  const sorted = [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
  const page = async (after: string | null) => {
    calls.push(after);
    return { data: sorted.filter((r) => after === null || r.id > after).slice(0, PAGE), error: null };
  };
  return { calls, page, sorted };
};

describe('paginateAfter', () => {
  it('returns the rows an OFFSET read returns, in the same order', async () => {
    for (const count of [0, 1, PAGE - 1, PAGE, PAGE + 1, PAGE * 3 + 250]) {
      const t = table(rowsOf(count));
      const byKey = await paginateAfter<Row>(t.page, idOf);
      const byOffset = await paginateAll<Row>(async (from, to) => ({ data: t.sorted.slice(from, to + 1), error: null }));
      expect(byKey.error).toBeNull();
      expect(byKey.truncated).toBe(false);
      expect(byKey.data).toEqual(byOffset.data);
    }
  });

  it('asks each page for the rows after the last id of the page before', async () => {
    const t = table(rowsOf(PAGE * 2 + 5));
    await paginateAfter<Row>(t.page, idOf);
    expect(t.calls).toEqual([null, t.sorted[PAGE - 1].id, t.sorted[PAGE * 2 - 1].id]);
  });

  it('does not skip or repeat a row when one is inserted between two pages', async () => {
    const rows = rowsOf(PAGE + 10);
    const sorted = [...rows];
    let first = true;
    const res = await paginateAfter<Row>(async (after) => {
      const data = sorted.filter((r) => after === null || r.id > after).slice(0, PAGE);
      if (first) { first = false; sorted.unshift({ id: 'id-!early', n: -1 }); }
      return { data, error: null };
    }, idOf);
    expect(res.data?.map((r) => r.n)).toEqual(rows.map((r) => r.n));
  });

  it('reports a read that ignores the key instead of repeating its first page', async () => {
    const rows = rowsOf(PAGE + 10);
    const res = await paginateAfter<Row>(async () => ({ data: rows.slice(0, PAGE), error: null }), idOf);
    expect(res.data).toBeNull();
    expect(res.error?.message).toMatch(/did not move past its key/);
  });

  it('passes a page error through with no partial rows', async () => {
    const t = table(rowsOf(PAGE + 10));
    const res = await paginateAfter<Row>(
      async (after) => (after === null ? t.page(after) : { data: null, error: { message: 'boom' } }),
      idOf,
    );
    expect(res).toEqual({ data: null, error: { message: 'boom' }, truncated: false });
  });
});
