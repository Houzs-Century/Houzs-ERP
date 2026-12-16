/* The Order costs page (owner 2026-12-16, point 6: 「我也要可以by订单手动自己放cost，然后就会replace
   product maintainence 的percentage」): which order lines it lists, what it shows beside them, and the
   save. Figures are made up; the all-or-nothing half runs on Postgres in tests-pg/orderCosts.pg.test.ts. */
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { buildOrderCosts, poPriceOf, type OcLine, type OcPoLine } from '../src/acc/order-costs';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { orderCostSaveHandler, orderCostsHandler, saveOrderCost } from '../src/scm/routes/accounting-order-costs';

const CO = 2;
const PERM = 'scm.payment_voucher.post';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('the supplier price beside a line', () => {
  const po = (over: Partial<OcPoLine>): OcPoLine => ({ soItemId: 'a', poNumber: 'PO-1', poDate: '2026-11-01', currency: 'MYR', qty: 1, lineTotalSen: 200_000, ...over });

  test('none ordered, one priced, one ordered with no price yet', () => {
    expect(poPriceOf([], 1)).toBeNull();
    expect(poPriceOf([po({})], 1)).toEqual({ priceSen: 200_000, currency: 'MYR', numbers: ['PO-1'] });
    expect(poPriceOf([po({ lineTotalSen: 0 })], 1)).toEqual({ priceSen: 0, currency: 'MYR', numbers: ['PO-1'] });
  });

  test('a PO line for several pieces prices the pieces this order takes', () => {
    expect(poPriceOf([po({ qty: 4, lineTotalSen: 800_000 })], 1)?.priceSen).toBe(200_000);
    expect(poPriceOf([po({ qty: 4, lineTotalSen: 800_000 })], 2)?.priceSen).toBe(400_000);
  });

  test('ordered twice: the newest priced PO, and both numbers', () => {
    const two = [po({}), po({ poNumber: 'PO-2', poDate: '2026-11-20', lineTotalSen: 210_000, currency: 'RMB' })];
    expect(poPriceOf(two, 1)).toEqual({ priceSen: 210_000, currency: 'RMB', numbers: ['PO-2', 'PO-1'] });
    expect(poPriceOf([two[0]!, { ...two[1]!, lineTotalSen: 0 }], 1)).toEqual({ priceSen: 200_000, currency: 'MYR', numbers: ['PO-2', 'PO-1'] });
  });
});

describe('the lines of the page', () => {
  const line = (over: Partial<OcLine>): OcLine => ({
    id: 'a', doc_no: 'SO-1', item_code: 'DT-TOP', description: 'DINING TABLE TOP', remark: null, qty: 1,
    total_sen: 400_000, line_cost_sen: 220_000, cost_pct_bp: 5500, cost_typed_sen: null, ...over,
  });
  const build = (lines: OcLine[]) => buildOrderCosts({
    products: [{ code: 'DT-TOP', name: 'DINING TABLE TOP', pctBp: 5500 }],
    orders: [
      { doc_no: 'SO-1', so_date: '2026-11-05', status: 'CONFIRMED' }, { doc_no: 'SO-2', so_date: '2026-12-01', status: 'DELIVERED' },
      { doc_no: 'SO-D', so_date: '2026-12-02', status: 'DRAFT' }, { doc_no: 'SO-X', so_date: '2026-12-02', status: 'CANCELLED' },
    ],
    lines, poLines: [],
  }).rows;

  test('newest order first; no draft, no cancelled order', () => {
    const rows = build([line({}), line({ id: 'b', doc_no: 'SO-2' }), line({ id: 'c', doc_no: 'SO-D' }), line({ id: 'd', doc_no: 'SO-X' })]);
    expect(rows.map((r) => r.docNo)).toEqual(['SO-2', 'SO-1']);
  });

  test('where the cost comes from', () => {
    const [typed, pct, fixed, none] = build([
      line({ id: 'a', cost_typed_sen: 198_000, line_cost_sen: 198_000, remark: ' OAK 1.6M ' }), line({ id: 'b' }),
      line({ id: 'c', cost_pct_bp: null, line_cost_sen: 150_000 }), line({ id: 'd', cost_pct_bp: null, line_cost_sen: 0 }),
    ]);
    expect(typed).toMatchObject({ source: 'typed', costSen: 198_000, sellingSen: 400_000, pctBp: 5500, remark: 'OAK 1.6M' });
    expect(pct).toMatchObject({ source: 'pct', costSen: 220_000, remark: null });
    expect(fixed).toMatchObject({ source: 'fixed', costSen: 150_000, pctBp: 5500 });
    expect(none).toMatchObject({ source: 'fixed', costSen: 0 });
  });

  test('a line keeps the % it was sold at; another product\'s line is not listed', () => {
    expect(build([line({ cost_pct_bp: 5000 }), line({ id: 'b', item_code: 'SOFA-1', cost_pct_bp: null })]).map((r) => r.pctBp)).toEqual([5000]);
  });
});

const TOP = uuid(1);
const CHAIR = uuid(2);
const OTHER = uuid(3);
const DRAFTED = uuid(4);
const NO_PCT = uuid(5);
const HELD = uuid(6);

function book() {
  const item = (id: string, doc: string, code: string, total: number, cost: number, over: Row = {}): Row => ({
    id, company_id: CO, doc_no: doc, item_code: code, item_group: 'others', description: code, remark: null, variants: null, qty: 1,
    total_sen: total, line_cost_sen: cost, unit_cost_sen: cost, line_margin_sen: total - cost, cancelled: false, cost_pct_bp: null, cost_typed_sen: null, set_cost_day: null, ...over,
  });
  const order = (doc: string, day: string, total: number, cost: number, over: Row = {}): Row => ({
    company_id: CO, doc_no: doc, so_date: day, status: 'CONFIRMED', local_total_sen: total, total_revenue_sen: total, total_cost_sen: cost,
    total_margin_sen: total - cost, delivery_fee_sen: 0, others_sen: total, ...over,
  });
  const product = (code: string, over: Row = {}): Row => ({
    company_id: CO, code, name: code, category: 'DINING', cost_pct_bp: null, base_price_sen: null, price1_sen: null, cost_price_sen: null, ...over,
  });
  return {
    mfg_products: [product('DT-TOP', { name: 'DINING TABLE TOP', cost_pct_bp: 5500 }), product('DC-1'), product('DT-TOP', { company_id: 1, cost_pct_bp: 4000 })],
    mfg_sales_orders: [
      order('SO-1', '2026-11-05', 400_000, 220_000), order('SO-2', '2026-12-01', 300_000, 150_000), order('SO-H', '2026-12-03', 100_000, 0),
      order('SO-D', '2026-12-02', 400_000, 220_000, { status: 'DRAFT' }), order('HC-1', '2026-12-02', 400_000, 160_000, { company_id: 1 }),
    ],
    mfg_sales_order_items: [
      item(TOP, 'SO-1', 'DT-TOP', 400_000, 220_000, { cost_pct_bp: 5500, remark: 'OAK' }), item(CHAIR, 'SO-1', 'DC-1', 0, 0),
      item(OTHER, 'HC-1', 'DT-TOP', 400_000, 160_000, { company_id: 1, cost_pct_bp: 4000 }),
      item(DRAFTED, 'SO-D', 'DT-TOP', 400_000, 220_000, { cost_pct_bp: 5500 }),
      item(NO_PCT, 'SO-2', 'DC-1', 300_000, 150_000), item(HELD, 'SO-H', 'DT-TOP', 100_000, 0),
    ],
    purchase_order_items: [
      { id: uuid(11), company_id: CO, purchase_order_id: uuid(21), so_item_id: TOP, qty: 1, received_qty: 0, line_total_sen: 198_000 },
      { id: uuid(12), company_id: CO, purchase_order_id: uuid(22), so_item_id: TOP, qty: 1, received_qty: 0, line_total_sen: 150_000 },
    ],
    purchase_order_item_allocations: [],
    purchase_orders: [
      { id: uuid(21), company_id: CO, po_number: 'PO-9', status: 'SUBMITTED', po_date: '2026-11-08', currency: 'MYR' },
      { id: uuid(22), company_id: CO, po_number: 'PO-8', status: 'CANCELLED', po_date: '2026-11-07', currency: 'MYR' },
    ],
    mfg_so_audit_log: [], so_total_changes: [], staff: [],
  } as Record<string, Row[]>;
}

/** A database answers with copies; the shared fake answers with its own rows. */
const copies = (q: any): any => new Proxy(q, {
  get: (t, k) => {
    if (k === 'then') return (ok: (v: unknown) => unknown) => t.then((v: unknown) => ok(structuredClone(v)));
    if (k === 'maybeSingle') return async () => structuredClone(await t.maybeSingle());
    return (...a: unknown[]) => copies(t[k](...a));
  },
});

function harness(perms: readonly string[] = [PERM], companyId: number | null = CO) {
  const tables = book();
  const fake = fakeSb(tables);
  const sb = { from: (t: string) => copies(fake.from(t)) };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, companyId as never);
    c.set('user' as never, { id: uuid(99), user_metadata: { name: 'Finance' } } as never);
    c.set('houzsUser' as never, { name: 'Finance', permissions_set: perms } as never);
    await next();
  });
  app.get('/order-costs', orderCostsHandler as never);
  app.put('/order-costs/:itemId', orderCostSaveHandler as never);
  app.put('/save/:itemId', (async (c: { req: { param: (k: string) => string; json: () => Promise<{ costSen: number | null }> } }) =>
    saveOrderCost(c as never, sb as never, CO, c.req.param('itemId'), (await c.req.json()).costSen)) as never);
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    return { status: res.status, body: await res.json() as any };
  };
  const of = (table: string, key: string, value: string) => tables[table]!.find((r) => r[key] === value)!;
  return { send, tables, line: (id: string) => of('mfg_sales_order_items', 'id', id), order: (doc: string) => of('mfg_sales_orders', 'doc_no', doc) };
}

describe('GET /accounting/order-costs', () => {
  test('needs the Finance key and a company', async () => {
    expect((await harness([]).send('GET', '/order-costs')).status).toBe(403);
    expect((await harness([PERM], null).send('GET', '/order-costs')).status).toBe(409);
    expect((await harness().send('GET', '/order-costs?from=2026-13')).body.error).toBe('bad_dates');
  });

  test('this company\'s lines of the products on a %, with the live PO\'s price', async () => {
    const r = await harness().send('GET', '/order-costs');
    expect(r.status).toBe(200);
    expect(r.body.products).toEqual([{ code: 'DT-TOP', name: 'DINING TABLE TOP', pctBp: 5500 }]);
    expect(r.body.rows.map((x: any) => [x.docNo, x.source, x.sellingSen, x.costSen, x.pctBp])).toEqual([
      ['SO-H', 'fixed', 100_000, 0, 5500], ['SO-1', 'pct', 400_000, 220_000, 5500],
    ]);
    expect(r.body.rows[1]).toMatchObject({ itemId: TOP, soDate: '2026-11-05', remark: 'OAK', po: { priceSen: 198_000, currency: 'MYR', numbers: ['PO-9'] } });
    expect(r.body.rows[0].po).toBeNull();
  });

  test('the dates are the order\'s own date, either end open', async () => {
    const docs = async (qs: string) => (await harness().send('GET', `/order-costs?${qs}`)).body.rows.map((x: any) => x.docNo);
    expect(await docs('from=2026-11-01&to=2026-11-30')).toEqual(['SO-1']);
    expect(await docs('from=2026-12-01')).toEqual(['SO-H']);
    expect(await docs('to=2026-10-31')).toEqual([]);
  });
});

describe('PUT /accounting/order-costs/:itemId', () => {
  test('refused before anything is read: no key, no such line, not a cost', async () => {
    expect((await harness([]).send('PUT', `/order-costs/${TOP}`, { costSen: 1 })).status).toBe(403);
    expect((await harness().send('PUT', '/order-costs/nothing', { costSen: 1 })).status).toBe(404);
    for (const costSen of [-1, 12.5, '1980', undefined, 3_000_000_000]) {
      expect((await harness().send('PUT', `/order-costs/${TOP}`, { costSen })).body.error).toBe('bad_cost');
    }
  });

  test('a typed cost is the line\'s, the order\'s and the history\'s; the selling total stays', async () => {
    const h = harness();
    const r = await h.send('PUT', `/save/${TOP}`, { costSen: 198_000 });
    expect(r).toMatchObject({ status: 200, body: { ok: true, itemId: TOP, costSen: 198_000, pctBp: 5500, source: 'typed' } });
    expect(h.line(TOP)).toMatchObject({ cost_typed_sen: 198_000, cost_pct_bp: 5500, line_cost_sen: 198_000, unit_cost_sen: 198_000, line_margin_sen: 202_000 });
    expect(h.order('SO-1')).toMatchObject({ total_cost_sen: 198_000, total_margin_sen: 202_000, local_total_sen: 400_000 });
    expect(h.tables.mfg_so_audit_log).toEqual([expect.objectContaining({
      so_doc_no: 'SO-1', company_id: CO, action: 'UPDATE_LINE', actor_name_snapshot: 'Finance', status_snapshot: 'CONFIRMED',
      field_changes: [{ field: 'itemCode', to: 'DT-TOP' }, { field: 'lineCostSen', from: 220_000, to: 198_000 }],
    })]);
    expect(h.tables.so_total_changes).toEqual([]);
  });

  test('emptied, the line is back at the % it was sold at', async () => {
    const h = harness();
    await h.send('PUT', `/save/${TOP}`, { costSen: 198_000 });
    const r = await h.send('PUT', `/save/${TOP}`, { costSen: null });
    expect(r.body).toMatchObject({ costSen: 220_000, source: 'pct' });
    expect(h.line(TOP)).toMatchObject({ cost_typed_sen: null, line_cost_sen: 220_000 });
    expect(h.order('SO-1').total_cost_sen).toBe(220_000);
    expect(h.tables.mfg_so_audit_log).toHaveLength(2);
  });

  test('the same cost again writes no history', async () => {
    const h = harness();
    await h.send('PUT', `/save/${TOP}`, { costSen: 198_000 });
    await h.send('PUT', `/save/${TOP}`, { costSen: 198_000 });
    expect(h.tables.mfg_so_audit_log).toHaveLength(1);
  });

  test('a line sold before its product had a % takes that % with the typed cost', async () => {
    const h = harness();
    expect((await h.send('PUT', `/save/${HELD}`, { costSen: 60_000 })).body).toMatchObject({ costSen: 60_000, pctBp: 5500 });
    expect(h.line(HELD)).toMatchObject({ cost_typed_sen: 60_000, cost_pct_bp: 5500 });
    expect((await h.send('PUT', `/save/${HELD}`, { costSen: null })).body.costSen).toBe(55_000);
  });

  test('refused: another company\'s line, a draft, a product with no %', async () => {
    const h = harness();
    expect((await h.send('PUT', `/save/${OTHER}`, { costSen: 1 })).status).toBe(404);
    expect((await h.send('PUT', `/save/${DRAFTED}`, { costSen: 1 })).body.error).toBe('not_a_live_order');
    expect((await h.send('PUT', `/save/${NO_PCT}`, { costSen: 1 })).body.error).toBe('no_cost_pct');
    expect([OTHER, DRAFTED, NO_PCT].map((id) => h.line(id).cost_typed_sen)).toEqual([null, null, null]);
    expect(h.tables.mfg_so_audit_log).toEqual([]);
  });

  test('refused when adding the order up again would move what the customer owes', async () => {
    const h = harness();
    h.order('SO-1').local_total_sen = 410_000;
    const r = await h.send('PUT', `/save/${TOP}`, { costSen: 198_000 });
    expect(r).toMatchObject({ status: 409, body: { error: 'order_not_added_up' } });
    expect(h.tables.mfg_so_audit_log).toEqual([]);
  });
});
