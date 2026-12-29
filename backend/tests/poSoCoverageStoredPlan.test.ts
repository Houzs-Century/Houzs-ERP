import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { makeFakePostgrest, type Relationship, type Row } from './fakePostgrest';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));

const { poSoCoverage } = await import('../src/scm/routes/po-so-coverage');
const { forgetLiveMrp } = await import('../src/scm/lib/live-mrp-memo');
const { forgetListMrpSnapshotBodies } = await import('../src/scm/lib/list-mrp-source');

const RELATIONSHIPS: Relationship[] = [
  { child: 'mfg_sales_order_items', childCol: 'doc_no', parent: 'mfg_sales_orders', parentCol: 'doc_no' },
  { child: 'purchase_order_items', childCol: 'purchase_order_id', parent: 'purchase_orders', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'delivery_order_id', parent: 'delivery_orders', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'so_item_id', parent: 'mfg_sales_order_items', parentCol: 'id' },
  { child: 'delivery_return_items', childCol: 'delivery_return_id', parent: 'delivery_returns', parentCol: 'id' },
  { child: 'supplier_material_bindings', childCol: 'supplier_id', parent: 'suppliers', parentCol: 'id' },
];
const SKU = 'MT-200';
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

const tables = (saved: { po: string; grn: string }): Record<string, Row[]> => ({
  purchase_orders: [{ id: 'po-1', po_number: 'HC-PO-1', notes: null, status: 'SUBMITTED', updated_at: saved.po, company_id: 1 }],
  grns: [{ id: 'grn-1', purchase_order_id: 'po-1', updated_at: saved.grn, company_id: 1 }],
  purchase_invoices: [{ id: 'pi-1', grn_id: 'grn-1', company_id: 1 }],
  purchase_order_items: [{
    id: 'poi-1', purchase_order_id: 'po-1', item_code: SKU, item_group: 'mattress', so_item_id: null, variants: {},
    qty: 3, received_qty: 0, delivery_date: null, supplier_delivery_date_2: null, supplier_delivery_date_3: null,
    supplier_delivery_date_4: null, warehouse_id: 'W1', company_id: 1,
  }],
  mfg_sales_orders: [],
  mfg_sales_order_items: [],
  mrp_list_snapshots: [{
    company_id: 1,
    computed_at: minutesAgo(10),
    result: {
      sofaSets: [],
      skus: [{
        itemCode: SKU, variantLabel: null, warehouseName: 'Main',
        lines: [{ source: 'po', poNumber: 'HC-PO-1', soItemId: 'si-1', soDocNo: 'SO-STORED-PLAN', deliveryDate: '2026-12-31', debtorName: 'Acme', qty: 3 }],
      }],
    },
  }],
});

const open = async (path: string, saved: { po: string; grn: string }) => {
  const db = makeFakePostgrest(tables(saved), RELATIONSHIPS);
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use('*', async (c, next) => {
    c.set('supabase', { from: (t: string) => db.from(t) });
    c.set('companyId', 1);
    c.set('allowedCompanyIds', [1]);
    await next();
  });
  app.route('/', poSoCoverage as unknown as Hono<{ Variables: Record<string, unknown> }>);
  const res = await app.request(path, {}, { DB: { prepare: () => { throw new Error('no D1 in this harness'); } } });
  const body: { origins: Array<{ assignments: Array<{ soDocNo: string }> }> } = await res.json();
  return {
    status: res.status,
    orders: body.origins.flatMap((o) => o.assignments.map((a) => a.soDocNo)),
    plannedLive: (db.reads.get('inventory_balances') ?? 0) > 0,
  };
};

describe('GET /po-so-coverage/:type/:id reads the stored plan', () => {
  beforeEach(() => { forgetLiveMrp(); forgetListMrpSnapshotBodies(); });

  test.each(['/po/po-1', '/grn/grn-1', '/pi/pi-1'])('%s: not saved since the plan was stored, so nothing is planned again', async (path) => {
    expect(await open(path, { po: minutesAgo(60), grn: minutesAgo(30) })).toEqual({ status: 200, orders: ['SO-STORED-PLAN'], plannedLive: false });
  });

  test('a PO saved after the plan was stored is planned live', async () => {
    expect(await open('/po/po-1', { po: minutesAgo(2), grn: minutesAgo(30) })).toEqual({ status: 200, orders: [], plannedLive: true });
  });

  test('a goods receipt saved after the plan was stored is planned live', async () => {
    expect((await open('/grn/grn-1', { po: minutesAgo(60), grn: minutesAgo(2) })).plannedLive).toBe(true);
  });
});
