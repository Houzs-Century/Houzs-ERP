import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { fakeScm, type Tables } from './lib/fake-scm-tables';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
import { deliveryOrdersMfg } from '../src/scm/routes/delivery-orders-mfg';

/** Symptom: a shipped line sent under a DRAFT delivery order's id could change product, or be deleted.
 *  Cause: the line was looked up by its id and company only; the lock read the status of the order in the URL.
 *  Fix: the line must belong to the delivery order in the URL. */

function world(company: number) {
  const tables: Tables = {
    delivery_orders: [
      { id: 'do-draft', do_number: 'DO-D', company_id: company, status: 'DRAFT', warehouse_id: 'wh-1' },
      { id: 'do-shipped', do_number: 'DO-S', company_id: company, status: 'LOADED', warehouse_id: 'wh-1' },
    ],
    delivery_order_items: [
      { id: 'line-shipped', delivery_order_id: 'do-shipped', company_id: company, item_code: 'CHAIR-1', item_group: 'chair', qty: 1, unit_price_sen: 100, discount_sen: 0, unit_cost_sen: 0, variants: null, notes: null },
      { id: 'line-draft', delivery_order_id: 'do-draft', company_id: company, item_code: 'CHAIR-1', item_group: 'chair', qty: 1, unit_price_sen: 100, discount_sen: 0, unit_cost_sen: 0, variants: null, notes: null },
    ],
    mfg_products: [{ code: 'CHAIR-1', category: 'CHAIR', company_id: company }, { code: 'CHAIR-2', category: 'CHAIR', company_id: company }],
  };
  const { sb } = fakeScm(tables, () => false);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, company as never);
    c.set('allowedCompanyIds' as never, [company] as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.route('/', deliveryOrdersMfg as never);
  const lineOf = (id: string) => tables.delivery_order_items!.find((l) => l.id === id);
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { send, lineOf };
}

describe.each([1, 2])('company %i: a line is edited only through its own delivery order', (company) => {
  test('PATCH: a shipped line under a draft delivery order is refused and unchanged', async () => {
    const w = world(company);
    const res = await w.send('PATCH', '/do-draft/items/line-shipped', { itemCode: 'CHAIR-2' });
    expect(res.status).toBe(404);
    expect(w.lineOf('line-shipped')).toMatchObject({ item_code: 'CHAIR-1' });
  });

  test('DELETE: a shipped line under a draft delivery order is refused and still there', async () => {
    const w = world(company);
    const res = await w.send('DELETE', '/do-draft/items/line-shipped');
    expect(res.status).toBe(404);
    expect(w.lineOf('line-shipped')).toBeDefined();
  });

  test('the delivery order\'s own line is still edited and deleted', async () => {
    const w = world(company);
    expect((await w.send('PATCH', '/do-draft/items/line-draft', { itemCode: 'CHAIR-2' })).status).toBe(200);
    expect(w.lineOf('line-draft')).toMatchObject({ item_code: 'CHAIR-2' });
    expect((await w.send('DELETE', '/do-draft/items/line-draft')).status).toBe(200);
    expect(w.lineOf('line-draft')).toBeUndefined();
  });
});
