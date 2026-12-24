import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';

import { fakeSb } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

const LONG = 'x'.repeat(152);
const FULL = 'y'.repeat(150);
const SO = 'HC-SO-2612-001';

const seed = () => Object.assign(
  fakeSb({
    delivery_orders: [
      { id: 'do-1', do_number: 'DO-1', status: 'DRAFT', company_id: 1, debtor_name: 'Alice', address1: 'Old road', address2: null, note: null },
      { id: 'do-old', do_number: 'DO-2', status: 'DRAFT', company_id: 1, debtor_name: 'Bob', address1: 'Old road', address2: LONG, note: null },
    ],
    delivery_order_items: [], delivery_returns: [], delivery_return_items: [], sales_invoices: [], entity_audit_log: [],
    mfg_sales_orders: [{ doc_no: SO, company_id: 1, status: 'CONFIRMED', on_hold: false, debtor_code: 'C-1', debtor_name: 'Alice', address1: 'Jalan 1', address2: LONG }],
    mfg_sales_order_items: [{
      id: 'sl-1', doc_no: SO, company_id: 1, item_code: 'MATT-1', item_group: 'MATTRESS', description: 'Mattress', uom: 'UNIT', qty: 1,
      unit_price_sen: 100, unit_cost_sen: 0, discount_sen: 0, variants: {}, cancelled: false, warehouse_id: 'wh-1', photo_urls: [],
      debtor_code: 'C-1', debtor_name: 'Alice',
    }],
    warehouses: [], mfg_products: [], purchase_orders: [], purchase_order_items: [],
  }),
  { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }) },
);
let sb = seed();
beforeEach(() => { sb = seed(); });

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));

const { deliveryOrdersMfg } = await import('./delivery-orders-mfg');

async function send(method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', { id: '7', user_metadata: { name: 'Ops' } } as unknown as User);
    c.set('companyId', 1);
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  app.route('/', deliveryOrdersMfg);
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, noWrite: res.headers.get('Idempotency-Outcome'), body: await res.json() as { error?: string; message?: string; fields?: string[] } };
}
const stored = (id: string) => sb.tables.delivery_orders!.find((r) => r.id === id)!;

describe('a Delivery Order address line holds at most 150 characters', () => {
  it('create refuses a longer line in words the screen can show, and writes nothing', async () => {
    const out = await send('POST', '/', { debtorName: 'Alice', address1: LONG, items: [], asDraft: true });
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ error: 'do_address_too_long', fields: ['address1'] });
    expect(out.body.message).toBe('Address line 1 has 152 characters. The limit is 150. Remove 2 or move them to the other address line.');
    expect(sb.tables.delivery_orders).toHaveLength(2);
  });

  it('convert from a Sales Order refuses instead of cutting, and names the order', async () => {
    const out = await send('POST', '/from-sos', { picks: [{ soItemId: 'sl-1', qty: 1 }], asDraft: true });
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ error: 'do_address_too_long', fields: ['address2'] });
    expect(out.body.message).toContain(SO);
    expect(out.noWrite).toBe('no-write');
    expect(out.body.message!.length).toBeLessThan(200);
    expect(sb.tables.delivery_orders).toHaveLength(2);
  });

  it('convert carries SO lines 3 and 4 onto the DO, without a line that only repeats the town', async () => {
    Object.assign(sb.tables.mfg_sales_orders![0]!, { address2: 'Taman Setia', address3: 'JLN 2/149', address4: '47000 Sungai Buloh', postcode: '47000', city: 'Sungai Buloh', customer_state: 'Selangor' });
    const out = await send('POST', '/from-sos', { picks: [{ soItemId: 'sl-1', qty: 1 }], asDraft: true });
    expect(out.status).toBe(201);
    expect(sb.tables.delivery_orders!.at(-1)!.address2).toBe('Taman Setia, JLN 2/149');
  });

  it('convert asks when the address names another postcode, writes nothing, and uses the whole address once confirmed', async () => {
    Object.assign(sb.tables.mfg_sales_orders![0]!, { address2: 'Taman B', address3: '51200 Kuala Lumpur', postcode: '81200', city: 'Johor Bahru', customer_state: 'Johor' });
    const picks = [{ soItemId: 'sl-1', qty: 1 }];
    const out = await send('POST', '/from-sos', { picks, asDraft: true });
    expect(out.status).toBe(409);
    expect(out.noWrite).toBe('no-write');
    expect(out.body).toMatchObject({ error: 'address_needs_check', docNo: SO, postcodes: ['51200'], postcode: '81200', oldCity: null });
    expect(sb.tables.delivery_orders).toHaveLength(2);
    expect((await send('POST', '/from-sos', { picks, asDraft: true, confirmAddress: true })).status).toBe(201);
    expect(sb.tables.delivery_orders!.at(-1)!.address2).toBe('Taman B, 51200 Kuala Lumpur');
  });

  it('a confirmation counts only for the address staff were shown', async () => {
    const so = sb.tables.mfg_sales_orders![0]!;
    Object.assign(so, { address1: 'Jalan 1', address2: 'Taman B', address3: '51200 Kuala Lumpur', postcode: '81200', city: 'Johor Bahru', customer_state: 'Johor' });
    const picks = [{ soItemId: 'sl-1', qty: 1 }];
    const asked = await send('POST', '/from-sos', { picks, asDraft: true });
    expect(asked.body).toMatchObject({ companyId: 1 });
    const { address, postcode, city } = asked.body as unknown as Record<string, string>;
    const confirmed = { picks, asDraft: true, confirmAddress: true, confirmedAddress: { address, postcode, city } };
    so.address3 = '81300 Skudai';
    const again = await send('POST', '/from-sos', confirmed);
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: 'address_needs_check', postcodes: ['81300'] });
    expect(sb.tables.delivery_orders).toHaveLength(2);
    so.address3 = '51200 Kuala Lumpur';
    expect((await send('POST', '/from-sos', confirmed)).status).toBe(201);
  });

  it('the DO form asks too, for an order; a DO with no Sales Order is not asked', async () => {
    const form = { debtorName: 'Alice', address1: '1 Jalan A', address2: '51200 Kuala Lumpur', postcode: '81200', city: 'Johor Bahru', items: [], asDraft: true };
    expect((await send('POST', '/', { ...form, soDocNo: SO })).body.error).toBe('address_needs_check');
    expect((await send('POST', '/', { ...form, soDocNo: SO, confirmAddress: true })).body.error).not.toBe('address_needs_check');
    expect((await send('POST', '/', form)).body.error).not.toBe('address_needs_check');
  });

  it('header edit takes exactly 150 and refuses 152', async () => {
    expect((await send('PATCH', '/do-1', { address1: FULL })).status).toBe(200);
    expect(stored('do-1').address1).toBe(FULL);
    const out = await send('PATCH', '/do-1', { address1: 'New road', address2: LONG });
    expect(out.status).toBe(400);
    expect(stored('do-1').address1).toBe(FULL);
  });

  it('a line saved over the limit before the rule does not block other edits, but cannot be changed to another long one', async () => {
    expect((await send('PATCH', '/do-old', { address2: LONG, note: 'call first' })).status).toBe(200);
    expect(stored('do-old').note).toBe('call first');
    expect((await send('PATCH', '/do-old', { address2: `${LONG}z` })).status).toBe(400);
  });
});
