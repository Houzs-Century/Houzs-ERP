import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env, Variables } from '../env';
import { fakeSb, type Row } from '../lib/fake-postgrest';

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const sb = Object.assign(
  fakeSb({
    delivery_orders: [
      { id: ID, do_number: 'DO-1', company_id: 1, status: 'DRAFT' },
      { id: OTHER, do_number: 'DO-2', company_id: 2, status: 'DRAFT' },
    ] as Row[],
    delivery_order_items: [], delivery_returns: [], sales_invoices: [], delivery_order_crew: [],
    warehouses: [], staff: [], app_config: [], mfg_sales_orders: [], mfg_sales_order_items: [],
  }),
  { rpc: async () => ({ data: null, error: null }) },
);
const refusedIds: unknown[] = [];
const from = sb.from.bind(sb);
sb.from = ((table: string) => {
  const q = from(table);
  if (table !== 'delivery_orders') return q;
  const eq = q.eq.bind(q);
  q.eq = (col: string, val: unknown) => {
    if (col === 'id' && !/^[0-9a-f-]{36}$/.test(String(val))) {
      refusedIds.push(val);
      const refused = { data: null, error: { code: '22P02', message: 'invalid input syntax for type uuid' } };
      q.maybeSingle = async () => refused;
    }
    return eq(col, val);
  };
  return q;
}) as typeof sb.from;

vi.mock('../../db/supabase', () => ({ getSupabaseService: () => sb }));
const { deliveryOrdersMfg } = await import('./delivery-orders-mfg');

const read = async (ref: string) => {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', { id: 7, email: 'ops@example.com', name: 'Ops', permissions: ['*'] } as unknown as Variables['user']);
    c.set('companyId', 1);
    await next();
  });
  app.route('/', deliveryOrdersMfg);
  const res = await app.request(`/${ref}`, {}, {} as Env);
  return { status: res.status, body: (await res.json()) as { deliveryOrder?: Row; error?: string } };
};

describe('a delivery order read by its number', () => {
  it('opens the same document as its id', async () => {
    const byId = await read(ID);
    const byNo = await read('DO-1');
    expect(byNo.status).toBe(200);
    expect(byNo.body.deliveryOrder).toEqual(byId.body.deliveryOrder);
  });

  it('is not found, not a server error, for a number that does not exist', async () => {
    expect(await read('DO-999')).toEqual({ status: 404, body: { error: 'not_found' } });
    expect(refusedIds).toEqual([]);
  });

  it("is not found for another company's number", async () => {
    expect((await read('DO-2')).status).toBe(404);
  });
});
