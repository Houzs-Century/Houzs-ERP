import { describe, expect, it } from 'vitest';
import { fakeSb, orTerms } from './fake-postgrest';
import { readSoColumnFunnels, resolveSoColumnFunnels } from './so-list-column-funnels';
import { docFindRegex, parseListCondition } from './list-column-conditions';

const c = { get: (k: string) => (k === 'companyId' ? 1 : undefined) };
const M = '\u0001';
type Row = Record<string, unknown>;

async function matching(rows: Row[], cols: Record<string, string[]>, base: Row[] = []): Promise<string[]> {
  const funnels = readSoColumnFunnels(JSON.stringify(cols), false);
  const read = await resolveSoColumnFunnels(fakeSb({ mfg_sales_orders: base }), c, funnels);
  if (!read.ok) throw new Error('refused');
  const tests = read.ors.map((or) => orTerms(or));
  return rows.filter((r) => tests.every((t) => t.some((f) => f(r)))).map((r) => String(r.doc_no));
}

const ROWS: Row[] = [
  { doc_no: 'HC-SO-2612-001', so_date: '2026-12-01', city: 'Kuala Lumpur' },
  { doc_no: 'HC-SO-2612-005', so_date: '2026-12-05', city: 'Penang' },
  { doc_no: 'HC-SO-2612-030', so_date: '2026-12-09', city: 'Johor Bahru' },
  { doc_no: 'HC-SO-2611-300', so_date: '2026-11-20', city: 'Klang' },
  { doc_no: 'HC-SO-013255', so_date: '2026-08-13', city: 'Ipoh' },
  { doc_no: 'HC-DO-2612-010', so_date: '2026-12-02', city: 'Ipoh' },
];

describe('Sales Order column conditions on the server', () => {
  it('Find matches part of a number, dashes ignored', async () => {
    expect(await matching(ROWS, { doc_no: [`${M}docFind:2612-005`] })).toEqual(['HC-SO-2612-005']);
    expect(await matching(ROWS, { doc_no: [`${M}docFind:13255`] })).toEqual(['HC-SO-013255']);
  });
  it('Find also reaches an order by its AutoCount number', async () => {
    const base = [{ doc_no: 'HC-SO-2612-030', company_id: 1, linked_ac_docno: 'SO-AC-777123' }];
    expect(await matching(ROWS, { doc_no: [`${M}docFind:777123`] }, base)).toEqual(['HC-SO-2612-030']);
  });
  it('Range keeps the same kind and shape between the ends', async () => {
    expect(await matching(ROWS, { doc_no: [`${M}docRange:HC-SO-2612-001..HC-SO-2612-010`] })).toEqual(['HC-SO-2612-001', 'HC-SO-2612-005']);
    expect(await matching(ROWS, { doc_no: [`${M}docRange:HC-SO-2611-000..HC-SO-2612-999`] }))
      .toEqual(['HC-SO-2612-001', 'HC-SO-2612-005', 'HC-SO-2612-030', 'HC-SO-2611-300']);
  });
  it('a date range and a contains run on their columns, ANDed with ticked values', async () => {
    expect(await matching(ROWS, { so_date: [`${M}dateRange:2026-12-01..2026-12-05`] })).toEqual(['HC-SO-2612-001', 'HC-SO-2612-005', 'HC-DO-2612-010']);
    expect(await matching(ROWS, { city: [`${M}textContains:ipo`] })).toEqual(['HC-SO-013255', 'HC-DO-2612-010']);
    expect(await matching(ROWS, { city: [`${M}textContains:ipo`, 'Ipoh'], doc_no: [`${M}docFind:DO`] })).toEqual(['HC-DO-2612-010']);
  });
  it('a condition the server does not take is dropped, never read as no rows', async () => {
    expect(readSoColumnFunnels(JSON.stringify({ amount: [`${M}numRange:1..2`] }), false)).toBeNull();
    expect(parseListCondition(`${M}docRange:HC-SO-1;DROP..`)).toBeNull();
    expect(docFindRegex('so 2612')).toBe('S[^a-zA-Z0-9]*O[^a-zA-Z0-9]*2[^a-zA-Z0-9]*6[^a-zA-Z0-9]*1[^a-zA-Z0-9]*2');
  });
});
