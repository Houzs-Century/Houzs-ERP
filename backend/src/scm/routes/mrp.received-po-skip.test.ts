import { describe, expect, test, vi } from 'vitest';

vi.mock('../lib/so-deliverable-remaining', () => ({
  soDeliveredCounts: async () => { throw new Error('the batched delivered path ran'); },
}));

import { computeMrp, mrpLineCoverage } from './mrp';
import { NO_BUFFERS } from '../lib/lead-time';
import { parsePgrestInList } from '../lib/pgrest-in-list';

type Row = Record<string, unknown>;

function fakeSb(tables: Record<string, Row[]>, honourNot: boolean, poStatusSkips: string[][]) {
  class Q {
    rows: Row[];
    private window: [number, number] | null = null;
    constructor(rows: Row[]) { this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => vals.includes(r[col])); return this; }
    filter(col: string, _op: string, val: string) { return this.in(col, parsePgrestInList(val)); }
    not(col: string, op: string, val: string) {
      if (col !== 'po.status' || op !== 'in') return this;
      const skip = parsePgrestInList(val);
      poStatusSkips.push(skip);
      if (honourNot) this.rows = this.rows.filter((r) => !skip.includes(String((r.po as Row | undefined)?.status)));
      return this;
    }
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

const so = (delivery: string): Row => ({
  debtor_name: 'x', status: 'READY_TO_SHIP', so_date: '2026-11-01', customer_delivery_date: delivery,
  processing_date: '2026-11-02', customer_state: null,
});
const sofaVariants = { fabricCode: 'EZ-003', seatHeight: '28', legHeight: '6"' };
const sofaVkey = 'fabriccode=ez-003|seatheight=28|legheight=6"';

const demand: Row[] = [
  { id: 'SO-1:1', doc_no: 'SO-1', item_code: 'MATT-A', description: 'MATT A', item_group: 'mattress', variants: null, qty: 3,
    warehouse_id: 'KL', line_delivery_date: '2026-12-20', line_no: 1, created_at: '2026-11-01T00:00:00Z',
    cancelled: false, allocated_batch_no: null, do_lines: [], so: so('2026-12-20') },
  { id: 'SO-2:1', doc_no: 'SO-2', item_code: 'XAMMAR-2A(LHF)', description: 'XAMMAR 2A(LHF)', item_group: 'sofa', variants: sofaVariants, qty: 2,
    warehouse_id: 'KL', line_delivery_date: '2026-12-22', line_no: 1, created_at: '2026-11-01T00:00:00Z',
    cancelled: false, allocated_batch_no: null, do_lines: [], so: so('2026-12-22') },
];

const po = (poNumber: string, status: string): Row => ({
  po_number: poNumber, status, expected_at: '2026-12-15', supplier_delivery_date_2: null, supplier_delivery_date_3: null,
  supplier_delivery_date_4: null, purchase_location_id: 'KL', supplier_id: 'sup-1',
});

const poLines: Row[] = [
  { item_code: 'MATT-A', item_group: 'mattress', variants: null, qty: 2, received_qty: 0, delivery_date: '2026-12-15',
    warehouse_id: 'KL', so_item_id: 'SO-1:1', po: po('PO-OPEN', 'SUBMITTED') },
  { item_code: 'MATT-A', item_group: 'mattress', variants: null, qty: 5, received_qty: 5, delivery_date: '2026-10-01',
    warehouse_id: 'KL', so_item_id: 'SO-1:1', po: po('PO-DONE-1', 'RECEIVED') },
  { item_code: 'XAMMAR-2A(LHF)', item_group: 'sofa', variants: sofaVariants, qty: 1, received_qty: 0, delivery_date: '2026-12-18',
    warehouse_id: 'KL', so_item_id: 'SO-2:1', po: po('PO-SOFA-OPEN', 'PARTIALLY_RECEIVED') },
  { item_code: 'XAMMAR-2A(LHF)', item_group: 'sofa', variants: sofaVariants, qty: 1, received_qty: 1, delivery_date: '2026-10-01',
    warehouse_id: 'KL', so_item_id: 'SO-2:1', po: po('PO-SOFA-OPEN', 'PARTIALLY_RECEIVED') },
  { item_code: 'XAMMAR-2A(LHF)', item_group: 'sofa', variants: sofaVariants, qty: 2, received_qty: 2, delivery_date: '2026-10-01',
    warehouse_id: 'KL', so_item_id: 'SO-2:1', po: po('PO-DONE-2', 'RECEIVED') },
];

const tables = (companyId: number): Record<string, Row[]> => Object.fromEntries(Object.entries({
  mfg_sales_order_items: demand,
  purchase_order_items: poLines,
  inventory_balances: [{ item_code: 'MATT-A', warehouse_id: 'KL', variant_key: '', qty: 1 }],
  v_inventory_lots_open: [{ warehouse_id: 'KL', item_code: 'XAMMAR-2A(LHF)', variant_key: sofaVkey, batch_no: 'PO-DONE-2', qty_remaining: 1, received_at: '2026-10-02T00:00:00Z' }],
  warehouses: [{ id: 'KL', code: 'KL', name: 'KL', is_active: true }],
}).map(([t, rows]) => [t, rows.map((r) => ({ ...r, company_id: companyId }))]));

const run = (companyId: number, honourNot: boolean, skips: string[][] = []) => computeMrp(
  fakeSb(tables(companyId), honourNot, skips) as unknown as Parameters<typeof computeMrp>[0],
  { catFilter: null, whFilter: null, includeUndated: true, companyId, leadBuffers: NO_BUFFERS },
);

describe('computeMrp — skipping fully RECEIVED purchase orders in the PO read changes no number', () => {
  test('the PO read asks PostgREST to skip RECEIVED next to DRAFT and CANCELLED', async () => {
    const skips: string[][] = [];
    await run(1, true, skips);
    expect(skips).toEqual([['CANCELLED', 'DRAFT', 'RECEIVED']]);
  });

  test.each([1, 2])('company %i: the result and the SO coverage are identical with and without the RECEIVED rows', async (companyId) => {
    const before = await run(companyId, false);
    const after = await run(companyId, true);

    expect({ ...after, asOf: null }).toEqual({ ...before, asOf: null });
    expect(after.sofaSets.length).toBeGreaterThan(0);
    expect([...mrpLineCoverage(after)]).toEqual([...mrpLineCoverage(before)]);
    expect(mrpLineCoverage(after).get('SO-1:1')).toEqual(expect.objectContaining({ po: 'PO-OPEN' }));
  });
});
