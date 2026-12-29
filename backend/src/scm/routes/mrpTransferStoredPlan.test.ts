import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadTransferContext, createStockTransfer } = vi.hoisted(() => ({ loadTransferContext: vi.fn(), createStockTransfer: vi.fn() }));
vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../middleware/area-guard', () => ({ scmAreaGuard: () => async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../lib/companyScope', async (orig) => ({ ...(await orig<object>()), activeCompanyId: (c: { req: { header: (n: string) => string | undefined } }) => Number(c.req.header('x-co') ?? 1) }));
vi.mock('../../services/agents/procurement-learning', () => ({ loadLeadBuffers: async () => ({ supplierBufferDays: {}, seasonBufferDays: {} }) }));
vi.mock('../lib/mrp-transfer-load', () => ({ loadTransferContext, transferSuggestionsEnabled: (id: unknown) => id != null }));
vi.mock('./stock-transfers', () => ({ createStockTransfer }));

import { mrpTransfers } from './mrp-transfers';
import { transferPlanR2Key, transferPlanUsable } from '../lib/mrp-transfer-store';
import { LIST_MRP_MAX_AGE_MS } from '../lib/list-mrp-source';

const T0 = Date.parse('2026-12-29T06:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const context = () => ({
  mrp: { asOf: iso(Date.now()), skus: [], sofaSets: [], stockBinds: [] },
  lots: [], warehouses: new Map(), skuShortages: [], sofaSets: [], rowInfo: new Map(), sofaInfo: new Map(),
});

function fakeR2() {
  const objs = new Map<string, { body: string; customMetadata: Record<string, string> }>();
  return {
    objs,
    bucket: {
      get: async (k: string) => { const o = objs.get(k); return o ? { customMetadata: o.customMetadata, json: async () => JSON.parse(o.body) } : null; },
      head: async (k: string) => { const o = objs.get(k); return o ? { customMetadata: o.customMetadata } : null; },
      put: async (k: string, body: string, opts: { customMetadata: Record<string, string> }) => { objs.set(k, { body, customMetadata: opts.customMetadata }); },
    },
  };
}

function world(bucket: unknown) {
  const mrpAt = new Map<number, string>([[1, iso(T0 - 60_000)], [2, iso(T0 - 60_000)]]);
  const sb = {
    from: () => ({ select: () => ({ eq: (_col: string, id: number) => ({ maybeSingle: async () => ({ data: mrpAt.has(id) ? { computed_at: mrpAt.get(id) } : null, error: null }) }) }) }),
    rpc: async () => ({ data: true, error: null }),
  };
  const app = new Hono();
  app.use('*', async (c, next) => { (c as unknown as { set: (k: string, v: unknown) => void }).set('supabase', sb); await next(); });
  app.route('/', mrpTransfers as unknown as Hono);
  const env = { DB: {}, POD_BUCKET: bucket };
  const get = async (path: string, co: number) => (await app.request(path, { headers: { 'x-co': String(co) } }, env)).json() as Promise<{ computedAt: string }>;
  const approve = () => app.request('/approve', { method: 'POST', headers: { 'x-co': '1', 'content-type': 'application/json' }, body: JSON.stringify({ moves: [{ suggestionId: 'wh|x|SKU', fromWarehouseId: 'a', qty: 1 }] }) }, env);
  return { get, approve, mrpAt };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  loadTransferContext.mockReset().mockImplementation(async () => context());
});

describe('GET /mrp/transfer-suggestions, stored between MRP refreshes', () => {
  it('a second open is served from storage, the same answer, with no recalculation', async () => {
    const w = world(fakeR2().bucket);
    const first = await w.get('/', 1);
    vi.setSystemTime(T0 + 5 * 60_000);
    expect(await w.get('/', 1)).toEqual(first);
    expect(first.computedAt).toBe(iso(T0));
    expect(loadTransferContext).toHaveBeenCalledTimes(1);
  });

  it('recalculates once the MRP table was refreshed after the stored answer', async () => {
    const w = world(fakeR2().bucket);
    await w.get('/', 1);
    w.mrpAt.set(1, iso(T0 + 1_000));
    vi.setSystemTime(T0 + 2_000);
    expect((await w.get('/', 1)).computedAt).toBe(iso(T0 + 2_000));
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
  });

  it('never serves one company the other company\'s answer', async () => {
    const r2 = fakeR2();
    const w = world(r2.bucket);
    await w.get('/', 1);
    await w.get('/', 2);
    expect(loadTransferContext.mock.calls.map((c) => c[1])).toEqual([1, 2]);
    expect([...r2.objs.keys()]).toEqual([transferPlanR2Key(1), transferPlanR2Key(2)]);
  });

  it('undated included is always live and never stored', async () => {
    const r2 = fakeR2();
    const w = world(r2.bucket);
    await w.get('/?includeUndated=true', 1);
    await w.get('/?includeUndated=true', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
    expect(r2.objs.size).toBe(0);
  });

  it('no bucket, or a failing one, answers live', async () => {
    const boom = async () => { throw new Error('r2 down'); };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const bucket of [undefined, { get: boom, head: boom, put: boom }]) {
      expect((await world(bucket).get('/', 1)).computedAt).toBe(iso(T0));
    }
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });
});

describe('POST /mrp/transfer-suggestions/approve', () => {
  it('re-checks on a fresh read although an answer is stored, and the next open recalculates', async () => {
    const w = world(fakeR2().bucket);
    await w.get('/', 1);
    vi.setSystemTime(T0 + 1_000);
    expect((await w.approve()).status).toBe(409);
    expect(loadTransferContext).toHaveBeenCalledTimes(2);
    expect(loadTransferContext.mock.calls[1]![3]).toBe(true);
    vi.setSystemTime(T0 + 2_000);
    await w.get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(3);
    vi.setSystemTime(T0 + 3_000);
    await w.get('/', 1);
    expect(loadTransferContext).toHaveBeenCalledTimes(3);
  });
});

describe('transferPlanUsable', () => {
  const mrp = iso(T0 - 1_000);
  it('needs a plan started at or after the MRP table, after the last approval, within the age limit', () => {
    expect(transferPlanUsable(iso(T0), mrp, null, T0)).toBe(true);
    expect(transferPlanUsable(iso(T0), iso(T0), null, T0)).toBe(true);
    expect(transferPlanUsable(iso(T0), iso(T0 + 1), null, T0)).toBe(false);
    expect(transferPlanUsable(iso(T0), mrp, iso(T0), T0)).toBe(false);
    expect(transferPlanUsable(iso(T0), mrp, iso(T0 - 1), T0)).toBe(true);
    expect(transferPlanUsable(iso(T0), mrp, null, T0 + LIST_MRP_MAX_AGE_MS)).toBe(true);
    expect(transferPlanUsable(iso(T0), mrp, null, T0 + LIST_MRP_MAX_AGE_MS + 1)).toBe(false);
  });
  it('a missing or unreadable time is never usable', () => {
    expect(transferPlanUsable(null, mrp, null, T0)).toBe(false);
    expect(transferPlanUsable(iso(T0), null, null, T0)).toBe(false);
    expect(transferPlanUsable(iso(T0), mrp, '', T0)).toBe(false);
  });
});
