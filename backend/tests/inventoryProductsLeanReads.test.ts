import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { productTotalsHandler } from '../src/scm/routes/inventory';

type R = Record<string, unknown>;

const reads: Array<{ table: string; cols: string; ins: Array<[string, unknown[]]> }> = [];

class FakeQuery {
  private preds: Array<(r: R) => boolean> = [];
  private _range: [number, number] | null = null;
  private read: { table: string; cols: string; ins: Array<[string, unknown[]]> };
  constructor(table: string, private rows: R[]) { this.read = { table, cols: '', ins: [] }; reads.push(this.read); }
  select(cols = '') { this.read.cols = cols; return this; }
  order() { return this; }
  or() { return this; }
  filter() { return this; }
  not() { return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) === String(val)); return this; }
  in(col: string, vals: unknown[]) {
    this.read.ins.push([col, vals]);
    const s = new Set(vals.map(String));
    const [head, field] = col.split('.');
    this.preds.push((r) => s.has(String(field ? (r[head!] as R | null)?.[field] : r[col])));
    return this;
  }
  range(from: number, to: number) { this._range = [from, to]; return this; }
  then(res: (v: { data: unknown[]; error: null }) => unknown, rej?: (e: unknown) => unknown) {
    let out = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this._range) out = out.slice(this._range[0], this._range[1] + 1);
    if (this.read.table === 'v_inventory_product_totals' && this.read.cols !== '*') {
      const keep = this.read.cols.split(',').map((c) => c.trim());
      out = out.map((r) => Object.fromEntries(keep.filter((k) => k in r).map((k) => [k, r[k]])));
    }
    return Promise.resolve({ data: out, error: null as null }).then(res, rej);
  }
}

const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const poLine = (po_number: string, status: string, qty: number) => ({
  item_code: 'MATT-K', qty, received_qty: 0, delivery_date: today, supplier_delivery_date_2: null, supplier_delivery_date_3: null,
  supplier_delivery_date_4: null, warehouse_id: 'wh1',
  po: { po_number, status, expected_at: null, supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null, purchase_location_id: null },
});

const data: Record<string, R[]> = {
  v_inventory_product_totals: [{
    item_code: 'MATT-K', product_name: 'Coolsilk King', category: 'MATTRESS', barcode: '955', total_qty: 4, total_value_sen: 999, company_id: 1,
    size_label: 'K', base_price_sen: 1, price1_sen: 2, branding: 'B', last_movement_at: '2026-01-01',
    main_supplier_code: 'S1', main_supplier_name: 'Supplier', main_supplier_price_sen: 3,
  }],
  purchase_order_items: [poLine('PO-LIVE', 'SUBMITTED', 5), poLine('PO-OLD', 'RECEIVED', 7)],
};

async function getRow(): Promise<R> {
  reads.length = 0;
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, { from: (t: string) => new FakeQuery(t, data[t] ?? []) } as never);
    await next();
  });
  app.get('/', productTotalsHandler as never);
  const res = await app.request('/');
  const body = (await res.json()) as { products: R[] };
  return body.products[0]!;
}

describe('GET /inventory/products reads only the columns it uses (Supabase egress)', () => {
  test('the product row keeps what the Inventory page shows and drops the unread view columns', async () => {
    const row = await getRow();
    expect(row).toMatchObject({ item_code: 'MATT-K', product_name: 'Coolsilk King', category: 'MATTRESS', barcode: '955' });
    for (const gone of ['size_label', 'base_price_sen', 'price1_sen', 'branding', 'last_movement_at', 'main_supplier_code', 'main_supplier_name', 'main_supplier_price_sen']) {
      expect(row).not.toHaveProperty(gone);
    }
  });

  test('incoming PO lines are filtered to live POs in the query, and the figure is unchanged', async () => {
    const row = await getRow();
    const po = reads.find((r) => r.table === 'purchase_order_items');
    expect(po?.ins).toContainEqual(['po.status', ['SUBMITTED', 'PARTIALLY_RECEIVED']]);
    expect(row.incoming_qty).toBe(5);
    expect(row.incoming_pos).toEqual([{ po_number: 'PO-LIVE', eta: today, qty: 5 }]);
  });
});
