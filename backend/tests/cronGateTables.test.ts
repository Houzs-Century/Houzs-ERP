import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

/** Inserts + updates + deletes per scm table, as pg_stat_user_tables would report them. */
const { computeMrp, tableCounters, sbFrom } = vi.hoisted(() => ({
  computeMrp: vi.fn(),
  tableCounters: new Map<string, number>(),
  sbFrom: vi.fn(),
}));

/** Answers the gate's counter query the way Postgres would: the sum over the tables the query names. */
function sumFor(q: SQL): string {
  const { sql, params } = new PgDialect().sqlToQuery(q);
  const named = new Set(params as string[]);
  const counted = sql.includes('NOT IN') ? (t: string) => !named.has(t) : (t: string) => named.has(t);
  let sum = 0;
  for (const [t, n] of tableCounters) if (counted(t)) sum += n;
  return String(sum);
}

vi.mock('../src/scm/routes/mrp', () => ({ computeMrp }));
vi.mock('../src/services/agents/procurement-learning', () => ({
  loadLeadBuffers: async () => ({ supplierBufferDays: {}, seasonBufferDays: {} }),
}));
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => ({ from: sbFrom }) }));
vi.mock('../src/db/client', () => ({ getDb: () => ({ get: async (q: SQL) => ({ changes: sumFor(q) }) }) }));

import { MRP_GATE_TABLES, refreshAllMrpSnapshots } from '../src/scm/lib/mrp-snapshot';
import { TRANSFER_PLAN_TABLES } from '../src/scm/lib/mrp-transfer-store';
import { PROCOV_GATE_TABLES, procurementOverviewKey, procurementOverviewParams, refreshProcurementOverviewSnapshots, scoreWindowFrom } from '../src/scm/routes/procurement-overview';

function fakeKv() {
  const store = new Map<string, string>();
  const kv = {
    get: async (k: string, o?: { type?: string }) => {
      const v = store.get(k);
      return v === undefined ? null : o?.type === 'json' ? JSON.parse(v) : v;
    },
    put: async (k: string, v: string) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  };
  return { kv: kv as unknown as KVNamespace, store };
}

/** A table neither job reads: a delivery report opening a service case (#6583) writes it every day. */
const UNREAD_TABLE = 'service_cases';

/** A PostgREST read that finds nothing, so a report builds with every figure empty. */
function emptyRead() {
  const q: Record<string, unknown> = { upsert: async () => ({ error: null }) };
  for (const m of ['select', 'eq', 'not', 'in', 'filter', 'gte', 'lte', 'gt', 'is', 'or', 'order', 'range', 'neq', 'maybeSingle']) {
    q[m] = () => q;
  }
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
  return q;
}

/** The report bodies the cron left in KV, for both companies and all three views. */
async function keptCopies(kv: KVNamespace, today: string): Promise<unknown[]> {
  const [y, m] = today.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const views = [
    procurementOverviewParams((k) => (k === 'dueTo' ? monthEnd : undefined), today),
    procurementOverviewParams(() => undefined, today),
    procurementOverviewParams((k) => (k === 'from' ? scoreWindowFrom(today) : k === 'to' || k === 'dueTo' ? today : undefined), today),
  ];
  const out: unknown[] = [];
  for (const c of [1, 2]) {
    for (const p of views) {
      const kept = await kv.get<{ v: unknown }>(procurementOverviewKey(c, p), { type: 'json' });
      out.push(kept?.v ?? null);
    }
  }
  return out;
}

describe('the planning crons count only the tables their report is built from', () => {
  beforeEach(() => {
    computeMrp.mockReset().mockResolvedValue({ skus: [], sofaSets: [] });
    tableCounters.clear();
    tableCounters.set('mfg_sales_order_items', 10);
    tableCounters.set('inventory_lots', 10);
    tableCounters.set(UNREAD_TABLE, 10);
  });

  it('keeps the MRP snapshots when only an unread table was written, and rebuilds when a read one was', async () => {
    const { kv } = fakeKv();
    const env = { SESSION_CACHE: kv, DB: {} } as never;
    sbFrom.mockReset().mockImplementation(() => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      upsert: async () => ({ error: null }),
      update: () => ({ eq: () => { const q = { eq: () => q, select: async () => ({ data: [{ company_id: 1 }], error: null }) }; return q; } }),
    }));

    await refreshAllMrpSnapshots(env, '2026-12-16T00:00:00Z', '2026-12-16');
    expect(computeMrp).toHaveBeenCalledTimes(4);

    tableCounters.set(UNREAD_TABLE, 11);
    computeMrp.mockClear();
    await refreshAllMrpSnapshots(env, '2026-12-16T00:30:00Z', '2026-12-16');
    expect(computeMrp).not.toHaveBeenCalled();

    tableCounters.set('mfg_sales_order_items', 11);
    computeMrp.mockClear();
    await refreshAllMrpSnapshots(env, '2026-12-16T01:00:00Z', '2026-12-16');
    expect(computeMrp).toHaveBeenCalledTimes(4);
  });

  it('keeps the Procurement Overview copies when only an unread table was written, and rebuilds when a read one was', async () => {
    const today = '2026-12-16';
    const { kv } = fakeKv();
    const env = { SESSION_CACHE: kv } as never;
    sbFrom.mockReset().mockImplementation(emptyRead);

    await refreshProcurementOverviewSnapshots(env, today);
    expect(sbFrom).toHaveBeenCalled();
    const built = await keptCopies(kv, today);

    tableCounters.set(UNREAD_TABLE, 11);
    sbFrom.mockReset().mockImplementation(emptyRead);
    await refreshProcurementOverviewSnapshots(env, today);
    expect(sbFrom).not.toHaveBeenCalled();
    expect(await keptCopies(kv, today)).toEqual(built);

    tableCounters.set('inventory_lots', 11);
    await refreshProcurementOverviewSnapshots(env, today);
    expect(sbFrom).toHaveBeenCalled();
    expect(await keptCopies(kv, today)).toEqual(built);
  });
});

/* The gate list is the promise that a kept copy is still right, so a read added
   to a job's path without its table on the list would serve a stale report for
   up to CHANGE_GATE_MAX_SKIP_SECONDS. These files are the whole read path.
   lib/so-stock-allocation.ts is left out on purpose: routes/mrp.ts imports only
   its predicates (freeStockNeedsDs, isBoundLineForCompany, isOwnPoOnlyLine), and
   counting the tables its other exports read would put the allocation lock and
   the SO audit log — both written all day — back in the gate. */
const READ_PATHS: Record<string, { tables: readonly string[]; files: readonly string[]; views: Record<string, readonly string[]> }> = {
  'mrp-snapshot': {
    tables: MRP_GATE_TABLES,
    files: [
      'src/scm/routes/mrp.ts', 'src/scm/lib/mrp-delivered.ts', 'src/scm/lib/mrp-pco-incoming.ts',
      'src/scm/lib/unowned-incoming-cover.ts', 'src/scm/lib/dead-stock-tags.ts', 'src/scm/lib/hard-bound-batch-binding.ts',
    ],
    views: { v_inventory_lots_open: ['inventory_lots', 'warehouses'] },
  },
  'mrp-transfer-plan': {
    tables: TRANSFER_PLAN_TABLES,
    files: [
      'src/scm/routes/mrp.ts', 'src/scm/lib/mrp-delivered.ts', 'src/scm/lib/mrp-returned.ts', 'src/scm/lib/mrp-pco-incoming.ts',
      'src/scm/lib/unowned-incoming-cover.ts', 'src/scm/lib/dead-stock-tags.ts', 'src/scm/lib/hard-bound-batch-binding.ts',
      'src/scm/lib/adjustment-po-receipts.ts', 'src/scm/lib/draft-do-lines.ts', 'src/scm/lib/non-selling-warehouse.ts',
      'src/scm/lib/supplier-bindings.ts', 'src/scm/lib/fabric-supplier-code.ts', 'src/scm/lib/sofa-set-coverage.ts', 'src/scm/lib/committed-shipments.ts',
      'src/scm/lib/mrp-transfer-load.ts', 'src/scm/lib/stock-lot-origin.ts', 'src/scm/lib/shipped-open-lots.ts',
      'src/scm/lib/company-lot-consumptions.ts', 'src/scm/lib/open-demand.ts', 'src/scm/lib/do-line-racks.ts',
    ],
    views: { v_inventory_lots_open: ['inventory_lots', 'warehouses'] },
  },
  'procurement-overview': {
    tables: PROCOV_GATE_TABLES,
    files: ['src/scm/routes/procurement-overview.ts', 'src/scm/lib/open-demand.ts', 'src/scm/lib/receipt-so-assignment.ts', 'src/scm/lib/ds-held-goods.ts'],
    views: { v_inventory_value: ['inventory_lots', 'warehouses'], v_inventory_lots_open: ['inventory_lots', 'warehouses'] },
  },
};

/** Every table a PostgREST read in these files names: `.from('x')` and the embeds `a:x!inner(...)` / `a:x(...)`. */
function tablesRead(files: readonly string[]): string[] {
  const found = new Set<string>();
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const m of src.matchAll(/\.from\('([a-z_]+)'\)/g)) found.add(m[1]);
    for (const m of src.matchAll(/[a-zA-Z_]+:([a-z_]+)(?:!inner)?\s*\(/g)) found.add(m[1]);
  }
  return [...found];
}

describe.each(Object.entries(READ_PATHS))('%s gate list', (_job, { tables, files, views }) => {
  it('names every scm table its report is built from', () => {
    const expand = (t: string) => views[t] ?? [t];
    const missing = tablesRead(files).flatMap(expand).filter((t) => !tables.includes(t));
    expect(missing).toEqual([]);
  });

  it('counts no table the job writes itself', () => {
    for (const written of ['mrp_snapshots', 'mrp_list_snapshots', 'dead_stock_seen']) {
      expect(tables).not.toContain(written);
    }
  });
});
