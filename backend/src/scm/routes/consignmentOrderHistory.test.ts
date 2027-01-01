import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env, Variables } from '../env';
import { fakeSb, type Row } from '../lib/fake-postgrest';

const tables = {
  consignment_sales_orders: [{ doc_no: 'CS-1', company_id: 1, status: 'CONFIRMED', note: 'a', salesperson_id: null }] as Row[],
  consignment_sales_order_items: [{ id: 'li-1', doc_no: 'CS-1', company_id: 1, item_code: 'ZZ-1', item_group: 'accessory', qty: 1, unit_price_sen: 100, discount_sen: 0, total_sen: 100, photo_urls: ['k1'] }] as Row[],
  consignment_sales_order_payments: [{ id: 'pay-1', so_doc_no: 'CS-1', company_id: 1, paid_at: '2026-01-01', method: 'cash', amount_sen: 100 }] as Row[],
  consignment_delivery_orders: [] as Row[],
  mfg_products: [] as Row[], app_config: [] as Row[], staff: [] as Row[],
  mfg_so_audit_log: [] as Row[], entity_audit_log: [] as Row[],
};
const sb = Object.assign(fakeSb(tables), { rpc: async () => ({ data: true, error: null }) });
const from = sb.from.bind(sb);
sb.from = ((table: string) => {
  const q = from(table);
  const one = q.maybeSingle.bind(q);
  q.maybeSingle = async () => structuredClone(await one());
  return q;
}) as typeof sb.from;
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
const { consignmentOrders } = await import('./consignment-orders');

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
app.use('*', async (c, next) => {
  c.set('user', { id: 7, email: 'ops@example.com', name: 'Ops', permissions: ['*'] } as unknown as Variables['user']);
  c.set('companyId', 1);
  await next();
});
app.route('/consignment-orders', consignmentOrders);

const send = (method: string, path: string, body?: unknown) =>
  app.request(`/consignment-orders${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }, {} as Env);

const actions: Array<[string, string, string, unknown?]> = [
  ['a status change', 'PATCH', '/CS-1/status', { status: 'ON_HOLD' }],
  ['a header edit', 'PATCH', '/CS-1', { note: 'b' }],
  ['a price override', 'POST', '/CS-1/items/li-1/override', { overridePriceSen: 150 }],
  ['a payment', 'POST', '/CS-1/payments', { paidAt: '2026-01-02', method: 'cash', amountSen: 50 }],
  ['a payment removal', 'DELETE', '/CS-1/payments/pay-1'],
  ['a line removal', 'DELETE', '/CS-1/items/li-1'],
];

describe('consignment order history', () => {
  it.each(actions)('%s writes the history row and nothing to the Sales Order table', async (_name, method, path, body) => {
    const before = tables.entity_audit_log.length;
    const res = await send(method, path, body);
    expect([200, 201, 204]).toContain(res.status);
    expect(tables.mfg_so_audit_log).toEqual([]);
    expect(tables.entity_audit_log.slice(before)).toMatchObject([{ entity_type: 'CONSIGNMENT_ORDER', entity_id: 'CS-1' }]);
  });
});
