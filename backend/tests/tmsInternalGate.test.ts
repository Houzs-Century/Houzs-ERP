import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { requireTmsServiceToken, type TmsInternalEnv } from '../src/scm/routes/tms-internal';
import type { Env } from '../src/types';
import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { app as publicApp } from '../src/index';
import { tmsInternalApp } from '../src/scm/routes/tms-internal-app';
import { TmsInternalEntrypoint } from '../src/scm/routes/tms-entrypoint';

const DO_ID = '00000000-0000-4000-8000-000000000001';
const tables: Record<string, Array<Record<string, unknown>>> = {};
let throwOnRead = false;
vi.mock('../src/db/supabase', () => ({
  getSupabaseService: () => {
    if (throwOnRead) throw new Error('relation "scm.secret_table" does not exist at db-host-7');
    return fakeSb(tables);
  },
}));

function seed() {
  throwOnRead = false;
  tables.delivery_orders = [{ id: DO_ID, company_id: 1, delivery_type: 'POSTAGE', do_number: 'DO-1', so_doc_no: 'SO-1', status: 'DRAFT', warehouse_id: 'wh-1' }];
  tables.delivery_order_items = [{ id: 'line-1', company_id: 1, delivery_order_id: DO_ID, so_item_id: null, line_no: 1, created_at: '2026-12-22T00:00:00Z', item_code: 'ITEM-1', description: null, qty: 2, uom: 'UNIT', unit_price_sen: 100 }];
}

const TOKEN = 'tms-test-token';

function appWith() {
  const app = new Hono<TmsInternalEnv>();
  app.use('*', requireTmsServiceToken);
  app.get('/probe', (c) => c.json({ companyId: c.get('companyId'), actingUser: c.get('actingUser'), actor: c.get('actor') }));
  return app;
}

const goodHeaders = { authorization: `Bearer ${TOKEN}`, 'x-company-id': '1', 'x-acting-user': 'user-42' };
const env = (token: string | undefined) => ({ TMS_SERVICE_TOKEN: token }) as unknown as Env;

describe('/internal/tms gate', () => {
  test('the right token and headers reach the handler, with the company and "done by TMS" actor', async () => {
    const res = await appWith().request('/probe', { headers: goodHeaders }, env(TOKEN));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ companyId: 1, actingUser: 'user-42', actor: 'TMS (user-42)' });
  });

  test.each([
    ['no token', { ...goodHeaders, authorization: '' }],
    ['a wrong token', { ...goodHeaders, authorization: 'Bearer nope' }],
    ['a token without Bearer', { ...goodHeaders, authorization: TOKEN }],
  ])('%s answers 401 bad_service_token', async (_name, headers) => {
    const res = await appWith().request('/probe', { headers }, env(TOKEN));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'bad_service_token', message: 'Service token missing or wrong' });
  });

  test('an unset secret refuses every call, even an empty bearer', async () => {
    const res = await appWith().request('/probe', { headers: { ...goodHeaders, authorization: 'Bearer ' } }, env(undefined));
    expect(res.status).toBe(401);
  });

  test.each([
    ['missing', undefined],
    ['zero', '0'],
    ['not a number', 'HOUZS'],
  ])('X-Company-Id %s answers 400 invalid_body', async (_name, company) => {
    const headers: Record<string, string> = { ...goodHeaders };
    if (company === undefined) delete headers['x-company-id'];
    else headers['x-company-id'] = company;
    const res = await appWith().request('/probe', { headers }, env(TOKEN));
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'invalid_body' });
  });

  test('a missing X-Acting-User answers 400 invalid_body', async () => {
    const res = await appWith().request('/probe', { headers: { ...goodHeaders, 'x-acting-user': ' ' } }, env(TOKEN));
    expect(res.status).toBe(400);
  });
});

describe('/internal/tms lives only on the TMS entrypoint', () => {
  const linesPath = `/internal/tms/delivery-orders/lines?ids=${DO_ID}`;

  test('the public app answers /internal/tms exactly like a path that does not exist, even with the right token', async () => {
    seed();
    const ask = (path: string) => publicApp.request(path, { headers: goodHeaders }, env(TOKEN));
    const real = await ask(linesPath);
    const none = await ask(`/internal/no-such-service/delivery-orders/lines?ids=${DO_ID}`);
    expect(real.status).toBe(404);
    expect(real.status).toBe(none.status);
    expect(real.headers.get('content-type')).toBe(none.headers.get('content-type'));
    expect(await real.text()).toBe(await none.text());
  });

  test('through the TMS app, the right token reads the DO lines', async () => {
    seed();
    const res = await tmsInternalApp.request(linesPath, { headers: goodHeaders }, env(TOKEN));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deliveryOrders: Array<{ doNumber: string; lines: Array<{ itemCode: string }> }> };
    expect(body.deliveryOrders.map((d) => [d.doNumber, d.lines.map((l) => l.itemCode)])).toEqual([['DO-1', ['ITEM-1']]]);
  });

  test.each([
    ['a wrong token', { ...goodHeaders, authorization: 'Bearer nope' }],
    ['no token', { 'x-company-id': '1', 'x-acting-user': 'user-42' }],
  ])('through the TMS app, %s answers 401', async (_name, headers) => {
    seed();
    const res = await tmsInternalApp.request(linesPath, { headers }, env(TOKEN));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'bad_service_token', message: 'Service token missing or wrong' });
  });

  test('an unexpected error answers the contract error shape and leaks nothing internal', async () => {
    seed();
    throwOnRead = true;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await tmsInternalApp.request(linesPath, { headers: goodHeaders }, env(TOKEN));
    errSpy.mockRestore();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'internal_error', message: 'Something went wrong. Please try again.' });
    expect(text).not.toMatch(/secret_table|db-host|relation/);
  });

  test('an unknown TMS path answers the contract error shape', async () => {
    const res = await tmsInternalApp.request('/internal/tms/nope', { headers: goodHeaders }, env(TOKEN));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found', message: 'No such TMS endpoint' });
  });

  test('the entrypoint hands the request to the TMS app with its own env', async () => {
    seed();
    const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
    const entry = new TmsInternalEntrypoint(ctx, env(TOKEN));
    const ok = await entry.fetch(new Request(`http://erp.internal${linesPath}`, { headers: goodHeaders }));
    expect(ok.status).toBe(200);
    const refused = await new TmsInternalEntrypoint(ctx, env(undefined)).fetch(new Request(`http://erp.internal${linesPath}`, { headers: goodHeaders }));
    expect(refused.status).toBe(401);
  });
});
