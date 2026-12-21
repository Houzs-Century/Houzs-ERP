import { describe, expect, test } from 'vitest';
import { readAllMarkRows } from '../src/scm/routes/delivery-planning-row-marks';

// PostgREST answers at most one page (db-max-rows, 1,000) per request and
// truncates silently, so a single select() drops every mark past the first page.
function fakeMarksClient(rowCount: number, pageCap = 1000) {
  const rows = Array.from({ length: rowCount }, (_, i) => ({
    row_key: `so:DOC-${String(i).padStart(5, '0')}`,
    colour: 'red',
  }));
  const sorted = [...rows].sort((a, b) => (a.row_key < b.row_key ? -1 : 1));
  const capped = (lo: number, hi: number) => {
    const end = Math.min(hi, lo + pageCap - 1, sorted.length - 1);
    return { data: lo > end ? [] : sorted.slice(lo, end + 1), error: null };
  };
  return {
    from: () => ({
      select: () => {
        const query = {
          order: () => ({ range: async (lo: number, hi: number) => capped(lo, hi) }),
          then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
            Promise.resolve(capped(0, pageCap - 1)).then(resolve, reject),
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
});
