import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb, POSTAGE_ON, type Row } from '../lib/fake-postgrest';
import type { SoParcel } from '../lib/so-parcels';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(), SCM_SYSTEM_STAFF_ID: 'sys' }));
const outOfScope = vi.hoisted(() => vi.fn(async () => false));
vi.mock('../lib/salesScope', async (orig) => ({ ...(await orig<Record<string, unknown>>()), soDocOutOfScope: outOfScope }));
const { soLiveLorries } = await import('./so-live-lorries');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const doRow = (n: number, over: Row = {}): Row => ({
  id: id(n), do_number: `DO-${n}`, delivery_type: 'POSTAGE', company_id: 1, so_doc_no: 'SO-1', status: 'IN_TRANSIT',
  created_at: `2026-12-20T00:00:${String(n).padStart(2, '0')}Z`, delivered_at: null, courier_tracking_no: `SPX${n}`, ...over,
});
const line = (n: number, so: string, over: Row = {}): Row => ({
  id: `l-${n}-${so}`, delivery_order_id: id(n), so_item_id: `soi-${so}`, company_id: 1, line_no: 1, item_code: 'PILLOW', description: `Pillow of ${so}`, qty: 2, ...over,
});
const answer = (n: number, over: Row = {}): Row => ({
  doId: id(n), courier: 'SPX', trackingNo: `SPX${n}`, status: 'DELIVERING', statusLabel: 'Delivering', statusAt: '2026-12-26T01:00:00Z',
  bookedAt: '2026-12-24T01:00:00Z', expectedDelivery: { from: '2026-12-26', to: '2026-12-27' }, steps: [{ status: 'DELIVERING', statusLabel: 'Delivering', at: '2026-12-26T01:00:00Z' }], ...over,
});

let tables: Record<string, Row[]>;
beforeEach(() => {
  outOfScope.mockResolvedValue(false);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  tables = {
    app_config: [POSTAGE_ON],
    mfg_sales_orders: [{ doc_no: 'SO-1', company_id: 1 }, { doc_no: 'SO-9', company_id: 2 }],
    mfg_sales_order_items: [{ id: 'soi-SO-1', doc_no: 'SO-1', company_id: 1 }, { id: 'soi-SO-2', doc_no: 'SO-2', company_id: 1 }],
    delivery_orders: [doRow(1)],
    delivery_order_items: [line(1, 'SO-1')],
  };
});

type Tms = { fetch: ReturnType<typeof vi.fn> };
const tmsSays = (parcels: Row[]): Tms => ({ fetch: vi.fn(async () => Response.json({ parcels })) });
async function get(env: { TMS?: Tms; ERP_SERVICE_TOKEN?: string } = {}, so = 'SO-1') {
  const vars: Record<string, unknown> = {
    supabase: fakeSb(tables), companyId: 1, allowedCompanyIds: [1], user: { id: 'staff' },
    houzsUser: { id: 1, name: 'Mei', permissions: ['*'], permissions_set: new Set(['*']), position_capabilities: [] },
  };
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => { for (const [k, x] of Object.entries(vars)) c.set(k as keyof Variables, x as Variables[keyof Variables]); await next(); });
  app.route('/', soLiveLorries);
  const res = await app.request(`/${so}/parcels`, {}, env as unknown as Env);
  return { status: res.status, parcels: (await res.json<{ parcels?: SoParcel[] }>()).parcels ?? [] };
}

describe('the SPX parcels of a sales order', () => {
  test('while postage by SPX is turned off the SO page gets no parcels and the TMS is not asked', async () => {
    tables.app_config = [];
    const tms = tmsSays([answer(1)]);
    expect(await get({ TMS: tms, ERP_SERVICE_TOKEN: 't' })).toEqual({ status: 200, parcels: [] });
    expect(tms.fetch).not.toHaveBeenCalled();
  });

  test('the steps come from the TMS, asked with the key and the company of the SO', async () => {
    const TMS = tmsSays([answer(1)]);
    const { parcels } = await get({ TMS, ERP_SERVICE_TOKEN: 'k' });
    expect(parcels).toEqual([{
      ...answer(1), trackingUrl: null, doNumber: 'DO-1', fromCourier: true, items: [{ name: 'Pillow of SO-1', qty: 2, otherSo: null }],
    }]);
    const [url, init] = TMS.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://tms.internal/internal/erp/parcel-steps?ids=${id(1)}`);
    expect(init.headers).toEqual({ Authorization: 'Bearer k', 'X-Company-Id': '1' });
  });

  test('without the TMS the parcel still shows, with the status of its DO', async () => {
    const down: Tms = { fetch: vi.fn(async () => { throw new Error('down'); }) };
    const refused: Tms = { fetch: vi.fn(async () => Response.json({ error: 'server_error' }, { status: 500 })) };
    for (const env of [{}, { TMS: tmsSays([answer(1)]) }, { TMS: down, ERP_SERVICE_TOKEN: 'k' }, { TMS: refused, ERP_SERVICE_TOKEN: 'k' }]) {
      const r = await get(env);
      expect(r.status).toBe(200);
      expect(r.parcels[0]).toMatchObject({ fromCourier: false, status: 'IN_TRANSIT', trackingNo: 'SPX1', steps: [], expectedDelivery: null });
    }
    tables.delivery_orders = [doRow(1, { status: 'LOADED' }), doRow(2, { status: 'DELIVERED', delivered_at: '2026-12-27T03:00:00Z' })];
    const r = await get();
    expect(r.parcels.map((p) => [p.status, p.statusAt])).toEqual([['BOOKED', null], ['DELIVERED', '2026-12-27T03:00:00Z']]);
  });

  test('without the TMS a problem that SPX reported is still a problem', async () => {
    tables.delivery_orders = [doRow(1, { status: 'LOADED', courier_status: 'PROBLEM', courier_status_at: '2026-12-26T01:00:00Z' })];
    expect((await get()).parcels[0]).toMatchObject({ fromCourier: false, status: 'PROBLEM', statusLabel: 'Problem', statusAt: '2026-12-26T01:00:00Z' });
  });

  test('only postage DOs that SPX accepted: no draft, no cancelled DO, no lorry DO', async () => {
    tables.delivery_orders = [doRow(1, { status: 'DRAFT' }), doRow(2, { status: 'CANCELLED' }), doRow(3, { delivery_type: 'LORRY' }), doRow(4, { delivery_type: null })];
    tables.delivery_order_items = [1, 2, 3, 4].map((n) => line(n, 'SO-1'));
    const TMS = tmsSays([]);
    expect((await get({ TMS, ERP_SERVICE_TOKEN: 'k' })).parcels).toEqual([]);
    expect(TMS.fetch).not.toHaveBeenCalled();
  });

  test('a parcel that another SO started also shows here, and names whose goods are whose', async () => {
    tables.delivery_orders = [doRow(1, { so_doc_no: 'SO-2' })];
    tables.delivery_order_items = [line(1, 'SO-1'), line(1, 'SO-2', { line_no: 2 })];
    const { parcels } = await get();
    expect(parcels[0]!.items).toEqual([{ name: 'Pillow of SO-1', qty: 2, otherSo: null }, { name: 'Pillow of SO-2', qty: 2, otherSo: 'SO-2' }]);
  });

  test('more than 20 parcels are asked in batches of 20', async () => {
    tables.delivery_orders = Array.from({ length: 21 }, (_, i) => doRow(i + 1));
    tables.delivery_order_items = Array.from({ length: 21 }, (_, i) => line(i + 1, 'SO-1'));
    const TMS = tmsSays([]);
    expect((await get({ TMS, ERP_SERVICE_TOKEN: 'k' })).parcels).toHaveLength(21);
    expect(TMS.fetch.mock.calls.map((c) => String(c[0]).split('ids=')[1]!.split(',').length)).toEqual([20, 1]);
  });

  test('an SO of another company, or one this salesperson may not see, is not found and the TMS is not asked', async () => {
    const TMS = tmsSays([answer(1)]);
    expect((await get({ TMS, ERP_SERVICE_TOKEN: 'k' }, 'SO-9')).status).toBe(404);
    outOfScope.mockResolvedValue(true);
    expect((await get({ TMS, ERP_SERVICE_TOKEN: 'k' })).status).toBe(404);
    expect(TMS.fetch).not.toHaveBeenCalled();
  });
});
