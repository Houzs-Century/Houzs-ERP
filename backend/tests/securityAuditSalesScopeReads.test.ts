/* Security audit ERP-12 (2026-12-15): a sales rep could read colleagues' orders
   through the relationship map and the SO sub-routers, which filtered by company
   only. A rep now sees only orders in their own reach (own, downline, shared or
   open to all); staff who see all sales, and non-sales staff, are unchanged. */
import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../src/services/orgScope', async (orig) => ({ ...(await orig<Record<string, unknown>>()), subtreeUserIds: async (_env: unknown, id: number) => [id] }));

import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { documentFlow } from '../src/scm/routes/document-flow';
import { soLoaners } from '../src/scm/routes/loaner-so-link';
import { soConsignmentSource } from '../src/scm/routes/consignment-sold';
import { soDeliveryIssues } from '../src/scm/routes/delivery-issues';
import { mfgSoFairs } from '../src/scm/routes/mfg-so-fairs';

const so = (doc_no: string, staff: string) => ({
  id: `id-${doc_no}`, doc_no, company_id: 1, salesperson_id: staff, access_staff_ids: [staff], open_to_all: false,
  fair_match_status: 'PENDING', so_date: '2026-11-10', created_at: '2026-11-10T00:00:00Z', status: 'CONFIRMED',
});
const db = () => fakeSb({
  mfg_sales_orders: [so('ZZTEST-SO-MINE', 's-me'), so('ZZTEST-SO-OTHER', 's-other')],
  staff: [{ id: 's-me', user_id: 7 }, { id: 's-other', user_id: 8 }],
  delivery_orders: [], delivery_order_items: [], mfg_sales_order_items: [],
});
const rep = { id: 7, name: 'ZZTEST Rep', position_name: 'Sales Executive', department_name: 'Sales', permissions: ['scm.access'] };
const warehouse = { id: 9, name: 'ZZTEST Store', position_name: 'Storekeeper', department_name: 'Warehouse', permissions: ['scm.access'] };

const appAs = (user: Record<string, unknown>) => {
  const app = new Hono<any>();
  const sb = db();
  app.use('*', async (c, next) => { c.set('houzsUser', user); c.set('supabase', sb); c.set('companyId', 1); c.set('user', { id: 'sys' }); await next(); });
  app.route('/document-flow', documentFlow);
  app.route('/mfg-sales-orders', soLoaners);
  app.route('/mfg-sales-orders', soConsignmentSource);
  app.route('/mfg-sales-orders', soDeliveryIssues);
  app.route('/mfg-sales-orders', mfgSoFairs);
  return app;
};
const get = (user: Record<string, unknown>, path: string) => appAs(user).request(path, {}, { DB: {} });

describe('a sales rep reads only orders in their reach', () => {
  test("the relationship map of a colleague's order is 404", async () => {
    expect((await get(rep, '/document-flow/so/ZZTEST-SO-OTHER')).status).toBe(404);
  });

  test('the relationship map from a purchase document is 404 for a rep', async () => {
    expect((await get(rep, '/document-flow/po/00000000-0000-0000-0000-000000000001')).status).toBe(404);
  });

  test("their own order's map is not refused by the scope", async () => {
    expect((await get(rep, '/document-flow/so/ZZTEST-SO-MINE')).status).not.toBe(404);
  });

  test.each(['loaners', 'consignment-source', 'delivery-issues'])("a colleague's order /%s is 404", async (sub) => {
    expect((await get(rep, `/mfg-sales-orders/ZZTEST-SO-OTHER/${sub}`)).status).toBe(404);
  });

  test('Fair Links pending lists only their own orders', async () => {
    const res = await get(rep, '/mfg-sales-orders/fair-pending');
    const body = await res.json() as { rows?: Array<{ doc_no?: string; docNo?: string }> };
    const docs = (body.rows ?? []).map((r) => r.doc_no ?? r.docNo);
    expect(docs).not.toContain('ZZTEST-SO-OTHER');
  });
});

describe('non-sales staff keep the company-wide view', () => {
  test("the map of anyone's order is not refused by the sales scope", async () => {
    expect((await get(warehouse, '/document-flow/so/ZZTEST-SO-OTHER')).status).not.toBe(404);
  });
});
