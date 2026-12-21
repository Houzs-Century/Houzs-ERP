/* The Order costs page (owner 2026-12-16, point 6: 「我也要可以by订单手动自己放cost，然后就会replace
   product maintainence 的percentage」): which order lines it lists, what it shows beside them, and the
   save. Figures are made up; the all-or-nothing half runs on Postgres in tests-pg/orderCosts.pg.test.ts. */
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { buildOrderCosts, comboSetPieceIds, poPriceOf, type OcLine, type OcPoLine } from '../src/acc/order-costs';
import type { SofaComboRow } from '../src/scm/shared/sofa-combo-pricing';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { markNoCost, orderCostMarkHandler, orderCostOrderHandler, orderCostSaveHandler, orderCostsHandler, saveOrderCost } from '../src/scm/routes/accounting-order-costs';

const CO = 2;
const PERM = 'scm.payment_voucher.post';
const FILL = 'scm.order_costs.fill';
const NO_DOWNLINE = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } };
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
    id: 'a', doc_no: 'SO-1', item_code: 'DT-TOP', item_group: 'dining', description: 'DINING TABLE TOP', remark: null, qty: 1,
    total_sen: 400_000, line_cost_sen: 220_000, cost_pct_bp: 5500, cost_typed_sen: null, no_cost_marked_at: null, no_cost_marked_by_name: null, ...over,
  });
  const build = (lines: OcLine[]) => buildOrderCosts({
    products: [{ code: 'DT-TOP', name: 'DINING TABLE TOP', pctBp: 5500 }],
    orders: [
      { doc_no: 'SO-1', so_date: '2026-11-05', status: 'CONFIRMED' }, { doc_no: 'SO-2', so_date: '2026-12-01', status: 'DELIVERED' },
      { doc_no: 'SO-D', so_date: '2026-12-02', status: 'DRAFT' }, { doc_no: 'SO-X', so_date: '2026-12-02', status: 'CANCELLED' },
    ],
    lines, poLines: [], categories: new Map([['MISC', 'SERVICE'], ['DC-1', 'DINING']]), comboPieces: new Set(['combo']),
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
  test('a line with no cost is sold or free by what the customer pays; a service line never shows (owner 2026-12-17)', () => {
    const rows = build([
      line({ id: 'sold', item_code: 'DC-1', cost_pct_bp: null, line_cost_sen: 0, total_sen: 30_000 }),
      line({ id: 'free', item_code: 'DC-1', cost_pct_bp: null, line_cost_sen: null, total_sen: 0, remark: 'DC-120' }),
      line({ id: 'svc1', item_code: 'SVC-DELIVERY', item_group: 'service', cost_pct_bp: null, line_cost_sen: 0, total_sen: 25_000 }),
      line({ id: 'svc2', item_code: 'MISC', item_group: 'others', cost_pct_bp: null, line_cost_sen: 0, total_sen: 5_000 }),
      line({ id: 'costed', item_code: 'DC-1', cost_pct_bp: null, line_cost_sen: 12_000, total_sen: 30_000 }),
    ]);
    expect(rows.map((r) => [r.itemId, r.part, r.source, r.pctBp])).toEqual([['free', 'free', 'none', null], ['sold', 'sold', 'none', null]]);
    expect(rows[0]).toMatchObject({ remark: 'DC-120', costSen: 0, marked: null });
  });

  test('a typed cost keeps the line in its part, and the mark rides on the line', () => {
    const rows = build([
      line({ id: 'typed', item_code: 'DC-1', cost_pct_bp: null, line_cost_sen: 12_000, cost_typed_sen: 12_000, total_sen: 0 }),
      line({ id: 'marked', item_code: 'DC-1', cost_pct_bp: null, line_cost_sen: 0, total_sen: 0, no_cost_marked_at: '2026-12-17T06:00:00Z', no_cost_marked_by_name: 'Finance' }),
    ]);
    expect(rows.find((r) => r.itemId === 'typed')).toMatchObject({ part: 'free', source: 'typed', costSen: 12_000, marked: null });
    expect(rows.find((r) => r.itemId === 'marked')).toMatchObject({ part: 'free', marked: { at: '2026-12-17T06:00:00Z', by: 'Finance' } });
  });

  test('a piece whose combo set cost sits on another piece is never listed as having no cost', () => {
    const rows = build([
      line({ id: 'combo', item_code: 'KAB-L', item_group: 'sofa', cost_pct_bp: null, line_cost_sen: 0, total_sen: 0 }),
      line({ id: 'alone', item_code: 'KAB-L', item_group: 'sofa', cost_pct_bp: null, line_cost_sen: 0, total_sen: 0 }),
    ]);
    expect(rows.map((r) => r.itemId)).toEqual(['alone']);
  });

  test('a line listed twice is shown once', () => {
    expect(build([line({}), line({})])).toHaveLength(1);
  });
});

const TOP = uuid(1);
const CHAIR = uuid(2);
const OTHER = uuid(3);
const DRAFTED = uuid(4);
const NO_PCT = uuid(5);
const HELD = uuid(6);
const SVC = uuid(7);
const SOLD = uuid(8);

function book() {
  const item = (id: string, doc: string, code: string, total: number, cost: number, over: Row = {}): Row => ({
    id, company_id: CO, doc_no: doc, item_code: code, item_group: 'others', description: code, remark: null, variants: null, qty: 1,
    total_sen: total, line_cost_sen: cost, unit_cost_sen: cost, line_margin_sen: total - cost, cancelled: false, cost_pct_bp: null, cost_typed_sen: null, set_cost_day: null,
    no_cost_marked_at: null, no_cost_marked_by: null, no_cost_marked_by_name: null, ...over,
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
      order('SO-1', '2026-11-05', 400_000, 220_000), order('SO-2', '2026-12-01', 365_000, 150_000), order('SO-H', '2026-12-03', 100_000, 0),
      order('SO-D', '2026-12-02', 400_000, 220_000, { status: 'DRAFT' }), order('HC-1', '2026-12-02', 400_000, 160_000, { company_id: 1 }),
    ],
    mfg_sales_order_items: [
      item(TOP, 'SO-1', 'DT-TOP', 400_000, 220_000, { cost_pct_bp: 5500, remark: 'OAK' }), item(CHAIR, 'SO-1', 'DC-1', 0, 0),
      item(OTHER, 'HC-1', 'DT-TOP', 400_000, 160_000, { company_id: 1, cost_pct_bp: 4000 }),
      item(DRAFTED, 'SO-D', 'DT-TOP', 400_000, 220_000, { cost_pct_bp: 5500 }),
      item(NO_PCT, 'SO-2', 'DC-1', 300_000, 150_000), item(HELD, 'SO-H', 'DT-TOP', 100_000, 0),
      item(SVC, 'SO-2', 'SVC-DELIVERY', 25_000, 0, { item_group: 'service' }), item(SOLD, 'SO-2', 'DC-1', 40_000, 0, { remark: 'DC-120' }),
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

function harness(perms: readonly string[] = [PERM], companyId: number | null = CO, who: Row = { name: 'Finance' }) {
  const tables = book();
  const fake = fakeSb(tables);
  const sb = { from: (t: string) => copies(fake.from(t)) };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, companyId as never);
    c.set('user' as never, { id: uuid(99), user_metadata: { name: 'Finance' } } as never);
    c.set('houzsUser' as never, { ...who, permissions_set: new Set(perms) } as never);
    await next();
  });
  app.get('/order-costs', orderCostsHandler as never);
  app.put('/order-costs/:itemId', orderCostSaveHandler as never);
  app.put('/order-costs/:itemId/no-cost', orderCostMarkHandler as never);
  app.get('/order-costs/orders/:docNo', orderCostOrderHandler as never);
  app.put('/mark/:itemId', (async (c: { req: { param: (k: string) => string; json: () => Promise<{ marked: boolean }> } }) =>
    markNoCost(c as never, sb as never, CO, c.req.param('itemId'), (await c.req.json()).marked)) as never);
  app.put('/save/:itemId', (async (c: { req: { param: (k: string) => string; json: () => Promise<{ costSen: number | null }> } }) =>
    saveOrderCost(c as never, sb as never, CO, c.req.param('itemId'), (await c.req.json()).costSen)) as never);
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } }, NO_DOWNLINE);
    return { status: res.status, body: await res.json() as any };
  };
  const of = (table: string, key: string, value: string) => tables[table]!.find((r) => r[key] === value)!;
  return { send, tables, line: (id: string) => of('mfg_sales_order_items', 'id', id), order: (doc: string) => of('mfg_sales_orders', 'doc_no', doc) };
}

describe('the combo pieces left out (owner 2026-12-17, 「走combo price的就要exclude掉了哦」)', () => {
  const combo = (over: Partial<SofaComboRow> = {}): SofaComboRow => ({
    id: 'c1', baseModel: 'KAB', modules: [], tier: null, customerId: null, pricesByHeight: {},
    effectiveFrom: '2026-10-01', createdAt: '2026-10-01T02:00:00Z', deletedAt: null, ...over,
  });
  const piece = (id: string, doc: string, over: Partial<OcLine> = {}): OcLine => ({
    id, doc_no: doc, item_code: 'KAB-L(RHF)', item_group: 'SOFA', description: null, remark: null, qty: 1,
    total_sen: 0, line_cost_sen: 0, cost_pct_bp: null, cost_typed_sen: null, no_cost_marked_at: null, no_cost_marked_by_name: null, ...over,
  });
  const orders = [{ doc_no: 'SO-A', so_date: '2026-12-05', status: 'CONFIRMED' }, { doc_no: 'SO-B', so_date: '2026-09-05', status: 'CONFIRMED' },
    { doc_no: 'SO-C', so_date: '2026-12-06', status: 'CONFIRMED' }];
  const costed = [{ doc_no: 'SO-A', item_code: 'kab-2A', line_cost_sen: 198_000 }, { doc_no: 'SO-B', item_code: 'KAB-2A', line_cost_sen: 150_000 }];
  const ids = (lines: OcLine[], combos: SofaComboRow[] = [combo()]) => [...comboSetPieceIds({ orders, lines, costed, combos })];

  test('a sofa piece with no cost beside a piece of its set carrying the cost, on a combo standing that day', () => {
    expect(ids([piece('a', 'SO-A'), piece('sold', 'SO-A', { total_sen: 50_000 })])).toEqual(['a', 'sold']);
  });

  test('kept: no piece of the set carries a cost, another model, a typed cost, not a sofa', () => {
    expect(ids([piece('a', 'SO-C'), piece('b', 'SO-A', { item_code: 'BOAAT-1A' }), piece('c', 'SO-A', { cost_typed_sen: 0 }),
      piece('d', 'SO-A', { item_group: 'dining' }), piece('e', 'SO-A', { line_cost_sen: 5_000 })])).toEqual([]);
  });

  test('kept: the combo had not started, was created later, or was deleted by the order date', () => {
    expect(ids([piece('b', 'SO-B')])).toEqual([]);
    expect(ids([piece('a', 'SO-A')], [combo({ effectiveFrom: '2026-12-10' })])).toEqual([]);
    expect(ids([piece('a', 'SO-A')], [combo({ createdAt: '2026-12-10T02:00:00Z' })])).toEqual([]);
    expect(ids([piece('a', 'SO-A')], [combo({ deletedAt: '2026-12-01T02:00:00Z' })])).toEqual([]);
    expect(ids([piece('a', 'SO-A')], [combo({ deletedAt: '2026-12-08T02:00:00Z' })])).toEqual(['a']);
  });
});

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
    expect(r.body.rows.filter((x: any) => x.part === 'pct').map((x: any) => [x.docNo, x.source, x.sellingSen, x.costSen, x.pctBp])).toEqual([
      ['SO-H', 'fixed', 100_000, 0, 5500], ['SO-1', 'pct', 400_000, 220_000, 5500],
    ]);
    const of = (id: string) => r.body.rows.find((x: any) => x.itemId === id);
    expect(of(TOP)).toMatchObject({ soDate: '2026-11-05', remark: 'OAK', po: { priceSen: 198_000, currency: 'MYR', numbers: ['PO-9'] } });
    expect(of(HELD).po).toBeNull();
  });

  test('the lines with no cost, sold and free apart; no service line, no line with a cost', async () => {
    const r = await harness().send('GET', '/order-costs');
    expect(r.body.rows.filter((x: any) => x.part !== 'pct').map((x: any) => [x.itemId, x.docNo, x.part, x.sellingSen, x.costSen])).toEqual([
      [SOLD, 'SO-2', 'sold', 40_000, 0], [CHAIR, 'SO-1', 'free', 0, 0],
    ]);
  });

  test('a combo piece whose set cost sits on another piece is left out; a set with no cost stays', async () => {
    const h = harness();
    const sofa = (id: string, doc: string, code: string, cost: number): Row => ({
      ...h.line(SOLD), id, doc_no: doc, item_code: code, item_group: 'sofa', description: code, remark: null, total_sen: 0, line_cost_sen: cost,
    });
    h.tables.mfg_sales_orders!.push({ ...h.order('SO-2'), doc_no: 'SO-K', so_date: '2026-12-05' }, { ...h.order('SO-2'), doc_no: 'SO-Z', so_date: '2026-12-06' });
    h.tables.mfg_sales_order_items!.push(sofa(uuid(31), 'SO-K', 'KAB-2A', 198_000), sofa(uuid(32), 'SO-K', 'KAB-L', 0),
      sofa(uuid(33), 'SO-Z', 'KAB-2A', 0), sofa(uuid(34), 'SO-Z', 'KAB-L', 0));
    h.tables.sofa_combo_pricing = [{ id: 'c1', company_id: CO, base_model: 'KAB', modules: [], tier: null, customer_id: null, supplier_id: null,
      prices_by_height: {}, label: null, effective_from: '2026-10-01', created_at: '2026-10-01T02:00:00Z', deleted_at: null },
    { id: 'c2', company_id: 1, base_model: 'KAB', modules: [], tier: null, customer_id: null, supplier_id: null,
      prices_by_height: {}, label: null, effective_from: '2026-10-01', created_at: '2026-10-01T02:00:00Z', deleted_at: null }];
    const r = await h.send('GET', '/order-costs');
    expect(r.status).toBe(200);
    expect(r.body.rows.filter((x: any) => x.docNo === 'SO-K' || x.docNo === 'SO-Z').map((x: any) => x.itemId).sort()).toEqual([uuid(33), uuid(34)]);
  });

  test('the dates are the order\'s own date, either end open', async () => {
    const docs = async (qs: string) => (await harness().send('GET', `/order-costs?${qs}`)).body.rows.filter((x: any) => x.part === 'pct').map((x: any) => x.docNo);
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
    expect((await h.send('PUT', `/save/${SVC}`, { costSen: 1 })).body.error).toBe('no_cost_pct');
    expect([OTHER, DRAFTED, NO_PCT, SVC].map((id) => h.line(id).cost_typed_sen)).toEqual([null, null, null, null]);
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

describe('a cost typed on a line with no cost (owner 2026-12-17)', () => {
  test('is the line\'s, the order\'s and the history\'s; emptied, the line has no cost again', async () => {
    const h = harness();
    const r = await h.send('PUT', `/save/${CHAIR}`, { costSen: 30_000 });
    expect(r).toMatchObject({ status: 200, body: { ok: true, itemId: CHAIR, costSen: 30_000, pctBp: null, source: 'typed' } });
    expect(h.line(CHAIR)).toMatchObject({ cost_typed_sen: 30_000, cost_pct_bp: null, line_cost_sen: 30_000, unit_cost_sen: 30_000, line_margin_sen: -30_000 });
    expect(h.order('SO-1')).toMatchObject({ total_cost_sen: 250_000, local_total_sen: 400_000 });
    expect(h.tables.mfg_so_audit_log.at(-1)).toMatchObject({ field_changes: [{ field: 'itemCode', to: 'DC-1' }, { field: 'lineCostSen', from: 0, to: 30_000 }] });
    const back = await h.send('PUT', `/save/${CHAIR}`, { costSen: null });
    expect(back.body).toMatchObject({ costSen: 0, source: 'none' });
    expect(h.line(CHAIR)).toMatchObject({ cost_typed_sen: null, line_cost_sen: 0, unit_cost_sen: 0, line_margin_sen: 0 });
    expect(h.order('SO-1').total_cost_sen).toBe(220_000);
    expect(h.tables.mfg_so_audit_log.at(-1)).toMatchObject({ note: 'Order costs: typed cost cleared' });
  });

  test('stays when the order is added up again', async () => {
    const h = harness();
    await h.send('PUT', `/save/${SOLD}`, { costSen: 18_000 });
    await h.send('PUT', `/save/${TOP}`, { costSen: 198_000 });
    expect(h.line(SOLD)).toMatchObject({ line_cost_sen: 18_000, cost_typed_sen: 18_000 });
    expect(h.order('SO-2').total_cost_sen).toBe(168_000);
  });

  test('typing a cost on a marked line takes the mark back', async () => {
    const h = harness();
    await h.send('PUT', `/mark/${CHAIR}`, { marked: true });
    await h.send('PUT', `/save/${CHAIR}`, { costSen: 5_000 });
    expect(h.line(CHAIR)).toMatchObject({ cost_typed_sen: 5_000, no_cost_marked_at: null, no_cost_marked_by: null, no_cost_marked_by_name: null });
    expect(h.tables.mfg_so_audit_log.at(-1)!.field_changes).toContainEqual({ field: 'noCostNeeded', from: 'Yes', to: 'No' });
  });
});

describe('PUT /accounting/order-costs/:itemId/no-cost', () => {
  test('refused before anything is read: no key, no such line, not a mark', async () => {
    expect((await harness([]).send('PUT', `/order-costs/${CHAIR}/no-cost`, { marked: true })).status).toBe(403);
    expect((await harness().send('PUT', '/order-costs/nothing/no-cost', { marked: true })).status).toBe(404);
    for (const marked of [1, 'yes', null, undefined]) {
      expect((await harness().send('PUT', `/order-costs/${CHAIR}/no-cost`, { marked })).body.error).toBe('bad_mark');
    }
  });

  test('marks the line with who and when, writes the history, and Undo takes it back', async () => {
    const h = harness();
    const r = await h.send('PUT', `/mark/${CHAIR}`, { marked: true });
    expect(r).toMatchObject({ status: 200, body: { ok: true, itemId: CHAIR, marked: { by: 'Finance' } } });
    expect(h.line(CHAIR)).toMatchObject({ no_cost_marked_by: uuid(99), no_cost_marked_by_name: 'Finance', line_cost_sen: 0 });
    expect(h.line(CHAIR).no_cost_marked_at).toBe(r.body.marked.at);
    expect(h.tables.mfg_so_audit_log).toEqual([expect.objectContaining({
      so_doc_no: 'SO-1', action: 'UPDATE_LINE', note: 'Order costs: no cost needed',
      field_changes: [{ field: 'itemCode', to: 'DC-1' }, { field: 'noCostNeeded', from: 'No', to: 'Yes' }],
    })]);
    await h.send('PUT', `/mark/${CHAIR}`, { marked: true });
    expect(h.tables.mfg_so_audit_log).toHaveLength(1);
    const undo = await h.send('PUT', `/mark/${CHAIR}`, { marked: false });
    expect(undo.body).toMatchObject({ ok: true, marked: null });
    expect(h.line(CHAIR)).toMatchObject({ no_cost_marked_at: null, no_cost_marked_by: null, no_cost_marked_by_name: null });
    expect(h.tables.mfg_so_audit_log.at(-1)).toMatchObject({ note: 'Order costs: no cost needed taken back' });
    expect(h.order('SO-1').total_cost_sen).toBe(220_000);
  });

  test('refused: a line on a %, a line with a cost, a service line, a line with a typed cost, a draft', async () => {
    const h = harness();
    for (const id of [TOP, HELD, NO_PCT, SVC]) expect((await h.send('PUT', `/mark/${id}`, { marked: true })).body.error).toBe('has_cost_rule');
    await h.send('PUT', `/save/${SOLD}`, { costSen: 1_000 });
    expect((await h.send('PUT', `/mark/${SOLD}`, { marked: true })).body.error).toBe('cost_typed');
    expect((await h.send('PUT', `/mark/${DRAFTED}`, { marked: true })).body.error).toBe('not_a_live_order');
    expect(h.tables.mfg_sales_order_items!.filter((l) => l.no_cost_marked_at != null)).toEqual([]);
  });
});

describe('GET /accounting/order-costs/orders/:docNo', () => {
  test('needs the Finance key and a company', async () => {
    expect((await harness([]).send('GET', '/order-costs/orders/SO-1')).status).toBe(403);
    expect((await harness([PERM], null).send('GET', '/order-costs/orders/SO-1')).status).toBe(409);
  });

  test('the order as the Sales report shows it, with each line\'s remark', async () => {
    const h = harness();
    Object.assign(h.tables, { mfg_sales_order_payments: [], delivery_orders: [], sales_invoices: [], projects: [], fabric_trackings: [] });
    const r = await h.send('GET', '/order-costs/orders/SO-1');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ so_no: 'SO-1', linkage: { so_no: 'SO-1', do_nos: [], invoice_nos: [] } });
    expect(r.body.lines.map((l: any) => [l.item_code, l.remark, l.line_cost_sen])).toEqual([['DT-TOP', 'OAK', 220_000], ['DC-1', null, 0]]);
  });
});

describe('filled from Procurement (owner 2026-12-18: purchasing, and salespeople for now)', () => {
  const REP = { id: 7, name: 'Rep', position_name: 'Sales Executive', department_name: 'Sales Department' };
  const mine = (h: ReturnType<typeof harness>) => {
    h.tables.staff = [{ id: uuid(70), user_id: 7 }];
    for (const o of h.tables.mfg_sales_orders!) Object.assign(o, { salesperson_id: uuid(71), access_staff_ids: [uuid(71)], open_to_all: false });
    Object.assign(h.order('SO-2'), { salesperson_id: uuid(70), access_staff_ids: [uuid(70)] });
    return h;
  };

  test('a purchaser with Fill order costs sees every order, types a cost, and may not mark', async () => {
    const h = harness([FILL], CO, { id: 8, name: 'Purchaser', position_name: 'Operation Executive', department_name: 'Operation Department' });
    const r = await h.send('GET', '/order-costs');
    expect(r.status).toBe(200);
    expect(r.body.canMark).toBe(false);
    expect([...new Set(r.body.rows.map((x: any) => x.docNo))].sort()).toEqual(['SO-1', 'SO-2', 'SO-H']);
    expect((await h.send('PUT', `/order-costs/${CHAIR}/no-cost`, { marked: true })).status).toBe(403);
    expect((await harness().send('GET', '/order-costs')).body.canMark).toBe(true);
  });

  test('a salesperson sees and fills only their own orders', async () => {
    const h = mine(harness([FILL], CO, REP));
    const r = await h.send('GET', '/order-costs');
    expect(r.status).toBe(200);
    expect([...new Set(r.body.rows.map((x: any) => x.docNo))]).toEqual(['SO-2']);
    expect((await h.send('PUT', `/order-costs/${TOP}`, { costSen: 100 })).status).toBe(404);
    expect(h.line(TOP).cost_typed_sen).toBeNull();
    expect((await h.send('GET', '/order-costs/orders/SO-1')).status).toBe(404);
    const other = mine(harness([PERM], CO, REP));
    expect([...new Set((await other.send('GET', '/order-costs')).body.rows.map((x: any) => x.docNo))].sort()).toEqual(['SO-1', 'SO-2', 'SO-H']);
  });

  test('a salesperson without the key is refused', async () => {
    expect((await mine(harness(['scm.so.view_all'], CO, REP)).send('GET', '/order-costs')).status).toBe(403);
  });
});
