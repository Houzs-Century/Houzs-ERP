import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

import { fakeSb } from '../lib/fake-postgrest';
import { todayMyt } from '../lib/my-time';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));

const { default: deliveryMessages } = await import('./delivery-messages');

const CONNECT = { CONNECT_WEBHOOK_URL: 'https://connect.test', CONNECT_WEBHOOK_KEY: 'k', PUBLIC_APP_URL: 'https://erp.test' };
const driverInfo = { driverName: 'Driver A', driverContact: '+60120000000', driverIc: '', carPlate: 'VQE 9058', deliveryTime: 'about 2:40 PM' };

function app() {
  const sb = fakeSb({
    mfg_sales_orders: ['SO-1', 'SO-2'].map((doc_no) => ({ doc_no, debtor_name: 'Test', phone: '+60123456789', company_id: 1, status: 'CONFIRMED', customer_delivery_date: todayMyt(), delivery_message_status: 'Done Driver Information' })),
    mfg_sales_orders_with_payment_totals: [],
    app_config: [],
    wa_message_log: [],
  });
  const h = new Hono<{ Variables: Record<string, unknown> }>();
  h.use('*', async (c, next) => {
    for (const [k, v] of Object.entries({ supabase: sb, user: { id: 'u1' }, companyId: 1, allowedCompanyIds: [1], companies: [{ id: 1, code: 'HOUZS' }] })) c.set(k, v);
    await next();
  });
  h.route('/', deliveryMessages);
  return h;
}

const post = (body: object, env: object) =>
  app().request('/send', { method: 'POST', body: JSON.stringify({ kind: 'driver_info', driverInfo, routeChangeDate: todayMyt(), docNos: ['SO-1'], ...body }) }, env);

describe('a new time after a route change', () => {
  afterEach(() => vi.unstubAllGlobals());
  const connect = () => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ triggered: ['Driver Info'] }), { status: 200 }));
    vi.stubGlobal('fetch', fetched);
    return fetched;
  };

  it('is off unless the switch is exactly "true", and then nothing leaves the ERP', async () => {
    const fetched = connect();
    for (const v of [undefined, '', 'false', '1']) {
      const env = { ...CONNECT, ROUTE_CHANGE_SEND_ENABLED: v };
      expect(await (await app().request('/route-change', {}, env)).json()).toEqual({ on: false });
      expect((await post({}, env)).status).toBe(403);
    }
    expect(fetched).not.toHaveBeenCalled();
  });

  it('shows as off when Houzs Connect is not set up', async () => {
    expect(await (await app().request('/route-change', {}, { ROUTE_CHANGE_SEND_ENABLED: 'true' })).json()).toEqual({ on: false });
  });

  it('switched on, sends one order the Driver Info message with the new time', async () => {
    const fetched = connect();
    const res = await post({}, { ...CONNECT, ROUTE_CHANGE_SEND_ENABLED: 'true' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sent: [{ docNos: ['SO-1'] }], failed: [] });
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetched.mock.calls[0]![1].body)).attributes).toMatchObject({ delivery_time: 'about 2:40 PM', drivers_name: 'Driver A' });
  });

  it('refuses a day that has passed, and an order dated another day than the run', async () => {
    const fetched = connect();
    const env = { ...CONNECT, ROUTE_CHANGE_SEND_ENABLED: 'true' };
    expect((await post({ routeChangeDate: todayMyt(-1) }, env)).status).toBe(400);
    expect(await (await post({ routeChangeDate: todayMyt(1) }, env)).json()).toMatchObject({ sent: [], skipped: [{ docNo: 'SO-1', reason: 'date_differs' }] });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('refuses two orders in one press, and any other message', async () => {
    const fetched = connect();
    const env = { ...CONNECT, ROUTE_CHANGE_SEND_ENABLED: 'true' };
    expect((await post({ docNos: ['SO-1', 'SO-2'] }, env)).status).toBe(400);
    expect((await post({ kind: 'delivery' }, env)).status).toBe(400);
    expect(fetched).not.toHaveBeenCalled();
  });
});
