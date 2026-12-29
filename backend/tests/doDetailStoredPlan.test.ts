import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { makeFakePostgrest, type Relationship, type Row } from './fakePostgrest';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));

const { deliveryOrdersMfg } = await import('../src/scm/routes/delivery-orders-mfg');
const { doDetailMrp } = await import('../src/scm/lib/do-detail-plan');
const { forgetLiveMrp } = await import('../src/scm/lib/live-mrp-memo');
const { forgetListMrpSnapshotBodies } = await import('../src/scm/lib/list-mrp-source');

const RELATIONSHIPS: Relationship[] = [
  { child: 'mfg_sales_order_items', childCol: 'doc_no', parent: 'mfg_sales_orders', parentCol: 'doc_no' },
  { child: 'purchase_order_items', childCol: 'purchase_order_id', parent: 'purchase_orders', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'delivery_order_id', parent: 'delivery_orders', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'so_item_id', parent: 'mfg_sales_order_items', parentCol: 'id' },
  { child: 'delivery_return_items', childCol: 'delivery_return_id', parent: 'delivery_returns', parentCol: 'id' },
  { child: 'supplier_material_bindings', childCol: 'supplier_id', parent: 'suppliers', parentCol: 'id' },
  { child: 'purchase_consignment_order_items', childCol: 'purchase_consignment_order_id', parent: 'purchase_consignment_orders', parentCol: 'id' },
];
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
type Saved = { do: string; so: string; otherSo: string; plan: string };
const QUIET: Saved = { do: minutesAgo(60), so: minutesAgo(90), otherSo: minutesAgo(90), plan: minutesAgo(10) };

const tables = (saved: Saved): Record<string, Row[]> => ({
  delivery_orders: [{ id: 'do-1', do_number: 'DO-1', so_doc_no: 'SO-1', status: 'DRAFT', warehouse_id: 'W1', updated_at: saved.do, company_id: 1 }],
  delivery_order_items: ['1', '2'].map((n) => ({
    id: `dl-${n}`, delivery_order_id: 'do-1', so_item_id: `si-${n}`, item_code: 'MT-200', item_group: 'mattress', variants: {}, qty: 1, line_no: Number(n), company_id: 1,
  })),
  mfg_sales_orders: [
    { id: 'h-1', doc_no: 'SO-1', status: 'CONFIRMED', updated_at: saved.so, company_id: 1 },
    { id: 'h-2', doc_no: 'SO-2', status: 'CONFIRMED', updated_at: saved.otherSo, company_id: 1 },
  ],
  mfg_sales_order_items: ['1', '2'].map((n) => ({
    id: `si-${n}`, doc_no: `SO-${n}`, item_code: 'MT-200', item_group: 'mattress', variants: {}, qty: 1, stock_status: 'READY', allocated_batch_no: null, cancelled: false, company_id: 1,
  })),
  mrp_list_snapshots: [{ company_id: 1, computed_at: saved.plan, result: { skus: [], sofaSets: [], storedPlan: true } }],
});

const world = (saved: Saved) => {
  const db = makeFakePostgrest(tables(saved), RELATIONSHIPS);
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use('*', async (c, next) => {
    c.set('supabase', { from: (t: string) => db.from(t) });
    c.set('companyId', 1);
    c.set('allowedCompanyIds', [1]);
    c.set('houzsUser', { id: 1, permissions: ['*'], permissions_set: new Set(['*']) });
    await next();
  });
  return { db, app, plannedLive: () => (db.reads.get('inventory_balances') ?? 0) > 0 };
};
const ENV = { DB: { prepare: () => { throw new Error('no D1 in this harness'); } } };

const open = async (saved: Saved) => {
  const { app, db, plannedLive } = world(saved);
  app.route('/', deliveryOrdersMfg as unknown as Hono<{ Variables: Record<string, unknown> }>);
  const res = await app.request('/do-1', {}, ENV);
  return { status: res.status, plannedLive: plannedLive(), readStoredPlan: (db.reads.get('mrp_list_snapshots') ?? 0) > 0 };
};

beforeEach(() => { forgetLiveMrp(); forgetListMrpSnapshotBodies(); });

describe('GET /delivery-orders-mfg/:id reads the stored plan', () => {
  test('nothing saved since the plan was stored: nothing is planned again', async () => {
    expect(await open(QUIET)).toEqual({ status: 200, plannedLive: false, readStoredPlan: true });
  });

  test.each([
    ['this delivery order', { do: minutesAgo(2) }],
    ['the sales order', { so: minutesAgo(2) }],
    ['another sales order on its lines', { otherSo: minutesAgo(2) }],
  ])('%s was saved after the plan: planned live', async (_name, change) => {
    expect(await open({ ...QUIET, ...change })).toMatchObject({ status: 200, plannedLive: true });
  });

  test('a plan too old to use is planned live', async () => {
    expect(await open({ ...QUIET, do: minutesAgo(300), so: minutesAgo(300), otherSo: minutesAgo(300), plan: minutesAgo(120) })).toMatchObject({ status: 200, plannedLive: true });
  });
});

describe('doDetailMrp', () => {
  const run = async (soItemIds: Array<string | null>, failSoRead: boolean) => {
    const { app, db, plannedLive } = world(QUIET);
    const failing = { select: () => failing, in: () => failing, eq: () => failing, order: () => failing, range: async () => ({ data: null, error: { message: 'down' } }) };
    let failed = false;
    app.get('/', async (c) => {
      const sb = { from: (t: string) => (failSoRead && !failed && t === 'mfg_sales_order_items' ? ((failed = true), failing) : db.from(t)) };
      const plan = await doDetailMrp(sb, c, QUIET.do, soItemIds, Date.now);
      return c.json({ stored: 'storedPlan' in plan });
    });
    const res = await app.request('/', {}, ENV);
    return { ...(await res.json() as { stored: boolean }), plannedLive: plannedLive() };
  };

  test('returns the stored plan itself', async () => {
    expect(await run(['si-1', null, 'si-1'], false)).toEqual({ stored: true, plannedLive: false });
  });

  test('when the sales orders cannot be read, the run is live', async () => {
    expect(await run(['si-1'], true)).toEqual({ stored: false, plannedLive: true });
  });
});
