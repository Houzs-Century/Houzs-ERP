import { beforeEach, describe, expect, it, vi } from 'vitest';

const { computeMrp, counter, postage, sbFrom, counterQueries } = vi.hoisted(() => ({
  postage: { on: false as boolean | null },
  computeMrp: vi.fn(),
  counter: { value: '100' as string | null },
  sbFrom: vi.fn(),
  counterQueries: [] as unknown[],
}));
vi.mock('../src/scm/routes/mrp', () => ({ computeMrp }));
vi.mock('../src/services/agents/procurement-learning', () => ({
  loadLeadBuffers: async () => ({ supplierBufferDays: {}, seasonBufferDays: {} }),
}));
vi.mock('../src/scm/lib/postage-switch', async (orig) => ({ ...(await orig<object>()), postageIsOn: async () => { if (postage.on === null) throw new Error('unreadable'); return postage.on; } }));
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => ({ from: sbFrom }) }));
vi.mock('../src/db/client', () => ({ getDb: () => ({ get: async (q: unknown) => { counterQueries.push(q); return { changes: counter.value }; } }) }));

import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { CHANGE_GATE_MAX_SKIP_SECONDS, refreshUnlessUnchanged } from '../src/scm/lib/scm-change-gate';
import { refreshAllMrpSnapshots, MRP_CHANGE_GATE_KEY, MRP_GATE_TABLES } from '../src/scm/lib/mrp-snapshot';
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

function mrpSb(rowComputedAt: Map<number, string> = new Map()) {
  const ops: string[] = [];
  sbFrom.mockReset().mockImplementation((table: string) => ({
    upsert: async (row: { company_id: number; computed_at: string }) => {
      ops.push(`upsert ${table}`);
      if (table === 'mrp_list_snapshots') rowComputedAt.set(row.company_id, row.computed_at);
      return { error: null };
    },
    update: (set: { computed_at: string }) => ({
      eq: (_c: string, id: number) => {
        let onlyIf: string | null = null;
        const q = {
          eq: (_c2: string, v: string) => { onlyIf = v; return q; },
          select: async () => {
            ops.push(onlyIf ? `touch ${table} ${id} if ${onlyIf}` : `touch ${table} ${id}`);
            if (onlyIf && rowComputedAt.get(id) !== onlyIf) return { data: [], error: null };
            if (table === 'mrp_list_snapshots') rowComputedAt.set(id, set.computed_at);
            return { data: [{ company_id: id }], error: null };
          },
        };
        return q;
      },
    }),
  }));
  return ops;
}

function fakeR2() {
  const objs = new Map<string, { body: string; computedAt: string }>();
  const bucket = {
    get: async (k: string) => {
      const o = objs.get(k);
      return o ? { customMetadata: { computedAt: o.computedAt }, arrayBuffer: async () => new TextEncoder().encode(o.body).buffer } : null;
    },
    put: async (k: string, v: string | ArrayBuffer, o: { customMetadata: { computedAt: string } }) => {
      objs.set(k, { body: typeof v === 'string' ? v : new TextDecoder().decode(v), computedAt: o.customMetadata.computedAt });
      return {};
    },
  };
  return { bucket, objs };
}

describe('refreshUnlessUnchanged', () => {
  const run = async (env: never, ok = true) => {
    let seen: boolean | null = null;
    await refreshUnlessUnchanged(env, 'k', ['mfg_sales_order_items'], 'd', async (u) => { seen = u; return ok; });
    return seen;
  };

  it('says unchanged only for the fingerprint stored at the last full run, kept for the max skip age', async () => {
    counter.value = '100';
    const { kv, ttl, store } = fakeKv();
    const env = { SESSION_CACHE: kv } as never;
    expect(await run(env)).toBe(false);
    expect(store.get('k')).toBe('100|d');
    expect(ttl.get('k')).toBe(CHANGE_GATE_MAX_SKIP_SECONDS);
    expect(await run(env)).toBe(true);
    counter.value = '101';
    expect(await run(env)).toBe(false);
  });

  it('does not store the fingerprint when a part failed', async () => {
    counter.value = '100';
    const { kv, store } = fakeKv();
    await run({ SESSION_CACHE: kv } as never, false);
    expect(store.has('k')).toBe(false);
  });

  it('never says unchanged without a counter or KV', async () => {
    counter.value = null;
    const { kv } = fakeKv();
    const env = { SESSION_CACHE: kv } as never;
    await run(env);
    expect(await run(env)).toBe(false);
    counter.value = '100';
    expect(await run({} as never)).toBe(false);
  });

  it('counts only the tables it was given, leaving GPS fixes, the WhatsApp log and the job own snapshots out', async () => {
    counterQueries.length = 0;
    await run({} as never);
    const { sql, params } = new PgDialect().sqlToQuery(counterQueries[0] as SQL);
    expect(sql).not.toContain('NOT IN');
    expect(params).toEqual(['scm', 'mfg_sales_order_items']);
    for (const noise of ['lorry_positions', 'wa_message_log', 'mrp_snapshots', 'mrp_list_snapshots']) {
      expect(MRP_GATE_TABLES).not.toContain(noise);
    }
    for (const input of ['mfg_sales_order_items', 'purchase_order_items', 'inventory_balances', 'mfg_sales_orders']) {
      expect(MRP_GATE_TABLES).toContain(input);
    }
  });
});

describe('refreshAllMrpSnapshots skips MRP reads when nothing changed', () => {
  beforeEach(() => {
    postage.on = false;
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

  it('computes again after postage by SPX is turned on or off, or while that cannot be read, with no other write', async () => {
    const { kv } = fakeKv();
    const env = { SESSION_CACHE: kv, DB: {} } as never;
    const runs = async (on: boolean | null, minute: number) => {
      postage.on = on;
      computeMrp.mockClear(); mrpSb();
      await refreshAllMrpSnapshots(env, new Date(Date.UTC(2026, 11, 2, 0, minute)).toISOString(), '2026-12-02');
      return computeMrp.mock.calls.length;
    };
    expect([await runs(false, 0), await runs(true, 15), await runs(true, 30), await runs(false, 45), await runs(null, 50), await runs(null, 55)]).toEqual([4, 4, 0, 4, 4, 4]);
  });

  it('writes the list body to R2 and, when unchanged, moves its tag with the row; a row changed in between gets a full run', async () => {
    const { kv } = fakeKv();
    const { bucket, objs } = fakeR2();
    const env = { SESSION_CACHE: kv, DB: {}, POD_BUCKET: bucket } as never;
    const rows = new Map<number, string>();
    mrpSb(rows);
    await refreshAllMrpSnapshots(env, '2026-12-02T00:00:00Z', '2026-12-02');
    expect(objs.get('mrp-list-snapshot/1.json')).toEqual({ body: '{"skus":[],"sofaSets":[]}', computedAt: '2026-12-02T00:00:00Z' });

    rows.set(2, '2026-12-02T00:05:00Z');
    computeMrp.mockClear();
    const ops = mrpSb(rows);
    await refreshAllMrpSnapshots(env, '2026-12-02T00:15:00Z', '2026-12-02');
    expect(ops).toEqual([
      'touch mrp_snapshots 1', 'touch mrp_list_snapshots 1 if 2026-12-02T00:00:00Z',
      'touch mrp_snapshots 2', 'touch mrp_list_snapshots 2 if 2026-12-02T00:00:00Z', 'upsert mrp_list_snapshots',
    ]);
    expect(computeMrp).toHaveBeenCalledTimes(1);
    expect(objs.get('mrp-list-snapshot/1.json')!.computedAt).toBe('2026-12-02T00:15:00Z');
    expect(objs.get('mrp-list-snapshot/2.json')!.computedAt).toBe('2026-12-02T00:15:00Z');
    expect(rows.get(2)).toBe('2026-12-02T00:15:00Z');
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
