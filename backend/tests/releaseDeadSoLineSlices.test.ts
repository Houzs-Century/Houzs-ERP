/* #6182 gap (a): a line cancel saves the line, then releases the PO slices that
   name it. When that release failed the route answered 500 for a change that had
   landed, and the slices kept naming a cancelled line. The release is now also
   run by every full allocation sweep (releaseSlicesOfDeadSoLines), so it is
   retried; these pin what it releases and that a re-run is a no-op. */
import { describe, expect, test } from 'vitest';
import { releaseSlicesOfDeadSoLines } from '../src/scm/lib/release-so-po-allocations';

type Row = Record<string, any>;

function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const preds: Array<(r: Row) => boolean> = [];
    let patch: Row | null = null;
    const run = () => {
      const hit = (tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
      if (patch) for (const r of hit) Object.assign(r, patch);
      return { data: hit, error: null };
    };
    const q: any = {
      select: () => q, order: () => q, range: () => q,
      update: (p: Row) => { patch = p; return q; },
      eq: (c: string, v: unknown) => { preds.push((r) => String(r[c]) === String(v)); return q; },
      in: (c: string, vs: unknown[]) => { const s = new Set(vs.map(String)); preds.push((r) => s.has(String(r[c]))); return q; },
      not: (c: string, op: string, v: unknown) => { if (op === 'is' && v === null) preds.push((r) => r[c] != null); return q; },
      then: (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res),
    };
    return q;
  };
  return { from, tables };
}

const world = () => fakeSb({
  purchase_order_item_allocations: [
    { id: 's1', company_id: 1, so_item_id: 'l-cancelled' },
    { id: 's2', company_id: 1, so_item_id: 'l-of-cancelled-so' },
    { id: 's3', company_id: 1, so_item_id: 'l-live' },
    { id: 's4', company_id: 1, so_item_id: 'l-closed' },
    { id: 's5', company_id: 2, so_item_id: 'l-cancelled-co2' },
  ],
  mfg_sales_order_items: [
    { id: 'l-cancelled', company_id: 1, cancelled: true, so: { status: 'CONFIRMED' } },
    { id: 'l-of-cancelled-so', company_id: 1, cancelled: false, so: { status: 'CANCELLED' } },
    { id: 'l-live', company_id: 1, cancelled: false, so: { status: 'CONFIRMED' } },
    { id: 'l-closed', company_id: 1, cancelled: false, so: { status: 'CLOSED' } },
    { id: 'l-cancelled-co2', company_id: 2, cancelled: true, so: { status: 'CONFIRMED' } },
  ],
});

describe('releaseSlicesOfDeadSoLines', () => {
  test('releases slices naming a cancelled line or a cancelled order, in that company only', async () => {
    const sb = world();
    expect(await releaseSlicesOfDeadSoLines(sb, 1)).toBe(2);
    const by = new Map(sb.tables.purchase_order_item_allocations.map((s) => [s.id, s.so_item_id]));
    expect(by.get('s1')).toBeNull();
    expect(by.get('s2')).toBeNull();
    expect(by.get('s3')).toBe('l-live');
    expect(by.get('s4')).toBe('l-closed');
    expect(by.get('s5')).toBe('l-cancelled-co2');
  });

  test('a second run releases nothing', async () => {
    const sb = world();
    await releaseSlicesOfDeadSoLines(sb, 1);
    expect(await releaseSlicesOfDeadSoLines(sb, 1)).toBe(0);
  });
});
