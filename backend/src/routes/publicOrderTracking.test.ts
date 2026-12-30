import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../types';
import { fakeSb, type Row } from '../scm/lib/fake-postgrest';
import type { CustomerTracking } from '../scm/lib/customer-tracking';

let tables: Record<string, Row[]>;
const attempt = vi.hoisted(() => vi.fn(async (): Promise<Row> => ({ allowed: true })));
vi.mock('../services/authAttempts', async (orig) => ({ ...(await orig<Record<string, unknown>>()), reserveAuthAttempt: attempt }));
vi.mock('../db/supabase', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getSupabaseService: () => fakeSb(tables) }));
const { publicOrderTracking } = await import('./publicOrderTracking');

const CODE = 'q3J8vN2xT0aBcD4eFgH5iw';
const OWNER = { companyId: 1, soNumber: 'SO-1' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const lorry = (n: number, over: Row = {}): Row => ({
  id: id(n), do_number: `DO-${n}`, delivery_type: null, company_id: 1, so_doc_no: 'SO-1', status: 'LOADED', created_at: `2026-12-20T00:00:0${n}Z`,
  time_range: '10am - 1pm', amended_delivery_date: null, departure_at: null, arrival_at: null, delivered_at: null, customer_delivered_date: null,
  courier_tracking_no: null, courier_status: null, courier_status_at: null, ...over,
});
const parcel = (n: number, over: Row = {}): Row => lorry(n, { delivery_type: 'POSTAGE', status: 'IN_TRANSIT', time_range: null, courier_tracking_no: `SPX${n}`, courier_status: 'IN_TRANSIT', courier_status_at: '2026-12-29T02:00:00Z', ...over });
const line = (n: number, item: string, over: Row = {}): Row => ({ id: `l-${n}-${item}`, delivery_order_id: id(n), so_item_id: `soi-${item}`, company_id: 1, line_no: 1, item_group: 'sofa', item_code: item, description: `The ${item}`, qty: 1, ...over });
const soItem = (item: string, over: Row = {}): Row => ({ id: `soi-${item}`, doc_no: 'SO-1', company_id: 1, line_no: 1, cancelled: false, item_group: 'sofa', item_code: item, description: `The ${item}`, qty: 1, ...over });
const step = (status: string, at: string) => ({ status, statusLabel: `staff ${status}`, customerLabel: 'x', at });
const tmsParcel = (n: number, status: string, over: Row = {}): Row => ({
  doId: id(n), courier: 'SPX', trackingNo: `SPX${n}`, status, statusLabel: `staff ${status}`, statusAt: '2026-12-29T02:00:00Z', bookedAt: '2026-12-28T02:00:00Z',
  expectedDelivery: { from: '2026-12-31', to: '2027-01-02' }, steps: [step('BOOKED', '2026-12-28T02:00:00Z'), step(status, '2026-12-29T02:00:00Z')], ...over,
});

type Answer = () => Response | Promise<Response>;
const ok = (body: unknown): Answer => () => Response.json(body as Row);
const down: Answer = () => { throw new Error('down'); };
const revoked: Answer = () => Response.json({ error: 'unknown_link', message: 'x' }, { status: 404 });
let kv: Map<string, string>;
let tms: ReturnType<typeof vi.fn>;
function env(link: Answer, parcels: Answer): Env {
  tms = vi.fn(async (url: string) => (url.includes('/tracking-links') ? link() : parcels()));
  return {
    TMS: { fetch: tms }, ERP_SERVICE_TOKEN: 'k',
    SESSION_CACHE: {
      get: async (k: string) => JSON.parse(kv.get(k) ?? 'null') as unknown,
      put: async (k: string, v: string) => { kv.set(k, v); },
      delete: async (k: string) => { kv.delete(k); },
    },
  } as unknown as Env;
}
async function open(link: Answer = ok(OWNER), parcels: Answer = ok({ parcels: [] }), code = CODE) {
  const app = new Hono<{ Bindings: Env }>();
  app.route('/t', publicOrderTracking);
  const res = await app.request(`/t/${code}`, { headers: { 'CF-Connecting-IP': '1.2.3.4' } }, env(link, parcels));
  const text = await res.text();
  return { status: res.status, text, res, page: JSON.parse(text) as CustomerTracking & { error?: string } };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-30T04:00:00Z'), toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  attempt.mockResolvedValue({ allowed: true });
  kv = new Map();
  tables = {
    mfg_sales_orders: [{ doc_no: 'SO-1', company_id: 1, status: 'CONFIRMED', customer_state: 'Selangor', customer_country: 'Malaysia', amended_delivery_date: '2026-12-31', customer_delivery_date: '2026-12-25', debtor_name: 'Tan Mei Ling', phone: '0125554471', address1: '12 Jalan Bunga', total_sen: 459900 }],
    mfg_sales_order_items: [soItem('SOFA', { unit_price_sen: 459900 }), soItem('LAMP')],
    delivery_orders: [lorry(1), parcel(2)],
    delivery_order_items: [line(1, 'SOFA'), line(2, 'LAMP')],
  };
});

describe('the page of one SO', () => {
  test('its lorry delivery and its parcel, asked with the key and the company of the link', async () => {
    const { status, page, res } = await open(ok(OWNER), ok({ parcels: [tmsParcel(2, 'DELIVERING')] }));
    expect(status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(page).toEqual({
      soNumber: 'SO-1', allDelivered: false, waiting: [],
      lorries: [{ step: 'scheduled', at: null, date: '2026-12-31', timeRange: '10am - 1pm', items: [{ name: 'The SOFA', qty: 1 }] }],
      parcels: [{
        courier: 'SPX', trackingNo: 'SPX2', trackingUrl: null, stage: 'out_for_delivery', at: '2026-12-29T02:00:00Z', expectedDelivery: { from: '2026-12-31', to: '2027-01-02' },
        steps: [{ stage: 'preparing', at: '2026-12-28T02:00:00Z' }, { stage: 'out_for_delivery', at: '2026-12-29T02:00:00Z' }],
        items: [{ name: 'The LAMP', qty: 1, otherSo: null }],
      }],
    });
    const [url, init] = tms.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://tms.internal/internal/erp/tracking-links?code=${CODE}`);
    expect(init.headers).toEqual({ Authorization: 'Bearer k' });
  });

  test('no name, phone, address, price, DO number or staff words leave the ERP', async () => {
    const { text } = await open(ok(OWNER), ok({ parcels: [tmsParcel(2, 'PROBLEM', { statusLabel: 'Parcel lost' })] }));
    for (const secret of ['Tan Mei Ling', '0125554471', 'Jalan', '459900', 'DO-1', 'DO-2', id(1), id(2), 'lost', 'PROBLEM', 'staff']) expect(text).not.toContain(secret);
  });

  test('a parcel in trouble is only delayed: no day, and no trouble among its steps', async () => {
    const { page } = await open(ok(OWNER), ok({ parcels: [tmsParcel(2, 'PROBLEM')] }));
    expect(page.parcels[0]).toMatchObject({ stage: 'delayed', at: null, expectedDelivery: null, steps: [{ stage: 'preparing' }] });
  });

  test.each([
    ['on the way', 'IN_TRANSIT', 'https://spx.test/t/SPX2', 'https://spx.test/t/SPX2'],
    ['in trouble, as that page names the trouble', 'PROBLEM', 'https://spx.test/t/SPX2', null],
    ['on the way with an address that is not https', 'IN_TRANSIT', 'javascript:alert(1)', null],
  ])("the courier's own page of a parcel %s", async (_name, status, trackingUrl, shown) => {
    const { page, text } = await open(ok(OWNER), ok({ parcels: [tmsParcel(2, status, { trackingUrl })] }));
    expect(page.parcels[0]!.trackingUrl).toBe(shown);
    expect(text.includes(trackingUrl)).toBe(shown !== null);
  });

  test('goods of another SO in the parcel carry that SO, and its lorry goods stay off this page', async () => {
    tables.mfg_sales_order_items!.push(soItem('RUG', { doc_no: 'SO-2' }));
    tables.delivery_order_items!.push(line(2, 'RUG', { line_no: 2 }), line(1, 'RUG', { line_no: 2 }));
    const { page } = await open();
    expect(page.parcels[0]!.items).toEqual([{ name: 'The LAMP', qty: 1, otherSo: null }, { name: 'The RUG', qty: 1, otherSo: 'SO-2' }]);
    expect(page.lorries[0]!.items).toEqual([{ name: 'The SOFA', qty: 1 }]);
  });

  test('goods on no delivery wait; service lines are not goods, and a cancelled parcel gives its goods back', async () => {
    tables.mfg_sales_order_items!.push(soItem('SVC-DELIVERY', { item_group: 'service' }));
    tables.delivery_orders = [lorry(1), parcel(2, { courier_status: 'CANCELLED' })];
    const { page } = await open();
    expect(page.parcels).toEqual([]);
    expect(page.waiting).toEqual([{ name: 'The LAMP', qty: 1 }]);
  });

  test('a lorry DO in draft is scheduled, unless another DO took its goods', async () => {
    tables.delivery_orders = [lorry(1, { status: 'DRAFT' }), parcel(2)];
    expect((await open()).page.lorries).toHaveLength(1);
    tables.delivery_orders = [lorry(1, { status: 'DRAFT' }), parcel(2), lorry(3)];
    tables.delivery_order_items!.push(line(3, 'SOFA'));
    expect((await open()).page.lorries).toHaveLength(1);
  });

  test('a lorry DO without SO lines counts by its SO and its item codes', async () => {
    tables.delivery_order_items = [line(1, 'SOFA', { so_item_id: null }), line(2, 'LAMP')];
    const { page } = await open();
    expect(page.lorries[0]!.items).toEqual([{ name: 'The SOFA', qty: 1 }]);
    expect(page.waiting).toEqual([]);
  });

  test('a draft lorry DO lists only the goods and quantities no other DO took', async () => {
    tables.mfg_sales_order_items = [soItem('SOFA'), soItem('LAMP', { qty: 3 })];
    tables.delivery_orders = [lorry(1, { status: 'DRAFT' }), parcel(2)];
    tables.delivery_order_items = [line(1, 'SOFA'), line(1, 'LAMP', { qty: 3, line_no: 2 }), line(2, 'LAMP', { qty: 2 })];
    const { page } = await open();
    expect(page.lorries[0]!.items).toEqual([{ name: 'The SOFA', qty: 1 }, { name: 'The LAMP', qty: 1 }]);
    expect(page.parcels[0]!.items).toEqual([{ name: 'The LAMP', qty: 2, otherSo: null }]);
    expect(page.waiting).toEqual([]);
  });

  test('a DO line without an SO line covers every SO line of that item', async () => {
    tables.mfg_sales_order_items = [soItem('SOFA'), soItem('SOFA', { id: 'soi-SOFA-2' })];
    tables.delivery_orders = [lorry(1, { status: 'DELIVERED', customer_delivered_date: '2026-12-29' })];
    tables.delivery_order_items = [line(1, 'SOFA', { so_item_id: null, qty: 2 })];
    expect((await open()).page).toMatchObject({ allDelivered: true, waiting: [], lorries: [{ items: [{ name: 'The SOFA', qty: 2 }] }] });
  });

  test('the lorry steps follow the taps of today only', async () => {
    const stepOf = async (over: Row) => { tables.delivery_orders = [lorry(1, over), parcel(2)]; return (await open()).page.lorries[0]; };
    expect(await stepOf({ status: 'IN_TRANSIT', departure_at: '2026-12-30T01:00:00Z' })).toMatchObject({ step: 'on_the_way', at: '2026-12-30T01:00:00Z', timeRange: null });
    expect(await stepOf({ status: 'IN_TRANSIT', departure_at: '2026-12-30T01:00:00Z', arrival_at: '2026-12-30T02:00:00Z' })).toMatchObject({ step: 'arrived', at: '2026-12-30T02:00:00Z' });
    expect(await stepOf({ status: 'IN_TRANSIT', departure_at: '2026-12-28T01:00:00Z', arrival_at: '2026-12-28T02:00:00Z' })).toMatchObject({ step: 'scheduled' });
    expect(await stepOf({ status: 'DELIVERED', delivered_at: '2026-12-29T17:00:00Z' })).toMatchObject({ step: 'delivered', date: '2026-12-30' });
  });

  test('no day is promised when it is past, or when the day is only the ship-out day', async () => {
    tables.delivery_orders![0]!.amended_delivery_date = '2026-12-29';
    expect((await open()).page.lorries[0]).toMatchObject({ date: null, timeRange: null });
    tables.delivery_orders![0]!.amended_delivery_date = null;
    tables.mfg_sales_orders![0]!.customer_state = 'Sabah';
    expect((await open()).page.lorries[0]).toMatchObject({ date: null, timeRange: null });
  });
});

describe('a lorry delivery nobody marked', () => {
  const first = async (over: Row, so: Row = {}) => {
    tables.delivery_orders = [lorry(1, over)];
    tables.mfg_sales_order_items = [soItem('SOFA')];
    Object.assign(tables.mfg_sales_orders![0]!, so);
    const { status, page } = await open();
    return { status, allDelivered: page.allDelivered, lorry: page.lorries?.[0] };
  };
  const passed = { amended_delivery_date: '2026-12-29' };

  test('is delivered once its day has passed with a driver on it, or on its crew', async () => {
    expect(await first({ driver_id: 'dr-1' }, passed)).toMatchObject({ allDelivered: true, lorry: { step: 'delivered', date: '2026-12-29' } });
    tables.delivery_order_crew = [{ do_id: id(1), company_id: 1, driver_1_id: null, driver_2_id: null, driver_1_name: 'Ali', driver_2_name: null }];
    expect((await first({})).lorry).toMatchObject({ step: 'delivered' });
  });

  test('is delivered when the SO is, driver or not', async () => {
    expect((await first({}, passed)).lorry).toMatchObject({ step: 'scheduled', date: null });
    expect((await first({}, { status: 'DELIVERED' })).lorry).toMatchObject({ step: 'delivered', date: '2026-12-29' });
  });

  test('is still to come on its day, while its DO has a later day, on a draft, and in East Malaysia', async () => {
    expect((await first({ driver_id: 'dr-1' }, { amended_delivery_date: '2026-12-30' })).lorry).toMatchObject({ step: 'scheduled', date: '2026-12-30' });
    expect((await first({ driver_id: 'dr-1', customer_delivery_date: '2026-12-31' }, passed)).lorry).toMatchObject({ step: 'scheduled', date: null });
    expect((await first({ driver_id: 'dr-1', status: 'DRAFT' })).lorry).toMatchObject({ step: 'scheduled' });
    expect((await first({ driver_id: 'dr-1' }, { customer_state: 'Sabah' })).lorry).toMatchObject({ step: 'scheduled', date: null });
  });

  test('ends the link 30 days after that day', async () => {
    expect((await first({ driver_id: 'dr-1' }, { amended_delivery_date: '2026-11-30' })).status).toBe(200);
    expect((await first({ driver_id: 'dr-1' }, { amended_delivery_date: '2026-11-29' })).status).toBe(404);
  });

  test('a failed visit takes back "arrived" and the day, and the day passing does not make it delivered', async () => {
    tables.delivery_issues = [{ id: 1, company_id: 1, delivery_order_id: id(1), not_delivered: true, reported_at: '2026-12-30T03:00:00Z' }];
    const today = { driver_id: 'dr-1', status: 'IN_TRANSIT', departure_at: '2026-12-30T01:00:00Z', arrival_at: '2026-12-30T02:00:00Z' };
    expect((await first(today, { amended_delivery_date: '2026-12-30' })).lorry).toMatchObject({ step: 'scheduled', at: null, date: null, timeRange: null });
    expect((await first({ ...today, arrival_at: '2026-12-30T03:30:00Z' })).lorry).toMatchObject({ step: 'arrived' });
    vi.setSystemTime(new Date('2027-01-02T04:00:00Z'));
    expect((await first(today, { status: 'DELIVERED' })).lorry).toMatchObject({ step: 'scheduled', date: null });
    expect((await first(today, { amended_delivery_date: '2027-01-03' })).lorry).toMatchObject({ step: 'scheduled', date: '2027-01-03' });
    vi.setSystemTime(new Date('2027-01-04T04:00:00Z'));
    expect((await first(today)).lorry).toMatchObject({ step: 'delivered', date: '2027-01-03' });
  });

  test('an issue on goods that did arrive is not a failed visit', async () => {
    tables.delivery_issues = [{ id: 1, company_id: 1, delivery_order_id: id(1), not_delivered: false, reported_at: '2026-12-29T03:00:00Z' }];
    expect((await first({ driver_id: 'dr-1' }, passed)).lorry).toMatchObject({ step: 'delivered' });
  });
});

describe('a link that does not work', () => {
  const finish = (lorryDay: string, parcelAt: string) => {
    tables.delivery_orders = [lorry(1, { status: 'DELIVERED', customer_delivered_date: lorryDay }), parcel(2, { status: 'DELIVERED', delivered_at: parcelAt, courier_status: 'DELIVERED', courier_status_at: parcelAt })];
  };

  test('30 days after the last delivery it still works, a day later it does not', async () => {
    finish('2026-11-20', '2026-11-30T02:00:00Z');
    expect((await open()).page).toMatchObject({ allDelivered: true });
    finish('2026-11-29', '2026-11-20T02:00:00Z');
    expect((await open()).status).toBe(404);
  });

  test('it keeps working while anything is still to come', async () => {
    finish('2026-10-01', '2026-10-01T02:00:00Z');
    tables.mfg_sales_order_items!.push(soItem('TABLE'));
    expect((await open()).page).toMatchObject({ allDelivered: false, waiting: [{ name: 'The TABLE', qty: 1 }] });
  });

  test('unknown, malformed, finished, cancelled and foreign links get one and the same answer', async () => {
    const answers = [await open(revoked), await open(ok(OWNER), ok({ parcels: [] }), 'short')];
    expect(tms).not.toHaveBeenCalled();
    answers.push(await open(ok({ companyId: 2, soNumber: 'SO-1' })));
    tables.mfg_sales_orders![0]!.status = 'CANCELLED';
    answers.push(await open());
    tables.mfg_sales_orders![0]!.status = 'CONFIRMED';
    finish('2026-10-01', '2026-10-01T02:00:00Z');
    answers.push(await open());
    expect(answers.map((a) => a.status)).toEqual([404, 404, 404, 404, 404]);
    expect(new Set(answers.map((a) => a.text)).size).toBe(1);
  });

  test('one visitor may ask only so often, and is stopped before the TMS is asked', async () => {
    attempt.mockResolvedValue({ allowed: false, retryAfterSec: 60 });
    expect((await open()).status).toBe(429);
    expect(tms).not.toHaveBeenCalled();
  });
});

describe('the TMS is down', () => {
  test('a page opened before keeps its lorry part, and the parcel shows what its DO says', async () => {
    await open();
    const { status, page } = await open(down, down);
    expect(status).toBe(200);
    expect(page.lorries).toHaveLength(1);
    expect(page.parcels[0]).toMatchObject({ stage: 'on_the_way', trackingNo: 'SPX2', steps: [] });
  });

  test('a link never opened before is not called invalid', async () => {
    expect(await open(down, down)).toMatchObject({ status: 503, page: { error: 'not_available' } });
    expect((await open(() => new Response('gone', { status: 404 }), down)).status).toBe(503);
  });

  test('a revoked link is forgotten, so it does not come back while the TMS is down', async () => {
    await open();
    expect((await open(revoked)).status).toBe(404);
    expect((await open(down, down)).status).toBe(503);
  });

  test('a failed read of our own data says try again, never what failed', async () => {
    tables = new Proxy(tables, { get: () => { throw new Error('secret table'); } });
    const r = await open();
    expect(r.status).toBe(503);
    expect(r.text).not.toContain('secret');
  });
});
