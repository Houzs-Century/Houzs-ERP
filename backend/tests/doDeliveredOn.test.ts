// The office gives the day a delivery was delivered together with Delivered
// (owner 2027-01-02). The sales invoice is raised right after the status write
// and dated by that day, so the day has to be in the same write: pressed in
// January for a December delivery, it must be December's sale.
//
// Drives the REAL status PATCH and the REAL panel read over the shared fake
// PostgREST; only the three steps that follow the write are stubbed, to see
// what the delivery order looked like when each of them ran.
import { Hono, type Context } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb } from '../src/scm/lib/fake-postgrest';

const TODAY = '2027-01-02';
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
const after: Array<[string, unknown]> = [];
const sawDay = (step: string) => { after.push([step, tables.delivery_orders![0]!.customer_delivered_date]); };

vi.mock('../src/scm/middleware/auth', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock('../src/scm/lib/my-time', async (orig) => ({ ...(await orig<Record<string, unknown>>()), todayMyt: () => TODAY }));
vi.mock('../src/scm/lib/delivery-order-sos', async (orig) => ({ ...(await orig<Record<string, unknown>>()), syncSosOnDelivery: async () => sawDay('order') }));
vi.mock('../src/scm/lib/pod-delivered-message', async (orig) => ({ ...(await orig<Record<string, unknown>>()), maybeSendPodDeliveredWhatsApp: async () => sawDay('message') }));
vi.mock('../src/scm/lib/delivery-invoice-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), runDeliveryInvoiceBestEffort: async () => sawDay('invoice') }));

const { patchDeliveryOrderStatusHandler } = await import('../src/scm/routes/delivery-orders-mfg');
const { doDeliveryIssues } = await import('../src/scm/routes/delivery-issues');
const { SCM_SYSTEM_STAFF_ID } = await import('../src/scm/middleware/auth');

const PHOTO = 'slips/door.jpg';
beforeEach(() => {
  after.length = 0;
  tables = {
    delivery_orders: [{
      id: 'do-1', do_number: 'DO-1', company_id: 1, status: 'LOADED', so_doc_no: 'SO-1', driver_id: 'drv-7', updated_at: '2026-12-28T01:00:00Z',
      do_date: '2026-12-28', customer_delivery_date: '2026-12-29', amended_delivery_date: null, customer_delivered_date: null,
      pod_r2_key: null, pod_photo_keys: [],
    }],
    delivery_order_crew: [{ do_id: 'do-1', driver_1_id: 'drv-7', driver_2_id: null, helper_1_id: null, helper_2_id: null }],
    drivers: [{ id: 'drv-7', user_id: 7 }], helpers: [],
    mfg_sales_orders: [{ doc_no: 'SO-1', company_id: 1, status: 'SHIPPED', amended_delivery_date: null }],
    acc_company_settings: [{ company_id: 1, delivery_invoice_flow_enabled: true, delivery_invoice_flow_from: '2026-12-26' }],
    pending_slip_uploads: [{ id: 'slip-1', r2_key: PHOTO, status: 'uploaded', promoted_to_order_id: null, staff_id: SCM_SYSTEM_STAFF_ID, company_id: 1 }],
  };
});

const OFFICE = { id: 9, name: 'Ops', position_name: 'Logistic Admin', department_name: 'Operation', permissions_set: new Set(['scm.access']), position_capabilities: [] };
const DRIVER = { id: 7, name: 'Driver', position_name: 'Driver', department_name: 'Operation', permissions_set: new Set<string>(), position_capabilities: ['scm.do.dispatch'] };

function app(who: typeof OFFICE | typeof DRIVER) {
  const a = new Hono();
  a.use('*', async (c: Context, next) => {
    c.set('supabase' as never, fakeSb(tables) as never);
    c.set('companyId' as never, 1 as never);
    c.set('allowedCompanyIds' as never, [1] as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, who as never);
    if (who === DRIVER) c.set('scmWriteBypassed' as never, true as never);
    await next();
  });
  a.patch('/delivery-orders-mfg/:id/status', patchDeliveryOrderStatusHandler as never);
  a.route('/delivery-orders-mfg', doDeliveryIssues as never);
  return a;
}
const press = (who: typeof OFFICE | typeof DRIVER, body: Row = {}) => app(who).request('/delivery-orders-mfg/do-1/status', {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'DELIVERED', podKey: PHOTO, podKeys: [PHOTO], ...body }),
});
const theDo = () => tables.delivery_orders![0]!;

describe('Delivered with the day it was delivered', () => {
  test('the day is in before the order, the customer\'s message and the invoice read it', async () => {
    const res = await press(OFFICE, { deliveredOn: '2026-12-29' });
    expect(res.status).toBe(200);
    expect(theDo()).toMatchObject({ status: 'DELIVERED', customer_delivered_date: '2026-12-29', pod_r2_key: PHOTO });
    expect(after).toEqual([['order', '2026-12-29'], ['message', '2026-12-29'], ['invoice', '2026-12-29']]);
    const log = tables.entity_audit_log!.at(-1)!;
    expect(log.field_changes).toContainEqual({ field: 'customerDeliveredDate', from: null, to: '2026-12-29' });
  });

  test('a day given now replaces one given before', async () => {
    theDo().customer_delivered_date = '2026-12-28';
    expect((await press(OFFICE, { deliveredOn: '2026-12-30' })).status).toBe(200);
    expect(theDo().customer_delivered_date).toBe('2026-12-30');
  });

  test('no day sent: today, and a day given before stays', async () => {
    expect((await press(OFFICE)).status).toBe(200);
    expect(theDo().customer_delivered_date).toBe(TODAY);
    Object.assign(theDo(), { status: 'LOADED', customer_delivered_date: '2026-12-29' });
    expect((await press(OFFICE)).status).toBe(200);
    expect(theDo().customer_delivered_date).toBe('2026-12-29');
  });

  test('a wrong day is refused in words before anything is written, the photo included', async () => {
    for (const [deliveredOn, words] of [
      ['2027-01-03', 'The day it was delivered cannot be after today.'],
      ['2026-12-27', 'This delivery order is dated 2026/12/28, so it cannot have been delivered before that.'],
      ['', 'Pick the day it was delivered.'],
    ]) {
      const res = await press(OFFICE, { deliveredOn });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_delivered_on', reason: words });
    }
    expect(theDo()).toMatchObject({ status: 'LOADED', customer_delivered_date: null, pod_photo_keys: [] });
    expect(tables.pending_slip_uploads![0]!.status).toBe('uploaded');
    expect(after).toEqual([]);
  });

  test('the driver presses as before, and cannot give another day', async () => {
    const refused = await press(DRIVER, { deliveredOn: '2026-12-29' });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: 'office_only' });
    expect(theDo().status).toBe('LOADED');
    expect((await press(DRIVER)).status).toBe(200);
    expect(theDo()).toMatchObject({ status: 'DELIVERED', customer_delivered_date: TODAY });
  });

  test('a day sent with another status is not kept', async () => {
    expect((await press(OFFICE, { status: 'IN_TRANSIT', deliveredOn: '2026-12-29' })).status).toBe(200);
    expect(theDo()).toMatchObject({ status: 'IN_TRANSIT', customer_delivered_date: null });
  });
});

describe('GET /:id/problem-flow — the "Delivered on" box', () => {
  const box = async (who: typeof OFFICE | typeof DRIVER) => {
    const res = await app(who).request('/delivery-orders-mfg/DO-1/problem-flow');
    expect(res.status).toBe(200);
    return ((await res.json()) as { deliveredOn: unknown }).deliveredOn;
  };

  test('the office has to pick the day once the delivery\'s day has passed', async () => {
    expect(await box(OFFICE)).toEqual({ day: null, min: '2026-12-28', max: TODAY, invoiceFrom: '2026-12-26' });
  });

  test('its order moved to a later day: it opens with today', async () => {
    tables.mfg_sales_orders![0]!.amended_delivery_date = TODAY;
    expect(await box(OFFICE)).toMatchObject({ day: TODAY });
  });

  test('the driver\'s phone has no box', async () => {
    expect(await box(DRIVER)).toBeNull();
  });
});
