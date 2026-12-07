import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { SupabaseClient, User } from '@supabase/supabase-js';

import { fakeSb } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));

const { mrpSupplierPicks } = await import('./mrp-supplier-picks');

const CO = 1;
const OTHER_CO = 2;
const LINE = '11111111-1111-4111-8111-111111111111';
const OTHER_LINE = '22222222-2222-4222-8222-222222222222';
const SUP_A = '33333333-3333-4333-8333-333333333333';
const SUP_B = '44444444-4444-4444-8444-444444444444';
const OTHER_SUP = '55555555-5555-4555-8555-555555555555';
const CALLER_ID = '66666666-6666-4666-8666-666666666666';
const CALLER = { id: CALLER_ID, email: 'x@houzs.test', app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '' } as unknown as User;

let sb: ReturnType<typeof fakeSb>;
let tables: Record<string, Array<Record<string, unknown>>>;

function app(companyId: number | null = CO) {
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('user', CALLER);
    if (companyId !== null) c.set('companyId', companyId);
    c.set('supabase', sb as unknown as SupabaseClient);
    await next();
  });
  a.route('/mrp-supplier-picks', mrpSupplierPicks);
  return a;
}

const ENV = {} as Env;
const json = (body: unknown) => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const put = (line: string, body: unknown, companyId?: number) =>
  app(companyId).request(`/mrp-supplier-picks/${line}`, { method: 'PUT', ...json(body) }, ENV);
const del = (line: string, companyId?: number) =>
  app(companyId).request(`/mrp-supplier-picks/${line}`, { method: 'DELETE' }, ENV);
const get = async (companyId?: number) => {
  const res = await app(companyId).request('/mrp-supplier-picks', undefined, ENV);
  return { status: res.status, body: (await res.json()) as { picks: Record<string, string> } };
};

beforeEach(() => {
  tables = {
    mrp_line_supplier_picks: [],
    mfg_sales_order_items: [{ id: LINE, company_id: CO }, { id: OTHER_LINE, company_id: OTHER_CO }],
    suppliers: [{ id: SUP_A, company_id: CO }, { id: SUP_B, company_id: CO }, { id: OTHER_SUP, company_id: OTHER_CO }],
  };
  sb = fakeSb(tables);
});

describe('MRP per-line supplier pick survives a reload, scoped to the active company', () => {
  it('saves a pick and returns it on the next read (the reload the owner reported)', async () => {
    expect((await put(LINE, { supplierId: SUP_B })).status).toBe(200);
    expect((await get()).body.picks).toEqual({ [LINE]: SUP_B });
    expect(tables.mrp_line_supplier_picks[0]).toMatchObject({ company_id: CO, set_by: CALLER_ID });
  });

  it('a second pick replaces the first, one row per line', async () => {
    await put(LINE, { supplierId: SUP_A });
    await put(LINE, { supplierId: SUP_B });
    expect(tables.mrp_line_supplier_picks).toHaveLength(1);
    expect((await get()).body.picks).toEqual({ [LINE]: SUP_B });
  });

  it('refuses another company line or supplier and writes nothing', async () => {
    expect((await put(OTHER_LINE, { supplierId: SUP_A })).status).toBe(404);
    expect((await put(LINE, { supplierId: OTHER_SUP })).status).toBe(404);
    expect(tables.mrp_line_supplier_picks).toHaveLength(0);
  });

  it('reads only the active company picks', async () => {
    tables.mrp_line_supplier_picks.push({ so_item_id: OTHER_LINE, company_id: OTHER_CO, supplier_id: OTHER_SUP });
    await put(LINE, { supplierId: SUP_A });
    expect((await get()).body.picks).toEqual({ [LINE]: SUP_A });
    expect((await get(OTHER_CO)).body.picks).toEqual({ [OTHER_LINE]: OTHER_SUP });
  });

  it('delete forgets the pick, and cannot touch another company row', async () => {
    await put(LINE, { supplierId: SUP_A });
    tables.mrp_line_supplier_picks.push({ so_item_id: OTHER_LINE, company_id: OTHER_CO, supplier_id: OTHER_SUP });
    expect((await del(LINE)).status).toBe(200);
    expect((await del(OTHER_LINE)).status).toBe(200);
    expect(tables.mrp_line_supplier_picks).toEqual([{ so_item_id: OTHER_LINE, company_id: OTHER_CO, supplier_id: OTHER_SUP }]);
  });

  it('rejects bad ids and bodies', async () => {
    expect((await put('not-a-uuid', { supplierId: SUP_A })).status).toBe(400);
    expect((await put(LINE, { supplierId: 'x' })).status).toBe(400);
    expect((await put(LINE, {})).status).toBe(400);
    expect(tables.mrp_line_supplier_picks).toHaveLength(0);
  });

  it('refuses when the company is not resolved', async () => {
    const res = await app(null).request(`/mrp-supplier-picks/${LINE}`, { method: 'PUT', ...json({ supplierId: SUP_A }) }, ENV);
    expect(res.status).toBe(409);
    expect((await app(null).request('/mrp-supplier-picks', undefined, ENV)).status).toBe(409);
  });
});
