import { describe, expect, test } from 'vitest';
import { computeMrp } from './mrp';
import { NO_BUFFERS } from '../lib/lead-time';
import { parsePgrestInList } from '../lib/pgrest-in-list';

type Row = Record<string, unknown>;

function fakeSb(tables: Record<string, Row[]>) {
  class Q {
    rows: Row[];
    private window: [number, number] | null = null;
    constructor(rows: Row[]) { this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => vals.includes(r[col])); return this; }
    filter(col: string, _op: string, val: string) { return this.in(col, parsePgrestInList(val)); }
    not() { return this; }
    is(col: string, val: unknown) { this.rows = this.rows.filter((r) => (r[col] ?? null) === val); return this; }
    gt(col: string, val: number) { this.rows = this.rows.filter((r) => Number(r[col] ?? 0) > val); return this; }
    order() { return this; }
    range(from: number, to: number) { this.window = [from, to]; return this; }
    then<T>(onF: (v: { data: Row[]; error: null }) => T, onR?: (e: unknown) => T) {
      const data = this.window ? this.rows.slice(this.window[0], this.window[1] + 1) : this.rows;
      return Promise.resolve({ data, error: null as null }).then(onF, onR);
    }
  }
  return { from: (table: string) => new Q(tables[table] ?? []) };
}

import { todayMyt } from '../lib/my-time';

const lineOf = (id: string, docNo: string, delivery: string): Row => ({
  id, doc_no: docNo, item_code: 'CODY-(K)', description: 'CODY BEDFRAME 6FT', item_group: 'bedframe', qty: 1,
  variants: { fabricCode: 'BF-01', gap: '12"', divanHeight: '8"', legHeight: '2"', totalHeight: '22"' },
  warehouse_id: 'KL', line_delivery_date: null, line_no: 1, created_at: '2026-08-31T00:00:00Z', cancelled: false, allocated_batch_no: null,
  so: { debtor_name: docNo, status: 'CONFIRMED', so_date: '2026-08-31', customer_delivery_date: delivery, amended_delivery_date: delivery, processing_date: '2026-09-13', customer_state: null },
});

const run = (draftLineIds: string[]) => computeMrp(fakeSb(Object.fromEntries(Object.entries({
  mfg_sales_order_items: [lineOf('si-a', 'SO-A', todayMyt(1)), lineOf('si-b', 'SO-B', '2099-01-01')],
  warehouses: [{ id: 'KL', code: 'KL WAREHOUSE', name: 'KL', is_active: true }],
  mfg_products: [{ id: 'p1', code: 'CODY-(K)', name: 'CODY BEDFRAME 6FT', category: 'BEDFRAME' }],
  inventory_balances: [{ item_code: 'CODY-(K)', warehouse_id: 'KL', variant_key: 'fabriccode=bf-01|gap=12"|divanheight=8"|legheight=2"|totalheight=22"', qty: 1 }],
  delivery_orders: draftLineIds.length > 0 ? [{ id: 'do-draft', status: 'DRAFT' }] : [],
  delivery_order_items: draftLineIds.map((id, i) => ({ id: 'doi-' + String(i), delivery_order_id: 'do-draft', so_item_id: id })),
}).map(([t, rows]) => [t, rows.map((r) => ({ company_id: 2, ...r }))]))) as unknown as Parameters<typeof computeMrp>[0],
{ catFilter: null, whFilter: null, includeUndated: true, companyId: 2, leadBuffers: NO_BUFFERS });

const shortOf = (res: Awaited<ReturnType<typeof computeMrp>>, docNo: string): number =>
  res.skus.flatMap((s) => s.lines).find((l) => l.soDocNo === docNo)?.shortageQty ?? -1;

describe('computeMrp — a draft DO holds its goods first (owner 2026-12-10, option A)', () => {
  test('the last unit covers the line on a draft DO, even with the later date; the other SO is short', async () => {
    const res = await run(['si-b']);
    expect(shortOf(res, 'SO-B')).toBe(0);
    expect(shortOf(res, 'SO-A')).toBe(1);
  });

  test('CONTROL — with no draft DO the delivery date within 5 days wins', async () => {
    const res = await run([]);
    expect(shortOf(res, 'SO-A')).toBe(0);
    expect(shortOf(res, 'SO-B')).toBe(1);
  });
});
