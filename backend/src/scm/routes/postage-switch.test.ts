import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requireScmAccess } from '../../middleware/auth';
import { tmsForward } from '../../routes/tmsForward';
import type { AuthUser } from '../../services/auth';
import { resolveCapabilities } from '../../services/capabilities';
import type { Env, Variables } from '../env';
import { fakeSb, POSTAGE_ON, type Row } from '../lib/fake-postgrest';
import { postageShownInErp } from '../lib/postage-switch';
import { MOST_MARKS } from '../lib/postage-to-send-mark';
import { deliveryOrderPostageAddress } from './delivery-order-postage-address';
import { deliveryOrderPostageConvert } from './delivery-order-postage-convert';
import { deliveryOrderPostageLocks } from './delivery-order-postage-locks';
import { deliveryOrderPostageReady } from './delivery-order-postage-ready';
import { deliveryPlanningPostage } from './delivery-planning-postage';
import { postageSwitch } from './postage-switch';

let tables: Record<string, Row[]>;
let down = false;
let beforeSave: () => void = () => {};
const audits: Row[] = [];
const client = () => {
  const sb = fakeSb(tables);
  const from = sb.from;
  sb.from = (t: string) => {
    const q = from(t);
    if (down && t === 'app_config') q.maybeSingle = () => Promise.resolve({ data: null, error: { message: 'db down' } });
    if (t === 'app_config') { const upsert = q.upsert; q.upsert = (...a: Parameters<typeof upsert>) => { beforeSave(); return upsert(...a); }; }
    return q;
  };
  return sb;
};
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => client(), isSupabaseConfigured: () => true }));
vi.mock('../../services/audit', () => ({ writeAudit: async (_env: unknown, e: Row) => { audits.push(e); } }));
vi.mock('../middleware/auth', () => ({ supabaseAuth: (_c: unknown, next: () => Promise<void>) => next() }));

async function ask(router: Hono<{ Bindings: Env; Variables: Variables }>, method: string, path: string, body: unknown, holds: string[] = ['*']) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    for (const [k, v] of Object.entries({
      supabase: client(), companyId: 2, allowedCompanyIds: [1, 2], companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }],
      user: { id: 'u' }, houzsUser: { id: 9, name: 'Aina', email: 'aina@example.test', permissions_set: new Set(holds) },
    })) c.set(k as keyof Variables, v as Variables[keyof Variables]);
    await next();
  });
  app.route('/', router);
  const res = await app.request(path, { method, ...(body === null ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) }, {} as Env);
  return { status: res.status, json: (await res.json()) as Row };
}
const put = (on: unknown, holds?: string[]) => ask(postageSwitch, 'PUT', '/', { on }, holds);
const stored = () => tables.app_config!.map((r) => JSON.parse(String(r.value)) as Row);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  audits.length = 0;
  down = false;
  beforeSave = () => {};
  tables = { app_config: [], mfg_sales_orders: [], delivery_orders: [] };
});

describe('the switch of postage by SPX', () => {
  it('is off until someone turns it on, and says who changed it last', async () => {
    expect((await ask(postageSwitch, 'GET', '/', null)).json).toEqual({ on: false, changedBy: null, changedAt: null });
    expect(await put(true)).toMatchObject({ status: 200, json: { on: true, changedBy: 'Aina', changedAt: expect.any(String) } });
    expect((await ask(postageSwitch, 'GET', '/', null)).json).toMatchObject({ on: true, changedBy: 'Aina' });
    expect((await put(false)).json).toMatchObject({ on: false, changedBy: 'Aina' });
    expect(stored()).toEqual([{ on: false, by: 'Aina' }]);
    expect(audits.map((a) => [a.action, a.meta, a.actorId])).toEqual([['postage.switch', { on: true }, 9], ['postage.switch', { on: false }, 9]]);
  });

  it('pressed again by someone else, it keeps the first name and adds no history', async () => {
    tables.app_config = [POSTAGE_ON];
    expect((await put(true)).json).toMatchObject({ on: true, changedBy: 'Mei' });
    expect(audits).toEqual([]);
  });

  it('turned off, it takes back a mark an allocation set just before the switch was saved', async () => {
    tables = { app_config: [{ ...POSTAGE_ON }], delivery_orders: [], wa_message_log: [], mfg_so_audit_log: [], mfg_sales_orders: [{ doc_no: 'SO-1', company_id: 1, status: 'CONFIRMED', version: 1, delivery_message_status: null }] };
    beforeSave = () => {
      tables.mfg_sales_orders![0]!.delivery_message_status = 'To Send Postage';
      tables.mfg_so_audit_log!.push({ id: 'a', company_id: 1, so_doc_no: 'SO-1', source: 'auto-allocation', created_at: '2026-12-31T00:00:00Z', field_changes: [{ field: 'deliveryMessageStatus', from: null, to: 'To Send Postage' }] });
    };
    expect((await put(false)).json).toMatchObject({ on: false });
    expect(tables.mfg_sales_orders![0]!.delivery_message_status).toBeNull();
  });

  it('turned off, it takes back every "To Send Postage" the system set, and leaves the one staff set', async () => {
    const mark = (docNo: string, source: string) => ({ id: docNo, company_id: 1, so_doc_no: docNo, source, created_at: '2026-12-30T00:00:00Z', field_changes: [{ field: 'deliveryMessageStatus', from: null, to: 'To Send Postage' }] });
    const system = Array.from({ length: MOST_MARKS + 1 }, (_, i) => `SO-${i}`);
    tables = {
      app_config: [{ ...POSTAGE_ON }], delivery_orders: [], wa_message_log: [],
      mfg_sales_orders: [...system, 'SO-STAFF'].map((doc_no) => ({ doc_no, company_id: 1, status: 'CONFIRMED', version: 1, delivery_message_status: 'To Send Postage' })),
      mfg_so_audit_log: [...system.map((docNo) => mark(docNo, 'auto-allocation')), mark('SO-STAFF', 'delivery-planning')],
    };
    expect((await put(false)).json).toMatchObject({ on: false });
    expect(tables.mfg_sales_orders!.filter((r) => r.delivery_message_status !== null).map((r) => r.doc_no)).toEqual(['SO-STAFF']);
  });

  it.each(['yes', null, 1])('refuses %s', async (on) => {
    expect((await put(on)).status).toBe(400);
    expect(tables.app_config).toEqual([]);
  });

  it('only holders of settings.manage may read or change it', async () => {
    expect((await put(true, ['scm.config.write'])).status).toBe(403);
    expect((await ask(postageSwitch, 'GET', '/still-open', null, ['scm.config.write'])).status).toBe(403);
    expect((await put(true, ['settings.manage'])).status).toBe(200);
  });

  it('counts the postage DOs in draft and the parcels with SPX, without lorry DOs, finished ones and other companies', async () => {
    const d = (id: string, status: string, extra: Row = {}) => ({ id, company_id: 1, status, delivery_type: 'POSTAGE', ...extra });
    tables.delivery_orders = [d('1', 'DRAFT'), d('2', 'DRAFT', { delivery_type: 'LORRY' }), d('3', 'LOADED'), d('4', 'IN_TRANSIT'), d('5', 'DELIVERED'), d('6', 'CANCELLED'), d('7', 'LOADED', { company_id: 2 })];
    expect((await ask(postageSwitch, 'GET', '/still-open', null)).json).toEqual({ draftDos: 1, lockedSos: 0, parcels: 2 });
  });
});

const ROUTES: Array<[string, Hono<{ Bindings: Env; Variables: Variables }>, string, string, unknown]> = [
  ['Postage Planning', deliveryPlanningPostage, 'GET', '/postage', null],
  ['the SOs ready for SPX', deliveryOrderPostageReady, 'GET', '/postage-ready', null],
  ['checking a conversion', deliveryOrderPostageConvert, 'GET', '/postage-convert?soNumbers=SO-1', null],
  ['Convert to postage', deliveryOrderPostageConvert, 'POST', '/postage-convert', { soNumbers: ['SO-1'] }],
  ['moving back to planning', deliveryOrderPostageConvert, 'POST', '/postage-convert/undo', { soNumbers: ['SO-1'] }],
  ['Stock Locked', deliveryOrderPostageLocks, 'GET', '/postage-locks', null],
  ['releasing stock', deliveryOrderPostageLocks, 'POST', '/postage-locks/release', { salesOrders: [{ soNumber: 'SO-1', version: 1 }] }],
  ['reading a new address', deliveryOrderPostageAddress, 'GET', '/postage-address?soNumber=SO-1', null],
  ['confirming a new address', deliveryOrderPostageAddress, 'POST', '/postage-address', { soNumber: 'SO-1' }],
];
describe('while it is off the server refuses, whoever asks', () => {
  it.each(ROUTES)('%s', async (_name, router, method, path, body) => {
    expect(await ask(router, method, path, body)).toMatchObject({ status: 409, json: { error: 'postage_off' } });
    down = true;
    expect(await ask(router, method, path, body)).toMatchObject({ status: 500, json: { error: 'load_failed' } });
  });
});

describe('someone who may change the settings but has no SCM page', () => {
  it.each([
    ['settings.manage', '/api/scm/postage-switch', 200], ['settings.manage', '/api/scm/postage-switch/still-open', 200],
    ['settings.manage', '/api/scm/mfg-products', 403], ['projects.read', '/api/scm/postage-switch', 403],
  ])('%s asks for %s: %s', async (holds, path, status) => {
    const app = new Hono<{ Bindings: Env; Variables: { user: AuthUser } }>();
    app.use('*', async (c, next) => { c.set('user', { id: 9, permissions: [holds], permissions_set: new Set([holds]), page_access: {} } as unknown as AuthUser); await next(); });
    app.use('/api/scm/*', requireScmAccess);
    app.get('/api/scm/*', (c) => c.text('in'));
    expect((await app.request(path)).status).toBe(status);
  });
});

describe('what goes on to the TMS', () => {
  async function toTms(method: string, path: string) {
    const fetch = vi.fn(async () => Response.json({ from: 'tms' }));
    const app = new Hono<{ Bindings: Env }>();
    app.use('/api/tms/*', tmsForward);
    const res = await app.request(path, { method }, { TMS_API: { fetch } } as unknown as Env);
    return { status: res.status, reached: fetch.mock.calls.length === 1 };
  }
  const CALLS: Array<[string, string, boolean]> = [
    ['POST', '/api/tms/webhooks/spx', true], ['GET', '/api/tms/settings/warehouses', true], ['PUT', '/api/tms/settings/warehouses/w1', true], ['GET', '/api/tms/health', true],
    ['POST', '/api/tms/parcels', false], ['POST', '/api/tms/parcels/book', false], ['GET', '/api/tms/parcels', false], ['POST', '/api/tms/parcels/scan', false],
    ['GET', '/api/tms/couriers', false], ['POST', '/api/tms/settings/../parcels/book', false],
  ];
  it.each(CALLS)('%s %s while it is off: %s', async (method, path, open) => {
    expect(await toTms(method, path)).toEqual(open ? { status: 200, reached: true } : { status: 409, reached: false });
    down = true;
    expect(await toTms(method, path)).toEqual(open ? { status: 200, reached: true } : { status: 503, reached: false });
  });
  it.each(CALLS)('%s %s while it is on', async (method, path) => {
    tables.app_config = [POSTAGE_ON];
    expect(await toTms(method, path)).toEqual({ status: 200, reached: true });
  });
});

describe('what the screens are told', () => {
  const answers = (caller: Parameters<typeof resolveCapabilities>[0], postageOn: boolean) => {
    const all = resolveCapabilities(caller, { postageOn });
    return [all['scm.postage.on'], all['scm.courierSettings.open'], all['scm.postage.switch']];
  };
  it('off: only those who may change it still see Settings > Courier', () => {
    const courier = { permissions: [], position_capabilities: ['scm.do.courier_manage'] };
    expect(answers(courier, false)).toEqual([false, false, false]);
    expect(answers(courier, true)).toEqual([true, true, false]);
    expect(answers({ permissions: ['settings.manage'] }, false)).toEqual([false, true, true]);
    expect(answers({ permissions: ['*'] }, false)).toEqual([false, true, true]);
  });
  it('a failed read hides the screens and never stops a sign-in', async () => {
    tables.app_config = [POSTAGE_ON];
    expect(await postageShownInErp({} as Env)).toBe(true);
    down = true;
    expect(await postageShownInErp({} as Env)).toBe(false);
  });
});
