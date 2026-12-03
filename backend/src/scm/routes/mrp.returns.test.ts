import { describe, expect, test, vi } from 'vitest';

/* Delivered rides MRP's demand read as embedded DO lines (lib/mrp-delivered.ts,
   HC-0002); the batched soDeliveredCounts path is only the fallback, so it
   must not run here. */
vi.mock('../lib/so-deliverable-remaining', () => ({
  soDeliveredCounts: async () => { throw new Error('the batched delivered path ran'); },
}));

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

const sofaLine = (docNo: string, delivery: string, doLines: Row[] = []): Row => ({
  id: `${docNo}:1`, doc_no: docNo, item_code: 'XAMMAR-2A(LHF)', description: 'XAMMAR 2A(LHF)',
  item_group: 'sofa', variants: { fabricCode: 'EZ-003', seatHeight: '28', legHeight: '6"' }, qty: 1,
  warehouse_id: 'KL', line_delivery_date: delivery, line_no: 1, created_at: '2026-06-11T00:00:00Z',
  cancelled: false, allocated_batch_no: null, do_lines: doLines,
  so: { debtor_name: 'x', status: 'READY_TO_SHIP', so_date: '2026-06-11', customer_delivery_date: delivery, processing_date: '2026-06-17', customer_state: null },
});

const shipped = [{ qty: 1, delivery_order: { status: 'DELIVERED' } }];
const withCompany = (tables: Record<string, Row[]>, companyId: number | null): Record<string, Row[]> =>
  companyId == null ? tables : Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.map((r) => ({ ...r, company_id: companyId }))]));
const run = (returnStatus: string, companyId: number | null) => computeMrp(fakeSb(withCompany({
  mfg_sales_order_items: [sofaLine('2990-SO-2606-001', '2026-07-19', shipped), sofaLine('2990-SO-2611-001', '2026-12-01')],
  delivery_order_items: [{ id: 'dl-1', so_item_id: '2990-SO-2606-001:1', delivery_order_id: 'do-1' }],
  delivery_orders: [{ id: 'do-1', status: 'DELIVERED' }],
  delivery_return_items: [{ do_item_id: 'dl-1', qty_returned: 1, delivery_return_id: 'dr-1' }],
  delivery_returns: [{ id: 'dr-1', status: returnStatus }],
  v_inventory_lots_open: [{
    warehouse_id: 'KL', item_code: 'XAMMAR-2A(LHF)', variant_key: 'fabriccode=ez-003|seatheight=28|legheight=6"',
    batch_no: '2990-PO-2606-010', qty_remaining: 1, received_at: '2026-10-19T08:50:58Z',
  }],
}, companyId)) as unknown as Parameters<typeof computeMrp>[0], { catFilter: null, whFilter: null, includeUndated: true, companyId, leadBuffers: NO_BUFFERS });

/* Owner rulings 2026-12-01 / 2026-12-03 (2A): for Houzs (company 1) a delivery
   return keeps the order open to be delivered again, so MRP demand is
   ordered - delivered + returned. 2990 keeps ordered - delivered (2990-0011,
   owner 2026-12-03: 2990 stays as it was). */
describe('computeMrp — a returned unit is demand again (Houzs only)', () => {
  test('company 1: a posted return puts the returned qty back on MRP', async () => {
    const res = await run('POSTED', 1);

    const back = res.sofaSets.find((s) => s.soDocNo === '2990-SO-2606-001');
    expect(back?.qty).toBe(1);
    expect(res.sofaSets.map((s) => s.soDocNo).sort()).toEqual(['2990-SO-2606-001', '2990-SO-2611-001']);
  });

  test('company 1: a cancelled return does not', async () => {
    const res = await run('CANCELLED', 1);

    expect(res.sofaSets.map((s) => s.soDocNo)).toEqual(['2990-SO-2611-001']);
  });

  test('company 2: a posted return is not demand again', async () => {
    const res = await run('POSTED', 2);

    expect(res.sofaSets.map((s) => s.soDocNo)).toEqual(['2990-SO-2611-001']);
  });
});
