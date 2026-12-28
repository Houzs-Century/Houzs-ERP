import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb, type Row } from '../lib/fake-postgrest';
import { sosOnlyToPost } from '../lib/postage-planning';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(), SCM_SYSTEM_STAFF_ID: 'sys' }));
vi.mock('../../db/pg', () => ({ resolveDatabaseUrl: () => '', getSql: () => ({ unsafe: () => Promise.reject(new Error('no pool')) }) }));

const { deliveryPlanningBoardHandler } = await import('./delivery-planning');
const { postagePlanningHandler } = await import('./delivery-planning-postage');
const { FIXED_NOW, fixtureD1 } = await import('./delivery-planning.bands.fixture');

let tables: Record<string, Row[]>;
const COMPANIES = [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }];

const so = (docNo: string, extra: Row = {}) => tables.mfg_sales_orders!.push({
  doc_no: docNo, company_id: 1, debtor_name: `Customer ${docNo}`, phone: '0123', status: 'CONFIRMED', delivery_state: null, customer_state: 'Selangor', customer_country: 'Malaysia',
  customer_delivery_date: '2026-11-15', processing_date: '2026-11-01', local_total_sen: 5000, balance_sen: 0, postcode: '40000', ...extra,
});
const item = (id: string, docNo: string, group: string, qty = 1, extra: Row = {}) => tables.mfg_sales_order_items!.push({
  id, doc_no: docNo, company_id: 1, item_code: `${group}-${id}`, item_group: group, description: `${group} ${id}`, qty, unit_price_sen: 1000, discount_sen: 0,
  stock_status: 'READY', cancelled: false, line_no: 1, created_at: '2026-01-01T00:00:00.000Z', do_lines: [], ...extra,
});
const ship = (id: string, docNo: string, status: string, type: string, lines: Array<[string, number]>) => {
  tables.delivery_orders!.push({ id, do_number: `DO-${id}`, company_id: 1, so_doc_no: docNo, status, delivery_type: type, created_at: '2026-02-01T00:00:00.000Z', amended_delivery_date: null });
  for (const [soItemId, qty] of lines) {
    const own = tables.mfg_sales_order_items!.find((r) => r.id === soItemId)!;
    const line = { id: `${id}-${soItemId}`, delivery_order_id: id, so_item_id: soItemId, item_code: own.item_code, qty, company_id: 1, parent: { status, delivery_type: type }, item: { doc_no: docNo, cancelled: false } };
    tables.delivery_order_items!.push(line);
    own.do_lines = [...(own.do_lines as Row[]), { id: line.id, qty, parent: { status } }];
  }
};

type Out = { rows: Array<Row & { so_doc_no: string; row_key?: string; items_left: Array<{ qty: number; valueSen: number }> }>; orders: Row[]; postage_by_region: Record<string, number>; counts_by_region: Record<string, Record<string, number>> };
async function call(path: string, user: Row = { id: 9, permissions_set: new Set(['*']) }): Promise<Out> {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    for (const [k, v] of Object.entries({ supabase: fakeSb(tables), companyId: 2, allowedCompanyIds: [1, 2], companies: COMPANIES, user: { id: 'u' }, houzsUser: user })) c.set(k as keyof Variables, v as Variables[keyof Variables]);
    await next();
  });
  app.get('/board', deliveryPlanningBoardHandler);
  app.get('/postage', postagePlanningHandler);
  const res = await app.request(path, undefined, { DB: fixtureD1 } as unknown as Env);
  const body = (await res.json()) as Out;
  expect(res.status, JSON.stringify(body).slice(0, 400)).toBe(200);
  return body;
}
const onTab = async () => (await call('/postage')).rows.map((r) => r.so_doc_no).sort();
const onBoard = async () => (await call('/board')).orders.filter((o) => o.row_type === 'so').map((o) => String(o.row_key ?? o.so_doc_no)).sort();

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  tables = Object.fromEntries(['mfg_sales_orders', 'mfg_sales_order_items', 'delivery_orders', 'delivery_order_items', 'delivery_returns', 'delivery_return_items', 'delivery_order_crew',
    'warehouses', 'drivers', 'helpers', 'trip_stops', 'trips', 'dp_orders', 'mfg_sales_orders_with_payment_totals', 'purchase_order_items', 'purchase_orders', 'mfg_products'].map((t) => [t, []]));
});

describe('an order is on the lorry board or in Postage Planning, never both or neither', () => {
  it.each<[string, () => void, string[], string[]]>([
    ['accessories only', () => { item('a', 'SO-1', 'accessory'); }, [], ['SO-1']],
    ['accessories and a service line', () => { item('a', 'SO-1', 'accessory'); item('s', 'SO-1', 'service'); }, [], ['SO-1']],
    ['accessories not in stock yet', () => { item('a', 'SO-1', 'accessory', 1, { stock_status: 'PENDING' }); }, [], ['SO-1']],
    ['a sofa still to deliver', () => { item('a', 'SO-1', 'accessory'); item('b', 'SO-1', 'sofa'); }, ['SO-1'], []],
    ['a service line only', () => { item('s', 'SO-1', 'service'); }, ['SO-1'], []],
    ['a sofa delivered, a pillow left', () => { item('a', 'SO-1', 'accessory'); item('b', 'SO-1', 'sofa'); ship('1', 'SO-1', 'DELIVERED', 'LORRY', [['b', 1]]); }, ['SO-1'], ['SO-1']],
    ['a sofa on its way, a pillow left', () => { item('a', 'SO-1', 'accessory'); item('b', 'SO-1', 'sofa'); ship('1', 'SO-1', 'LOADED', 'LORRY', [['b', 1]]); }, ['SO-1', 'SO-1#BALANCE'], []],
    ['a pillow staff put on a lorry DO', () => { item('a', 'SO-1', 'accessory'); ship('1', 'SO-1', 'DRAFT', 'LORRY', [['a', 1]]); }, ['SO-1'], []],
    ['one of two pillows in a draft parcel', () => { item('a', 'SO-1', 'accessory', 2); ship('1', 'SO-1', 'DRAFT', 'POSTAGE', [['a', 1]]); }, [], ['SO-1']],
    ['every pillow in a draft parcel', () => { item('a', 'SO-1', 'accessory'); ship('1', 'SO-1', 'DRAFT', 'POSTAGE', [['a', 1]]); }, [], []],
  ])('%s', async (_name, build, board, tab) => {
    so('SO-1');
    build();
    expect({ board: await onBoard(), tab: await onTab() }).toEqual({ board, tab });
  });

  it('another company keeps its accessories on the board', async () => {
    so('SO-2', { company_id: 2 });
    item('z', 'SO-2', 'accessory', 1, { company_id: 2 });
    expect({ board: await onBoard(), tab: await onTab() }).toEqual({ board: ['SO-2'], tab: [] });
  });

  it('a closed order is not offered for postage', async () => {
    so('SO-1', { status: 'CLOSED' });
    item('a', 'SO-1', 'accessory');
    expect(await onTab()).toEqual([]);
  });
});

it('a row carries what is left to post, its value, and that the lorry goods are done', async () => {
  so('SO-1', { delivery_message_status: 'Done Postage' });
  item('a', 'SO-1', 'accessory', 3, { discount_sen: 300 });
  item('b', 'SO-1', 'sofa');
  ship('1', 'SO-1', 'DELIVERED', 'LORRY', [['b', 1], ['a', 1]]);
  so('SO-3');
  item('c', 'SO-3', 'accessory', 2);
  const rows = (await call('/postage')).rows;
  expect(rows.find((r) => r.so_doc_no === 'SO-1')).toMatchObject({ row_key: 'SO-1#BALANCE', items_left: [{ qty: 2, valueSen: 1800 }], items_left_sen: 1800, accessories_left: true, customer_state: 'Selangor', delivery_message_status: 'Done Postage' });
  expect(rows.find((r) => r.so_doc_no === 'SO-3')).toMatchObject({ items_left: [{ qty: 2, valueSen: 2000 }], accessories_left: false });
});

it('the tab counts leave these orders out of All and count them apart', async () => {
  so('SO-1'); item('a', 'SO-1', 'accessory');
  so('SO-3'); item('b', 'SO-3', 'sofa');
  const r = await call('/board?counts_only=1');
  const lorry = (await onBoard()).length;
  expect(lorry).toBe(1);
  expect(r.postage_by_region.ALL).toBe(1);
  expect(r.counts_by_region.ALL).not.toHaveProperty('POSTAGE');
  expect(r.counts_by_region.ALL!.ALL).toBe((await call('/board')).orders.length);
});

it('a driver gets no Postage Planning rows and no number', async () => {
  so('SO-1'); item('a', 'SO-1', 'accessory');
  tables.drivers!.push({ id: 'drv', user_id: 77 });
  const driver = { id: 77, name: 'Ali', position_name: 'Driver', permissions_set: new Set(['scm.transportation.drivers.view']) };
  expect((await call('/postage', driver)).rows).toEqual([]);
  expect(await call('/board?counts_only=1', driver)).not.toHaveProperty('postage_by_region');
});

it('the day map keeps an order a lorry delivers to', async () => {
  so('SO-1'); item('a', 'SO-1', 'accessory');
  so('SO-3'); item('b', 'SO-3', 'sofa'); item('c', 'SO-3', 'accessory'); ship('1', 'SO-3', 'DELIVERED', 'LORRY', [['b', 1]]);
  const vars: Record<string, unknown> = { companies: COMPANIES, allowedCompanyIds: [1] };
  const ask = ['SO-1', 'SO-3'].map((docNo) => ({ docNo, companyId: 1, status: 'CONFIRMED' }));
  expect([...await sosOnlyToPost({ get: (k: string) => vars[k] }, fakeSb(tables), ask)]).toEqual(['SO-1']);
});
