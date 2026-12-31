import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadTransferContext, createStockTransfer, changes } = vi.hoisted(() => ({ loadTransferContext: vi.fn(), createStockTransfer: vi.fn(), changes: { now: '100' as string | null } }));
vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../middleware/area-guard', () => ({ scmAreaGuard: () => async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../lib/companyScope', async (orig) => ({ ...(await orig<object>()), activeCompanyId: (c: { req: { header: (n: string) => string | undefined } }) => Number(c.req.header('x-co') ?? 1) }));
vi.mock('../../services/agents/procurement-learning', () => ({ loadLeadBuffers: async () => ({ supplierBufferDays: {}, seasonBufferDays: {} }) }));
vi.mock('../lib/mrp-transfer-load', () => ({ loadTransferContext, transferSuggestionsEnabled: (id: unknown) => id != null }));
vi.mock('./stock-transfers', () => ({ createStockTransfer }));
vi.mock('../../db/client', () => ({ getDb: () => ({ get: async () => { if (changes.now === null) throw new Error('counter down'); return { changes: changes.now }; } }) }));

import { mrpTransfers } from './mrp-transfers';
import { fakeSb, POSTAGE_ON, type Row } from '../lib/fake-postgrest';
import { transferPlanR2Key } from '../lib/mrp-transfer-store';
import { LIST_MRP_MAX_AGE_MS } from '../lib/list-mrp-source';

const T0 = Date.parse('2026-12-29T06:00:00.000Z');
const tables: { app_config: Row[] | null } = { app_config: [] };
const iso = (ms: number) => new Date(ms).toISOString();

const context = () => ({
  mrp: { asOf: iso(Date.now()), skus: [], sofaSets: [], stockBinds: [] },
  lots: [], warehouses: new Map(), skuShortages: [], sofaSets: [], rowInfo: new Map(),
});

function fakeR2() {
  const objs = new Map<string, string>();
  return {
    objs,
    bucket: {
      get: async (k: string) => { const body = objs.get(k); return body === undefined ? null : { json: async () => JSON.parse(body) }; },
      put: async (k: string, body: string) => { objs.set(k, body); },
    },
  };
}

function world(bucket: unknown, environment: string) {
  const app = new Hono();
  const sb = { ...fakeSb({ get app_config() { if (tables.app_config === null) throw new Error('unreadable'); return tables.app_config; } }), rpc: async () => ({ data: true, error: null }) };
  app.use('*', async (c, next) => { (c as unknown as { set: (k: string, v: unknown) => void }).set('supabase', sb); await next(); });
  app.route('/', mrpTransfers as unknown as Hono);
  const env = { DB: {}, POD_BUCKET: bucket, SENTRY_ENVIRONMENT: environment };
  const get = async (path: string, co: number) => (await app.request(path, { headers: { 'x-co': String(co) } }, env)).json() as Promise<{ computedAt: string }>;
  const approve = () => app.request('/approve', { method: 'POST', headers: { 'x-co': '1', 'content-type': 'application/json' }, body: JSON.stringify({ moves: [{ suggestionId: 'wh|x|SKU', fromWarehouseId: 'a', qty: 1 }] }) }, env);
  return { get, approve };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  changes.now = '100';
  tables.app_config = [];
  loadTransferContext.mockReset().mockImplementation(async () => context());
});

describe('GET /mrp/transfer-suggestions, reused while nothing it is built from changed', () => {
  it('a second open is the same answer with no recalculation', async () => {
    const w = world(fakeR2().bucket, 'production');
    const first = await w.get('/', 1);
    vi.setSystemTime(T0 + 5 * 60_000);
    expect(await w.get('/', 1)).toEqual(first);
    expect(first.computedAt).toBe(iso(T0));
    expect(loadTransferContext).toHaveBeenCalledTimes(1);
  });

  it('any write to a table it reads makes the next open live', async () => {
    const w = world(fakeR2().bucket, 'production');
    await w.get('/', 1);
    changes.now = '101';
    vi.setSystemTime(T0 + 1_000);
    expect((await w.get('/', 1)).computedAt).toBe(iso(T0 + 1_000));
  });

  it('turning postage by SPX on makes the next open live, and an unreadable switch answers live', async () => {
    const r2 = fakeR2();
    const w = world(r2.bucket, 'production');
    await w.get('/', 1);
    tables.app_config = [POSTAGE_ON];
    await w.get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
    tables.app_config = null;
    await w.get('/', 1);
    await w.get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(4);
  });

  it('a write that lands while the answer is worked out is not hidden by the stored answer', async () => {
    const w = world(fakeR2().bucket, 'production');
    loadTransferContext.mockImplementationOnce(async () => { changes.now = '101'; return context(); });
    await w.get('/', 1);
    await w.get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
  });

  it('a new day, or an answer past the age limit, is worked out again', async () => {
    const w = world(fakeR2().bucket, 'production');
    await w.get('/', 1);
    vi.setSystemTime(T0 + LIST_MRP_MAX_AGE_MS + 1);
    await w.get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.parse('2026-12-29T15:59:00Z'));
    await w.get('/', 1);
    vi.setSystemTime(Date.parse('2026-12-29T16:01:00Z'));
    await w.get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(4);
  });

  it("staging, which falls back to production's files, never serves production's answer", async () => {
    const { bucket } = fakeR2();
    await world(bucket, 'production').get('/', 1);
    await world(bucket, 'staging').get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
  });

  it("never serves one company the other company's answer", async () => {
    const r2 = fakeR2();
    const w = world(r2.bucket, 'production');
    await w.get('/', 1);
    await w.get('/', 2);
    expect(loadTransferContext.mock.calls.map((c) => c[1])).toEqual([1, 2]);
    expect([...r2.objs.keys()]).toEqual([transferPlanR2Key(1), transferPlanR2Key(2)]);
  });

  it('undated included is always live and never stored', async () => {
    const r2 = fakeR2();
    const w = world(r2.bucket, 'production');
    await w.get('/?includeUndated=true', 1);
    await w.get('/?includeUndated=true', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
    expect(r2.objs.size).toBe(0);
  });

  it('an unreadable counter, no bucket, or a failing bucket answers live', async () => {
    const boom = async () => { throw new Error('r2 down'); };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const bucket of [undefined, { get: boom, put: boom }]) expect((await world(bucket, 'production').get('/', 1)).computedAt).toBe(iso(T0));
    const r2 = fakeR2();
    changes.now = null;
    await world(r2.bucket, 'production').get('/', 1);
    await world(r2.bucket, 'production').get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(4);
    expect(r2.objs.size).toBe(0);
    err.mockRestore();
    warn.mockRestore();
  });
});

describe('POST /mrp/transfer-suggestions/approve', () => {
  it('re-checks on a fresh read although an answer is stored and nothing changed', async () => {
    const w = world(fakeR2().bucket, 'production');
    await w.get('/', 1);
    expect((await w.approve()).status).toBe(409);
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
    expect(loadTransferContext.mock.calls[1]![3]).toBe(true);
  });
});
