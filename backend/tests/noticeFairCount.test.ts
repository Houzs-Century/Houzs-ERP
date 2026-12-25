// The red "Fair links to settle" number: a sales person keeps their own count;
// anybody else sees it only when they can settle a link.
import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../src/services/orgScope', async (orig) => ({ ...(await orig<Record<string, unknown>>()), subtreeUserIds: async (_env: unknown, id: number) => [id] }));

import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { mfgSoFairs } from '../src/scm/routes/mfg-so-fairs';

const so = (doc_no: string, staff: string) => ({
  id: `id-${doc_no}`, doc_no, company_id: 1, salesperson_id: staff, access_staff_ids: [staff], open_to_all: false,
  fair_match_status: 'PENDING', so_date: '2026-11-10', created_at: '2026-11-10T00:00:00Z', status: 'CONFIRMED',
});

async function count(user: Record<string, unknown>): Promise<unknown> {
  const app = new Hono<any>();
  const sb = fakeSb({
    mfg_sales_orders: [so('ZZTEST-SO-MINE', 's-me'), so('ZZTEST-SO-OTHER', 's-other')],
    staff: [{ id: 's-me', user_id: 7 }, { id: 's-other', user_id: 8 }],
  });
  app.use('*', async (c, next) => { c.set('houzsUser', user); c.set('supabase', sb); c.set('companyId', 1); await next(); });
  app.route('/mfg-sales-orders', mfgSoFairs);
  return (await app.request('/mfg-sales-orders/fair-pending/count', {}, { DB: {} })).json();
}

const base = { name: 'ZZTEST', permissions: ['scm.access'] };

describe('the Fair links to settle number', () => {
  test('a sales person counts their own orders', async () => {
    expect(await count({ ...base, id: 7, position_name: 'Sales Executive', department_name: 'Sales' })).toEqual({ count: 1 });
  });
  test('someone who cannot settle a link is shown nothing', async () => {
    expect(await count({ ...base, id: 9, position_name: 'Storekeeper', department_name: 'Warehouse' })).toEqual({ count: 0 });
  });
  test('Finance and PMS see the whole count', async () => {
    const finance = { ...base, id: 10, permissions: ['scm.access', 'scm.finance.accounting'] };
    const pms = { ...base, id: 11, can_create_projects: true };
    expect(await count(finance)).toEqual({ count: 2 });
    expect(await count(pms)).toEqual({ count: 2 });
  });
});
