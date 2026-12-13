// The batch read behind 2990's commission report (owner 2026-12-10 「加载很慢」):
// one read for many orders, with the company scope, sales scope and finance
// gate of GET /mfg-sales-orders/:docNo/items.
import { describe, expect, it } from 'vitest';
import { parseDocNos, readSoLinesBatch, SO_LINES_BATCH_MAX, type SoLinesBatchDeps } from './so-lines-batch';

type Row = Record<string, unknown>;

const HEADS: Row[] = [
  { doc_no: 'SO-1', salesperson_id: 'staff-a', access_staff_ids: ['staff-a'], open_to_all: false, company_id: 2 },
  { doc_no: 'SO-2', salesperson_id: 'staff-b', access_staff_ids: ['staff-b'], open_to_all: false, company_id: 2 },
  { doc_no: 'SO-3', salesperson_id: 'staff-b', access_staff_ids: ['staff-b'], open_to_all: true, company_id: 2 },
  { doc_no: 'SO-9', salesperson_id: 'staff-a', access_staff_ids: ['staff-a'], open_to_all: false, company_id: 1 },
];
const ITEMS: Row[] = [
  { id: 'i1', doc_no: 'SO-1', item_code: 'SOFA-1', line_cost_sen: 900, company_id: 2 },
  { id: 'i2', doc_no: 'SO-1', item_code: 'SOFA-2', line_cost_sen: 800, company_id: 2 },
  { id: 'i3', doc_no: 'SO-2', item_code: 'BED-1', line_cost_sen: 700, company_id: 2 },
  { id: 'i9', doc_no: 'SO-9', item_code: 'OTHER', line_cost_sen: 100, company_id: 1 },
];

const fakePostgrest = (failTable: string | null) => {
  const asked: Array<{ table: string; filters: string[] }> = [];
  const tables: Record<string, Row[]> = { mfg_sales_orders: HEADS, mfg_sales_order_items: ITEMS };
  const from = (table: string) => {
    const filters: string[] = [];
    asked.push({ table, filters });
    const preds: Array<(r: Row) => boolean> = [];
    let range: [number, number] = [0, 999];
    const q = {
      select: () => q,
      in: (col: string, vals: string[]) => { filters.push(`in:${col}`); preds.push((r) => vals.includes(String(r[col]))); return q; },
      eq: (col: string, v: unknown) => { filters.push(`eq:${col}=${String(v)}`); preds.push((r) => r[col] === v); return q; },
      order: () => q,
      range: (a: number, b: number) => { range = [a, b]; return q; },
      then: (resolve: (v: { data: Row[] | null; error: { message: string } | null }) => void) => {
        if (table === failTable) return resolve({ data: null, error: { message: 'boom' } });
        const rows = (tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
        return resolve({ data: rows.slice(range[0], range[1] + 1).map((r) => ({ ...r })), error: null });
      },
    };
    return q;
  };
  return { sb: { from }, asked };
};

const depsFor = (scope: string[] | null, failTable: string | null = null) => {
  const db = fakePostgrest(failTable);
  const gated: Row[][] = [];
  const deps: SoLinesBatchDeps = {
    sb: db.sb,
    inCompany: (q) => q.eq('company_id', 2),
    scopeIds: async () => scope,
    gate: (items) => { gated.push(items); for (const it of items) delete it.line_cost_sen; },
  };
  return { deps, asked: db.asked, gated };
};

describe('readSoLinesBatch', () => {
  it('answers every readable order in one read, keyed by doc number, an order with no lines included', async () => {
    const { deps } = depsFor(null);
    const r = await readSoLinesBatch(deps, ['SO-1', 'SO-2', 'SO-3'], 'id, doc_no, item_code');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.lines).sort()).toEqual(['SO-1', 'SO-2', 'SO-3']);
    expect(r.lines['SO-1'].map((l) => l.item_code)).toEqual(['SOFA-1', 'SOFA-2']);
    expect(r.lines['SO-3']).toEqual([]);
  });

  it('puts the company predicate on both reads, so another company\'s order is not in the answer', async () => {
    const { deps, asked } = depsFor(null);
    const r = await readSoLinesBatch(deps, ['SO-1', 'SO-9'], 'id, doc_no, item_code');
    expect(asked.map((a) => a.table)).toEqual(['mfg_sales_orders', 'mfg_sales_order_items']);
    for (const a of asked) expect(a.filters).toContain('eq:company_id=2');
    expect(r.ok && Object.keys(r.lines)).toEqual(['SO-1']);
  });

  it('leaves out an order outside a scoped caller\'s sales, keeping one open to all', async () => {
    const { deps } = depsFor(['staff-a']);
    const r = await readSoLinesBatch(deps, ['SO-1', 'SO-2', 'SO-3'], 'id, doc_no, item_code');
    expect(r.ok && Object.keys(r.lines).sort()).toEqual(['SO-1', 'SO-3']);
  });

  it('passes every line through the finance gate', async () => {
    const { deps, gated } = depsFor(null);
    const r = await readSoLinesBatch(deps, ['SO-1', 'SO-2'], 'id, doc_no, item_code, line_cost_sen');
    expect(gated).toHaveLength(1);
    expect(gated[0]).toHaveLength(3);
    expect(r.ok && r.lines['SO-1'][0]).not.toHaveProperty('line_cost_sen');
  });

  it('refuses no doc numbers and more than the cap, and reports a failed read', async () => {
    const { deps } = depsFor(null);
    expect(await readSoLinesBatch(deps, [], 'id')).toMatchObject({ ok: false, status: 400 });
    const tooMany = Array.from({ length: SO_LINES_BATCH_MAX + 1 }, (_, i) => `SO-${i}`);
    expect(await readSoLinesBatch(deps, tooMany, 'id')).toMatchObject({ ok: false, status: 400 });
    const failing = depsFor(null, 'mfg_sales_order_items').deps;
    expect(await readSoLinesBatch(failing, ['SO-1'], 'id')).toMatchObject({ ok: false, status: 500 });
  });
});

describe('parseDocNos', () => {
  it('splits, trims and de-duplicates', () => {
    expect(parseDocNos(' SO-1,SO-2,,SO-1 ')).toEqual(['SO-1', 'SO-2']);
    expect(parseDocNos(undefined)).toEqual([]);
  });
});
