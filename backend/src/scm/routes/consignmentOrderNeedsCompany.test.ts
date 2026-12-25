import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env, Variables } from '../env';
import { fakeSb } from '../lib/fake-postgrest';

const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => ({ data: name === 'entity_audit_writable' ? true : null, error: null }));
const sb = Object.assign(fakeSb({ consignment_sales_orders: [], consignment_sales_order_items: [], mfg_products: [], app_config: [], staff: [], entity_audit_log: [] }), { rpc });
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
const { consignmentOrders } = await import('./consignment-orders');

const customerLookups = () => rpc.mock.calls.filter(([name]) => name === 'upsert_customer_by_name_phone').map(([, args]) => args.p_company_id);

const create = (companyId: number | undefined) => {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', { id: '7', email: 'ops@example.com', user_metadata: { name: 'Ops' } } as unknown as Variables['user']);
    if (companyId !== undefined) c.set('companyId', companyId);
    await next();
  });
  app.route('/', consignmentOrders);
  const body = { debtorName: 'zz', phone: '0123456789', items: [] };
  return app.request('/', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, {} as Env);
};

describe('a new consignment order', () => {
  it('is refused before anything is written when the company is not known', async () => {
    rpc.mockClear();
    const res = await create(undefined);
    expect(res.status).toBe(409);
    expect(customerLookups()).toEqual([]);
  });

  it('files its customer under the company it belongs to', async () => {
    rpc.mockClear();
    await create(1);
    expect(customerLookups()).toEqual([1]);
  });
});
