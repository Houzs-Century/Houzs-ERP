import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { makeFakePostgrest, type Relationship, type Row } from './fakePostgrest';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));

const { deliveryOrdersMfg } = await import('../src/scm/routes/delivery-orders-mfg');
const { forgetLiveMrp } = await import('../src/scm/lib/live-mrp-memo');

const RELATIONSHIPS: Relationship[] = [
  { child: 'mfg_sales_order_items', childCol: 'doc_no', parent: 'mfg_sales_orders', parentCol: 'doc_no' },
  { child: 'purchase_order_items', childCol: 'purchase_order_id', parent: 'purchase_orders', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'delivery_order_id', parent: 'delivery_orders', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'so_item_id', parent: 'mfg_sales_order_items', parentCol: 'id' },
  { child: 'delivery_return_items', childCol: 'delivery_return_id', parent: 'delivery_returns', parentCol: 'id' },
  { child: 'supplier_material_bindings', childCol: 'supplier_id', parent: 'suppliers', parentCol: 'id' },
  { child: 'purchase_consignment_order_items', childCol: 'purchase_consignment_order_id', parent: 'purchase_consignment_orders', parentCol: 'id' },
];

const tables = (soItem: string | null): Record<string, Row[]> => ({
  delivery_orders: [{ id: 'do-1', do_number: 'DO-1', so_doc_no: 'SO-1', status: 'DRAFT', warehouse_id: 'W1', company_id: 1 }],
  delivery_order_items: [{ id: 'dl-1', delivery_order_id: 'do-1', so_item_id: soItem, item_code: 'AC-1', item_group: 'accessory', variants: {}, qty: 1, line_no: 1, company_id: 1 }],
  mfg_sales_orders: [{ id: 'h-1', doc_no: 'SO-1', status: 'CONFIRMED', processing_date: '2026-12-01', customer_delivery_date: '2026-12-30', company_id: 1 }],
  mfg_sales_order_items: [{ id: 'si-1', doc_no: 'SO-1', item_code: 'AC-1', item_group: 'accessory', variants: {}, qty: 1, warehouse_id: 'W1', stock_status: 'READY', stock_qty_ready: 1, allocated_batch_no: null, cancelled: false, company_id: 1 }],
  mfg_products: [{ id: 'p-1', code: 'AC-1', name: 'Pillow', category: 'ACCESSORY', company_id: 1 }],
  warehouses: [{ id: 'W1', code: 'KL', name: 'KL', is_active: true, company_id: 1 }],
  inventory_balances: [{ item_code: 'AC-1', warehouse_id: 'W1', variant_key: '', qty: 1, company_id: 1 }],
  inventory_lots: [{ id: 'lot-1', item_code: 'AC-1', warehouse_id: 'W1', variant_key: '', qty_remaining: 1, batch_no: 'HC-PO-000001', source_doc_type: 'GRN', source_doc_id: 'g-1', source_doc_no: 'GRN-1', received_at: '2026-12-01T00:00:00Z', company_id: 1 }],
  warehouse_racks: [{ id: 'r-1', rack: 'A-01', warehouse_id: 'W1', company_id: 1 }],
  warehouse_rack_items: [{ id: 'ri-1', rack_id: 'r-1', item_code: 'AC-1', variant_key: '', source_grn_id: 'g-1', source_doc_no: 'GRN-1', notes: null, stocked_in_date: '2026-12-01', company_id: 1 }],
  mrp_list_snapshots: [{ company_id: 1, computed_at: new Date().toISOString(), result: { skus: [], sofaSets: [] } }],
});

const world = (soItem: string | null, opts: { companyId: number; failOn: string | null }) => {
  const db = makeFakePostgrest(tables(soItem), RELATIONSHIPS);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a query builder whose every read fails
  const failing: any = new Proxy(() => undefined, { get: (_t, p) => (p === 'then' ? (ok: (v: unknown) => unknown) => ok({ data: null, error: { message: 'down' } }) : () => failing) });
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use('*', async (c, next) => {
    c.set('supabase', { from: (t: string) => (t === opts.failOn ? failing : db.from(t)) });
    c.set('companyId', opts.companyId);
    c.set('allowedCompanyIds', [opts.companyId]);
    c.set('houzsUser', { id: 1, permissions: ['*'], permissions_set: new Set(['*']) });
    await next();
  });
  app.route('/', deliveryOrdersMfg as unknown as Hono<{ Variables: Record<string, unknown> }>);
  const env = { DB: { prepare: () => { throw new Error('no D1 in this harness'); } } };
  return {
    db,
    mrpRuns: () => db.reads.get('inventory_balances') ?? 0,
    get: async (path: string) => {
      const res = await app.request(path, {}, env);
      return { status: res.status, body: await res.json() as Record<string, unknown> };
    },
  };
};
const OK = { companyId: 1, failOn: null };
const FIELDS = ['source_pos', 'source_adj', 'racks', 'rack_suggested', 'source_chains', 'source_state'] as const;
const fieldsOf = (row: Record<string, unknown>) => Object.fromEntries(FIELDS.map((k) => [k, row[k]]));

beforeEach(() => forgetLiveMrp());

describe('GET /delivery-orders-mfg/:id?sources=later', () => {
  test('answers the order without running the plan, and says its sources are still to come', async () => {
    const w = world('si-1', OK);
    const { status, body } = await w.get('/do-1?sources=later');
    expect(status).toBe(200);
    expect(body.sources_pending).toBe(true);
    expect((body.items as Row[]).map((i) => i.id)).toEqual(['dl-1']);
    expect(w.mrpRuns()).toBe(0);
  });

  test('a line the plan has nothing to say about leaves nothing to come', async () => {
    const w = world(null, OK);
    expect((await w.get('/do-1?sources=later')).body.sources_pending).toBe(false);
    expect(w.mrpRuns()).toBe(0);
  });
});

describe('a service line', () => {
  test('never asks for the plan, which leaves service lines out', async () => {
    const w = world('si-1', OK);
    for (const t of ['delivery_order_items', 'mfg_sales_order_items']) Object.assign(w.db.tables[t]![0]!, { item_group: 'service', item_code: 'SVC-1' });
    expect((await w.get('/do-1?sources=later')).body.sources_pending).toBe(false);
    expect((await w.get('/do-1/sources')).status).toBe(200);
    expect(w.mrpRuns()).toBe(0);
  });
});

describe('GET /delivery-orders-mfg/:id/sources', () => {
  test('gives the PO and rack the whole answer gives', async () => {
    const w = world('si-1', OK);
    const whole = (await w.get('/do-1')).body;
    const { sources } = (await w.get('/do-1/sources')).body as { sources: Row[] };
    expect(whole.sources_pending).toBe(false);
    expect(sources.map(fieldsOf)).toEqual((whole.items as Row[]).map(fieldsOf));
    expect(sources[0]).toMatchObject({ id: 'dl-1', source_pos: ['HC-PO-000001'], racks: ['A-01'] });
  });

  test('plans again on every read, and never from the stored plan', async () => {
    const w = world('si-1', OK);
    await w.get('/do-1/sources');
    await w.get('/do-1/sources');
    expect(w.mrpRuns()).toBe(2);
    expect(w.db.reads.get('mrp_list_snapshots') ?? 0).toBe(0);
  });

  test('shows the stock as it is now: goods gone since the last read are no longer named', async () => {
    const w = world('si-1', OK);
    await w.get('/do-1/sources');
    w.db.tables.inventory_balances![0]!.qty = 0;
    w.db.tables.inventory_lots![0]!.qty_remaining = 0;
    const { sources } = (await w.get('/do-1/sources')).body as { sources: Row[] };
    expect(sources[0]!.source_pos).toEqual([]);
  });

  test('a plan that fails is an error, not an empty source', async () => {
    expect((await world('si-1', { companyId: 1, failOn: 'inventory_balances' }).get('/do-1/sources')).status).toBe(500);
  });

  test("another company's order is not found", async () => {
    expect((await world('si-1', { companyId: 2, failOn: null }).get('/do-1/sources')).status).toBe(404);
  });
});
