import { describe, expect, test } from 'vitest';
import { marksReply, readAllMarkRows } from '../src/scm/routes/delivery-planning-row-marks';

type Row = { row_key: string; colour: string };

// Answers select().order().range(from, to) (offset) and .order().gt().limit(n) (keyset)
// over one sorted table. onPage runs before each answer so a test can change the table mid-read.
function fakeMarksClient(rowCount: number, pageCap = 1000, onPage: (page: number, table: Row[]) => void = () => {}) {
  const table: Row[] = Array.from({ length: rowCount }, (_, i) => ({
    row_key: `so:DOC-${String(i).padStart(5, '0')}`,
    colour: 'red',
  }));
  let page = 0;
  const sorted = () => [...table].sort((a, b) => (a.row_key < b.row_key ? -1 : 1));
  return {
    from: () => ({
      select: () => {
        let after: string | null = null;
        const query = {
          gt: (_col: string, value: string) => {
            after = value;
            return query;
          },
          order: () => query,
          range: async (lo: number, hi: number) => {
            onPage(page++, table);
            return { data: sorted().slice(lo, Math.min(hi + 1, lo + pageCap)), error: null };
          },
          limit: async (n: number) => {
            onPage(page++, table);
            const rest = after === null ? sorted() : sorted().filter((r) => r.row_key > (after as string));
            return { data: rest.slice(0, Math.min(n, pageCap)), error: null };
          },
        };
        return query;
      },
    }),
  } as never;
}

describe('readAllMarkRows', () => {
  test('returns every painted row when the table holds more than one PostgREST page', async () => {
    const { data, error } = await readAllMarkRows(fakeMarksClient(1500));
    expect(error).toBeNull();
    expect(data).toHaveLength(1500);
  });

  test('returns exactly one page when the table holds exactly one page', async () => {
    const { data } = await readAllMarkRows(fakeMarksClient(1000));
    expect(data).toHaveLength(1000);
  });

  test('returns an empty list when no row is painted', async () => {
    const { data, error } = await readAllMarkRows(fakeMarksClient(0));
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  test('a mark unpainted between two pages does not hide another mark', async () => {
    const client = fakeMarksClient(1500, 1000, (page, table) => {
      if (page === 1) table.splice(0, 1);
    });
    const { data } = await readAllMarkRows(client);
    const keys = new Set((data ?? []).map((r) => r.row_key));
    expect(keys.size).toBe(1500);
    expect(keys.has('so:DOC-01000')).toBe(true);
  });

  test('reports truncated when the table outgrows the page cap', async () => {
    const { data, truncated } = await readAllMarkRows(fakeMarksClient(50_001));
    expect(truncated).toBe(true);
    expect(data).toHaveLength(50_000);
  });

  test('GET answers 500 instead of a cut list when the read is truncated', async () => {
    const reply = await marksReply(await readAllMarkRows(fakeMarksClient(50_001)));
    expect(reply.status).toBe(500);
    expect(reply.body).toEqual({ error: 'too_many_marks' });
  });

  test('GET answers every mark when the read is complete', async () => {
    const reply = await marksReply(await readAllMarkRows(fakeMarksClient(1500)));
    expect(reply.status).toBe(200);
    expect((reply.body as { marks: unknown[] }).marks).toHaveLength(1500);
  });
});
