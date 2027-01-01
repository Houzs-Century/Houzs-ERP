import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env, Variables } from '../env';

let currentSb: ReturnType<typeof import('../lib/fake-postgrest').fakeSb>;
const audits: Array<Record<string, unknown>> = [];
vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => currentSb }));
vi.mock('../../services/audit', () => ({ writeAudit: async (_env: unknown, row: Record<string, unknown>) => { audits.push(row); } }));
vi.mock('../lib/salesScope', () => ({ resolveCallerStaffId: async () => 'staff-uuid' }));

const { fakeSb } = await import('../lib/fake-postgrest');
const { resetFeedFlagCache } = await import('../lib/venture-portal-feed-flag');
const { venturePortalDeliveryPhotos } = await import('./venture-portal-delivery-photos');

type Row = Record<string, unknown>;
const SUMMARY = { sentDeliveries: 1, sentPhotos: 2, waitingDeliveries: 75, waitingPhotos: 132, lastSentAt: null, notes: [] };

function app(permissions: string[], tables: Record<string, Row[]> = {}) {
  currentSb = fakeSb({
    companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }],
    app_config: [], sync_config: [{ k: 'vp.url', v: 'https://venture-portal-chi.vercel.app/api/erp/v1/sales-orders' }, { k: 'vp.secret', v: 'never-shown' }],
    venture_portal_delivery_state: [], ...tables,
  }, {});
  currentSb.rpcHandlers.vp_delivery_summary = (a) => (Number(a.p_company_id) === 2 ? SUMMARY : null);
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('houzsUser', { id: 7, name: 'Demo', email: 'demo@example.test', permissions, permissions_set: new Set(permissions) } as unknown as Variables['houzsUser']);
    await next();
  });
  a.route('/venture-portal-feed', venturePortalDeliveryPhotos);
  return (method: string, path: string, body?: unknown) => a.request(`/venture-portal-feed${path}`, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
}
const READ = ['scm.venture_portal.read'];
const MANAGE = ['scm.venture_portal.read', 'scm.venture_portal.manage'];

beforeEach(() => { resetFeedFlagCache(); audits.length = 0; });

describe('the delivery photos on the Venture Portal Feed page', () => {
  test('off until somebody turns it on, with what would go, and never the key', async () => {
    const res = await app(READ)('GET', '/delivery-photos');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      on: false, feedOn: false, url: 'https://venture-portal-chi.vercel.app/api/erp/v1/delivery-photos', urlProblem: null, summary: SUMMARY, canManage: false,
    });
    expect(text).not.toContain('never-shown');
  });

  test('a person who may manage the feed turns it on and off, and it is written down', async () => {
    const call = app(MANAGE);
    expect((await call('PUT', '/delivery-photos/switch', { on: true })).status).toBe(200);
    expect(currentSb.tables.app_config).toEqual([expect.objectContaining({ key: 'scm.venture_portal_delivery_photos', value: 'on', updated_by: 'staff-uuid' })]);
    expect((await (await call('GET', '/delivery-photos')).json() as Row).on).toBe(true);
    await call('PUT', '/delivery-photos/switch', { on: false });
    expect((await (await call('GET', '/delivery-photos')).json() as Row).on).toBe(false);
    expect(audits.map((a) => (a.meta as Row).value)).toEqual(['on', 'off']);
  });

  test('says whether the feed itself is on for 2990, because nothing leaves without it', async () => {
    for (const [value, feedOn] of [['all', true], ['2', true], ['1', false], ['off', false]] as const) {
      resetFeedFlagCache();
      const call = app(READ, { app_config: [{ key: 'scm.venture_portal_feed', value }, { key: 'scm.venture_portal_delivery_photos', value: 'on' }] });
      expect(await (await call('GET', '/delivery-photos')).json()).toMatchObject({ on: true, feedOn });
    }
  });

  test('only a clear yes or no moves the switch', async () => {
    const call = app(MANAGE);
    for (const on of ['on', 1, null, undefined]) expect((await call('PUT', '/delivery-photos/switch', { on })).status).toBe(400);
    expect(currentSb.tables.app_config).toEqual([]);
  });

  test('sending one again forgets its last answer, for 2990 only', async () => {
    const row = (id: string, company_id: number) => ({ delivery_order_id: id, company_id, do_number: id, sent_digest: 'd', last_digest: 'd', last_outcome: 'failed', last_error: 'http 422', attempts: 6 });
    const call = app(MANAGE, { venture_portal_delivery_state: [row('do-a', 2), row('do-b', 1)] });
    expect((await call('POST', '/delivery-photos/do-a/resend')).status).toBe(200);
    expect((await call('POST', '/delivery-photos/do-b/resend')).status).toBe(404);
    expect((await call('POST', '/delivery-photos/do-x/resend')).status).toBe(404);
    expect(currentSb.tables.venture_portal_delivery_state).toEqual([
      expect.objectContaining({ delivery_order_id: 'do-a', sent_digest: null, last_digest: null, last_outcome: null, attempts: 0 }),
      expect.objectContaining({ delivery_order_id: 'do-b', last_outcome: 'failed' }),
    ]);
  });

  test('others are refused: reading needs the feed`s read permission, changing its manage permission', async () => {
    for (const [permissions, method, path] of [
      [['scm.access'], 'GET', '/delivery-photos'], [READ, 'PUT', '/delivery-photos/switch'], [READ, 'POST', '/delivery-photos/do-a/resend'],
    ] as const) expect((await app([...permissions])(method, path, method === 'PUT' ? { on: true } : undefined)).status).toBe(403);
    expect(currentSb.tables.app_config).toEqual([]);
  });
});
