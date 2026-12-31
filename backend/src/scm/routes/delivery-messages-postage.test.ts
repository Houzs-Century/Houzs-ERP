import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb, POSTAGE_ON, type Row } from '../lib/fake-postgrest';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(), SCM_SYSTEM_STAFF_ID: 'sys' }));
vi.mock('../../db/pg', () => ({ resolveDatabaseUrl: () => '', getSql: () => ({ unsafe: () => Promise.reject(new Error('no pool')) }) }));

const { deliveryMessages } = await import('./delivery-messages');
const { FIXED_NOW, fixtureD1 } = await import('./delivery-planning.bands.fixture');

let tables: Record<string, Row[]>;
let posted: Array<{ attributes: Record<string, string> }>;

const so = (docNo: string, extra: Row = {}) => tables.mfg_sales_orders!.push({
  doc_no: docNo, company_id: 1, debtor_name: `Customer ${docNo}`, phone: `+6012345678${docNo.slice(-1)}`, status: 'READY_TO_SHIP', version: 1, on_hold: false, delivery_state: null,
  customer_state: 'Selangor', customer_country: 'Malaysia', customer_delivery_date: '2026-11-15', processing_date: '2026-11-01', address1: '1 Jalan Satu', postcode: '40000',
  local_total_sen: 5000, balance_sen: 0, delivery_message_status: 'To Send Postage', ...extra,
});
const item = (id: string, docNo: string, qty: number, status: string, ready: number, extra: Row = {}) => tables.mfg_sales_order_items!.push({
  id, doc_no: docNo, company_id: 1, item_code: `CODE-${id}`, item_group: 'accessory', description: `Pillow ${id}`, qty, unit_price_sen: 1000, discount_sen: 0,
  stock_status: status, stock_qty_ready: ready, cancelled: false, line_no: 1, created_at: '2026-01-01T00:00:00.000Z', do_lines: [], ...extra,
});
const statusOf = (docNo: string) => tables.mfg_sales_orders!.find((r) => r.doc_no === docNo)!.delivery_message_status;

async function send(docNos: string[], broken?: string): Promise<{ status: number; body: { sent: Array<{ docNos: string[] }>; skipped: Row[]; reason?: string } }> {
  const sb = fakeSb(tables);
  const from = sb.from;
  sb.from = (t: string) => {
    const q = from(t);
    if (t === broken) {
      q.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(resolve);
      q.maybeSingle = () => q;
    }
    return q;
  };
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    for (const [k, v] of Object.entries({
      supabase: sb, companyId: 2, allowedCompanyIds: [1, 2], companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }],
      user: { id: 'u' }, houzsUser: { id: 9, permissions_set: new Set(['*']) },
    })) c.set(k as keyof Variables, v as Variables[keyof Variables]);
    await next();
  });
  app.route('/', deliveryMessages);
  const env = { DB: fixtureD1, PUBLIC_APP_URL: 'https://erp.test', CONNECT_WEBHOOK_URL: 'https://chat.test', CONNECT_WEBHOOK_KEY: 'k' } as unknown as Env;
  const res = await app.request('/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ docNos, kind: 'postage' }) }, env);
  return { status: res.status, body: await res.json() };
}

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  tables = Object.fromEntries(['mfg_sales_orders', 'mfg_sales_order_items', 'mfg_so_audit_log', 'delivery_orders', 'delivery_order_items', 'delivery_returns', 'delivery_return_items', 'delivery_order_crew',
    'warehouses', 'drivers', 'helpers', 'trip_stops', 'trips', 'dp_orders', 'mfg_sales_orders_with_payment_totals', 'purchase_order_items', 'purchase_orders', 'mfg_products', 'app_config', 'wa_message_log', 'staff'].map((t) => [t, []]));
  tables.app_config = [POSTAGE_ON];
  posted = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    posted.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ triggered: ['Postage Confirm'] }), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

it('nothing is sent when it cannot be read whether postage by SPX is on', async () => {
  so('SO-1');
  item('a', 'SO-1', 1, 'READY', 1);
  expect(await send(['SO-1'], 'app_config')).toMatchObject({ status: 500, body: { error: 'load_failed' } });
  expect(posted).toEqual([]);
});

it('while postage by SPX is off every ticked SO is sent, without the checks of Postage Planning, as before Phase 1', async () => {
  tables.app_config = [];
  so('SO-1', { processing_date: null, delivery_message_status: null });
  item('a', 'SO-1', 2, 'PENDING', 0, { item_group: 'mattress' });
  const { status, body } = await send(['SO-1']);
  expect({ status, skipped: body.skipped, posted: posted.length, now: statusOf('SO-1') }).toEqual({ status: 200, skipped: [], posted: 1, now: 'Done Postage' });
});

it('an SO with its accessories in stock is sent and lands on Done Postage, which holds the stock', async () => {
  so('SO-1');
  item('a', 'SO-1', 2, 'READY', 2);
  const { status, body } = await send(['SO-1']);
  expect({ status, skipped: body.skipped, sent: body.sent.map((s) => s.docNos), posted: posted.length, now: statusOf('SO-1') })
    .toEqual({ status: 200, skipped: [], sent: [['SO-1']], posted: 1, now: 'Done Postage' });
});

it('an SO short of stock is not sent, and the answer names each item and how many are missing', async () => {
  so('SO-1');
  item('a', 'SO-1', 3, 'PARTIAL', 1);
  item('b', 'SO-1', 2, 'PENDING', 0);
  item('c', 'SO-1', 1, 'READY', 1);
  so('SO-2');
  item('d', 'SO-2', 1, 'READY', 1);
  const { body } = await send(['SO-1', 'SO-2']);
  expect(body.skipped).toEqual([{ docNo: 'SO-1', reason: 'postage_short', detail: 'short of Pillow a x2, Pillow b x2' }]);
  expect(body.sent.map((s) => s.docNos)).toEqual([['SO-2']]);
  expect(posted).toHaveLength(1);
  expect([statusOf('SO-1'), statusOf('SO-2')]).toEqual(['To Send Postage', 'Done Postage']);
});

it('a quantity raised after the last allocation counts as short', async () => {
  so('SO-1');
  item('a', 'SO-1', 3, 'READY', 1);
  expect((await send(['SO-1'])).body.skipped).toMatchObject([{ detail: 'short of Pillow a x2' }]);
  expect(posted).toEqual([]);
});

it.each<[string, () => void, string]>([
  ['large goods were added', () => { item('b', 'SO-1', 1, 'READY', 1, { item_group: 'sofa' }); }, 'not in Postage Planning any more, refresh the page'],
  ['it was converted to postage', () => { tables.mfg_sales_orders![0]!.postage_converted_at = '2026-12-28T02:00:00Z'; }, 'not in Postage Planning any more, refresh the page'],
  ['it is on hold', () => { tables.mfg_sales_orders![0]!.on_hold = true; }, 'on hold'],
  ['it has no Processing Date', () => { tables.mfg_sales_orders![0]!.processing_date = null; }, 'no Processing Date, so no stock is set aside'],
])('not sent when %s', async (_name, change, detail) => {
  so('SO-1');
  item('a', 'SO-1', 1, 'READY', 1);
  change();
  expect((await send(['SO-1'])).body.skipped).toEqual([{ docNo: 'SO-1', reason: 'postage_not_open', detail }]);
  expect(posted).toEqual([]);
});

it('nothing is sent when the stock cannot be read', async () => {
  so('SO-1');
  item('a', 'SO-1', 1, 'READY', 1);
  const { status, body } = await send(['SO-1'], 'mfg_sales_order_items');
  expect(status).toBe(500);
  expect(body.reason).toContain('Nothing was sent');
  expect(posted).toEqual([]);
  expect(statusOf('SO-1')).toBe('To Send Postage');
});
