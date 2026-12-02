import { beforeEach, describe, expect, it, vi } from 'vitest';

const { computeMrp, counter, sbFrom } = vi.hoisted(() => ({
  computeMrp: vi.fn(),
  counter: { value: '100' as string | null },
  sbFrom: vi.fn(),
}));
vi.mock('../src/scm/routes/mrp', () => ({ computeMrp }));
vi.mock('../src/services/agents/procurement-learning', () => ({
  loadLeadBuffers: async () => ({ supplierBufferDays: {}, seasonBufferDays: {} }),
}));
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => ({ from: sbFrom }) }));
vi.mock('../src/scm/lib/scm-change-gate', async (orig) => ({
  ...(await orig<typeof import('../src/scm/lib/scm-change-gate')>()),
  readScmChangeCounter: async () => counter.value,
}));

import { CHANGE_GATE_MAX_SKIP_SECONDS, inputsUnchanged, rememberInputs } from '../src/scm/lib/scm-change-gate';
import { refreshAllMrpSnapshots, MRP_CHANGE_GATE_KEY } from '../src/scm/lib/mrp-snapshot';
import { refreshProcurementOverviewSnapshots, procurementOverviewParams, procurementOverviewKey, scoreWindowFrom, PROCOV_CHANGE_GATE_KEY } from '../src/scm/routes/procurement-overview';
import { writeSwr } from '../src/scm/lib/kv-swr';

function fakeKv() {
  const store = new Map<string, string>();
  const ttl = new Map<string, number | undefined>();
  const kv = {
    get: async (k: string, o?: { type?: string }) => {
      const v = store.get(k);
      if (v === undefined) return null;
      return o?.type === 'json' ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string, o?: { expirationTtl?: number }) => { store.set(k, v); ttl.set(k, o?.expirationTtl); },
    delete: async (k: string) => { store.delete(k); },
  };
  return { kv: kv as unknown as KVNamespace, store, ttl };
}

function mrpSb() {
  const ops: string[] = [];
  sbFrom.mockReset().mockImplementation((table: string) => ({
    upsert: async () => { ops.push(`upsert ${table}`); return { error: null }; },
    update: () => ({
      eq: (_c: string, id: number) => ({
        select: async () => { ops.push(`touch ${table} ${id}`); return { data: [{ company_id: id }], error: null }; },
      }),
    }),
  }));
  return ops;
}

describe('scm change gate', () => {
  it('matches only the stored fingerprint, and stores it for at most the max skip age', async () => {
    const { kv, ttl } = fakeKv();
    expect(await inputsUnchanged(kv, 'k', 'a')).toBe(false);
    await rememberInputs(kv, 'k', 'a');
    expect(await inputsUnchanged(kv, 'k', 'a')).toBe(true);
    expect(await inputsUnchanged(kv, 'k', 'b')).toBe(false);
    expect(ttl.get('k')).toBe(CHANGE_GATE_MAX_SKIP_SECONDS);
  });

  it('never skips when the counter or KV is missing', async () => {
    const { kv } = fakeKv();
    await rememberInputs(kv, 'k', null);
    expect(await inputsUnchanged(kv, 'k', null)).toBe(false);
    expect(await inputsUnchanged(undefined, 'k', 'a')).toBe(false);
  });
});

describe('refreshAllMrpSnapshots skips MRP reads when nothing changed', () => {
  beforeEach(() => {
    computeMrp.mockReset().mockResolvedValue({ skus: [], sofaSets: [] });
    counter.value = '100';
  });

  it('computes, then on an unchanged counter only moves the snapshot time, then computes again after a write', async () => {
    const { kv, store } = fakeKv();
    const env = { SESSION_CACHE: kv, DB: {} } as never;
    let ops = mrpSb();

    await refreshAllMrpSnapshots(env, '2026-12-02T00:00:00Z', '2026-12-02');
    expect(computeMrp).toHaveBeenCalledTimes(4);
    expect(store.get(MRP_CHANGE_GATE_KEY)).toContain('100|2026-12-02|');

    computeMrp.mockClear(); ops = mrpSb();
    await refreshAllMrpSnapshots(env, '2026-12-02T00:15:00Z', '2026-12-02');
    expect(computeMrp).not.toHaveBeenCalled();
    expect(ops).toEqual([
      'touch mrp_snapshots 1', 'touch mrp_list_snapshots 1',
      'touch mrp_snapshots 2', 'touch mrp_list_snapshots 2',
    ]);

    counter.value = '101';
    computeMrp.mockClear(); mrpSb();
    await refreshAllMrpSnapshots(env, '2026-12-02T00:30:00Z', '2026-12-02');
    expect(computeMrp).toHaveBeenCalledTimes(4);

    computeMrp.mockClear(); mrpSb();
    await refreshAllMrpSnapshots(env, '2026-12-03T00:00:00Z', '2026-12-03');
    expect(computeMrp).toHaveBeenCalledTimes(4);
  });

  it('does not remember the inputs when a company failed, so the next run retries', async () => {
    const { kv, store } = fakeKv();
    mrpSb();
    computeMrp.mockRejectedValueOnce(new Error('boom'));
    await refreshAllMrpSnapshots({ SESSION_CACHE: kv, DB: {} } as never, '2026-12-02T00:00:00Z', '2026-12-02');
    expect(store.has(MRP_CHANGE_GATE_KEY)).toBe(false);
  });

  it('always computes when the counter cannot be read', async () => {
    counter.value = null;
    const { kv } = fakeKv();
    const env = { SESSION_CACHE: kv, DB: {} } as never;
    mrpSb();
    await refreshAllMrpSnapshots(env, '2026-12-02T00:00:00Z', '2026-12-02');
    await refreshAllMrpSnapshots(env, '2026-12-02T00:15:00Z', '2026-12-02');
    expect(computeMrp).toHaveBeenCalledTimes(8);
  });
});

describe('refreshProcurementOverviewSnapshots skips the report reads when nothing changed', () => {
  const today = '2026-12-02';
  const keys = () => {
    const monthEnd = '2026-12-31';
    const views = [
      procurementOverviewParams((k) => (k === 'dueTo' ? monthEnd : undefined), today),
      procurementOverviewParams(() => undefined, today),
      procurementOverviewParams((k) => (k === 'from' ? scoreWindowFrom(today) : k === 'to' || k === 'dueTo' ? today : undefined), today),
    ];
    return [1, 2].flatMap((c) => views.map((p) => procurementOverviewKey(c, p)));
  };

  it('re-stores every kept copy without a database read', async () => {
    counter.value = '100';
    const { kv, store } = fakeKv();
    for (const k of keys()) await writeSwr(kv, k, { ok: true, body: { k } }, 60, 120, 0);
    await kv.put(PROCOV_CHANGE_GATE_KEY, `100|${today}`);
    sbFrom.mockReset();
    await refreshProcurementOverviewSnapshots({ SESSION_CACHE: kv } as never, today);
    expect(sbFrom).not.toHaveBeenCalled();
    for (const k of keys()) expect(JSON.parse(store.get(k)!).at).not.toBe(new Date(0).toISOString());
  });

  it('rebuilds when the counter moved', async () => {
    counter.value = '101';
    const { kv } = fakeKv();
    for (const k of keys()) await writeSwr(kv, k, { ok: true, body: {} }, 60, 120, 0);
    await kv.put(PROCOV_CHANGE_GATE_KEY, `100|${today}`);
    sbFrom.mockReset().mockImplementation(() => { throw new Error('db read'); });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await refreshProcurementOverviewSnapshots({ SESSION_CACHE: kv } as never, today);
    expect(sbFrom).toHaveBeenCalled();
    err.mockRestore();
  });
});
