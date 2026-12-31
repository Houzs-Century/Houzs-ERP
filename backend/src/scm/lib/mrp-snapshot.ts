
/* eslint-disable @typescript-eslint/no-explicit-any -- the untyped supabase-js client this SCM tree passes around (see companyScope.ts header). */
import type { Env } from '../../types';
import { getSupabaseService } from '../../db/supabase';
import { loadLeadBuffers } from '../../services/agents/procurement-learning';
import { computeMrp, type MrpSharedReads, type MrpResult } from '../routes/mrp';
import { postageIsOn } from './postage-switch';
import { refreshUnlessUnchanged } from './scm-change-gate';

type Sb = any;

export const MRP_REFRESH_COMPANY_IDS: readonly number[] = [1, 2];

type LeadBuffers = Parameters<typeof computeMrp>[1]['leadBuffers'];

/** The exact params the MRP page opens with (mrp.ts GET): no filters, undated
    hidden. A snapshot is computed with these, so serving it for a matching
    request needs no post-filtering of the stored result. */
export function isDefaultMrpView(
  catFilter: string | null,
  whFilter: string | null,
  includeUndated: boolean,
): boolean {
  return catFilter === null && whFilter === null && includeUndated === false;
}

/** The page snapshot's body in R2, tagged like the list one. Supabase egress,
    Dec 2026: the MRP page downloaded this ~142 KB body 3,560 times a day. */
export function mrpSnapshotR2Key(companyId: number): string {
  return `mrp-snapshot/${companyId}.json`;
}

/**
 * The stored page snapshot. Reads only `computed_at` from Supabase, then the
 * body from R2 when R2 holds the body of that same row; otherwise the full row,
 * which it then writes to R2 so the next reader pays nothing. The cron's
 * unchanged-touch moves `computed_at` without moving the R2 tag, so the first
 * read after a touch re-fills — one full read a touch, not one a request.
 */
export async function readMrpSnapshot(
  sb: Sb,
  bucket: R2Bucket | null,
  companyId: number | null | undefined,
): Promise<{ result: MrpResult; computedAt: string } | null> {
  if (companyId == null) return null;
  const key = mrpSnapshotR2Key(companyId);
  const computedAt = await readMrpComputedAt(sb, companyId);
  if (computedAt == null) return null;
  const fromR2 = await readSnapshotBodyFromR2(bucket, key, computedAt);
  if (fromR2) return { result: fromR2, computedAt };
  const { data, error } = await sb.from('mrp_snapshots')
    .select('result, computed_at')
    .eq('company_id', companyId)
    .maybeSingle();
  if (error || !data) return null;
  const row = { result: data.result as MrpResult, computedAt: data.computed_at as string };
  await writeSnapshotBodyToR2(bucket, key, JSON.stringify(row.result), row.computedAt);
  return row;
}

export async function readMrpComputedAt(sb: Sb, companyId: number): Promise<string | null> {
  const { data, error } = await sb.from('mrp_snapshots')
    .select('computed_at')
    .eq('company_id', companyId)
    .maybeSingle();
  if (error || !data) return null;
  return data.computed_at as string;
}

/**
 * Recompute the DEFAULT-view MRP result for a company and upsert it. Returns the
 * fresh result + its computedAt. Shared by the Regenerate endpoint and the
 * scheduled refresh job. `leadBuffers` is passed in (the Worker reads it from
 * c.env.DB; the job reads it from its own connection) so this stays free of the
 * Hono context. `nowIso` is injected so the caller controls the timestamp.
 */
export async function refreshMrpSnapshot(
  sb: Sb,
  companyId: number,
  leadBuffers: LeadBuffers,
  nowIso: string,
  sharedReads?: MrpSharedReads,
): Promise<{ result: MrpResult; computedAt: string }> {
  const result = await computeMrp(sb, {
    catFilter: null, whFilter: null, includeUndated: false, companyId, leadBuffers, sharedReads,
  });
  const { error } = await sb.from('mrp_snapshots').upsert(
    { company_id: companyId, result, computed_at: nowIso, updated_at: nowIso },
    { onConflict: 'company_id' },
  );
  if (error) throw new Error(`mrp_snapshot upsert failed: ${error.message}`);
  return { result, computedAt: nowIso };
}

/** The list snapshot body is also kept in R2 (no egress fee), tagged with the
    computed_at of the row it was written with. Supabase egress, Dec 2026: the
    lists downloaded this 2.7 MB body ~850 times a day. */
export function listMrpSnapshotR2Key(companyId: number): string {
  return `mrp-list-snapshot/${companyId}.json`;
}

async function readSnapshotBodyFromR2(bucket: R2Bucket | null, key: string, computedAt: string): Promise<MrpResult | null> {
  if (!bucket) return null;
  try {
    const obj = await bucket.get(key);
    const bodyAt = obj?.customMetadata?.computedAt;
    if (!obj || !bodyAt || Date.parse(bodyAt) !== Date.parse(computedAt)) return null;
    return await obj.json<MrpResult>();
  } catch {
    return null;
  }
}

async function writeSnapshotBodyToR2(bucket: R2Bucket | null, key: string, body: string | ArrayBuffer, computedAtIso: string): Promise<void> {
  if (!bucket) return;
  try {
    await bucket.put(key, body, { customMetadata: { computedAt: computedAtIso } });
  } catch (e) {
    // eslint-disable-next-line no-console -- readers fall back to the Supabase body; the log says why
    console.error(`[mrp-snapshot] r2 put ${key}`, e);
  }
}

/**
 * The stored list snapshot. Reads only `computed_at` from Supabase (pass it in
 * when already known), then the body from R2 when R2 holds the body of that
 * same row; otherwise the full Supabase row.
 */
export async function readListMrpSnapshot(
  sb: Sb,
  bucket: R2Bucket | null,
  companyId: number | null,
  knownComputedAt: string | null,
): Promise<{ result: MrpResult; computedAt: string } | null> {
  if (companyId == null) return null;
  let computedAt = knownComputedAt;
  if (computedAt == null) {
    computedAt = await readListMrpComputedAt(sb, companyId);
    if (computedAt == null) return null;
  }
  const fromR2 = await readSnapshotBodyFromR2(bucket, listMrpSnapshotR2Key(companyId), computedAt);
  if (fromR2) return { result: fromR2, computedAt };
  const { data, error } = await sb.from('mrp_list_snapshots')
    .select('result, computed_at')
    .eq('company_id', companyId)
    .maybeSingle();
  if (error || !data) return null;
  return { result: data.result as MrpResult, computedAt: data.computed_at as string };
}

export async function readListMrpComputedAt(sb: Sb, companyId: number): Promise<string | null> {
  const { data, error } = await sb.from('mrp_list_snapshots')
    .select('computed_at')
    .eq('company_id', companyId)
    .maybeSingle();
  if (error || !data) return null;
  return data.computed_at as string;
}

export async function storeListMrpSnapshot(
  sb: Sb,
  bucket: R2Bucket | null,
  companyId: number,
  result: MrpResult,
  computedAtIso: string,
): Promise<void> {
  const { error } = await sb.from('mrp_list_snapshots').upsert(
    { company_id: companyId, result, computed_at: computedAtIso, updated_at: new Date().toISOString() },
    { onConflict: 'company_id' },
  );
  if (error) throw new Error(`mrp_list_snapshot upsert failed: ${error.message}`);
  await writeSnapshotBodyToR2(bucket, listMrpSnapshotR2Key(companyId), JSON.stringify(result), computedAtIso);
}

export async function refreshListMrpSnapshot(
  sb: Sb,
  bucket: R2Bucket | null,
  companyId: number,
  leadBuffers: LeadBuffers,
  nowIso: string,
  sharedReads?: MrpSharedReads,
): Promise<{ result: MrpResult; computedAt: string }> {
  const result = await computeMrp(sb, {
    catFilter: null, whFilter: null, includeUndated: true, companyId, leadBuffers, sharedReads,
  });
  await storeListMrpSnapshot(sb, bucket, companyId, result, nowIso);
  return { result, computedAt: nowIso };
}

/**
 * Refresh one company's snapshot in the background after a write that moves
 * supply. 2990-0034 (2026-11-02): seven POs cancelled at 11:33 stayed "covered"
 * on the MRP page until the next cron, and the toolbar Refresh only re-reads the
 * same snapshot, so the purchaser saw nothing to re-order. Only companies the
 * cron refreshes: writing a first snapshot for any other company would pin its
 * page to a plan nothing keeps fresh. Never fails the caller's write.
 */
export function deferMrpSnapshotRefresh(c: any, sb: Sb, companyId: number, where: string): void {
  if (!MRP_REFRESH_COMPANY_IDS.includes(companyId)) return;
  const run = (async () => {
    const leadBuffers = await loadLeadBuffers(c.env.DB);
    const sharedReads: MrpSharedReads = new Map();
    const readsStartedAt = new Date().toISOString();
    await refreshMrpSnapshot(sb, companyId, leadBuffers, readsStartedAt, sharedReads);
    await refreshListMrpSnapshot(sb, c.env.POD_BUCKET ?? null, companyId, leadBuffers, readsStartedAt, sharedReads);
  })().catch((e: unknown) => {
    // eslint-disable-next-line no-console -- the Worker log is where a failed background refresh shows
    console.error(`[mrp-snapshot] ${where} company=${companyId}`, e);
  });
  try { c.executionCtx.waitUntil(run); }
  catch { }
}

async function touchSnapshot(sb: Sb, table: 'mrp_snapshots' | 'mrp_list_snapshots', companyId: number, nowIso: string, onlyIfComputedAt: string | null): Promise<boolean> {
  let q = sb.from(table)
    .update({ computed_at: nowIso, updated_at: nowIso })
    .eq('company_id', companyId);
  if (onlyIfComputedAt != null) q = q.eq('computed_at', onlyIfComputedAt);
  const { data, error } = await q.select('company_id');
  if (error) throw new Error(`${table} touch failed: ${error.message}`);
  return Array.isArray(data) && data.length > 0;
}

/** Moves the list snapshot's time and its R2 copy's tag together. The row moves
    only if it still has the R2 copy's time, so a body written in between is
    never paired with the old R2 body; then false sends the cron to a full run. */
export async function touchListSnapshot(sb: Sb, bucket: R2Bucket | null, companyId: number, nowIso: string): Promise<boolean> {
  let copiedFrom: string | null = null;
  if (bucket) {
    try {
      const obj = await bucket.get(listMrpSnapshotR2Key(companyId));
      const bodyAt = obj?.customMetadata?.computedAt;
      if (obj && bodyAt) {
        await bucket.put(listMrpSnapshotR2Key(companyId), await obj.arrayBuffer(), { customMetadata: { computedAt: nowIso } });
        copiedFrom = bodyAt;
      }
    } catch (e) {
      // eslint-disable-next-line no-console -- readers fall back to the Supabase body; the log says why
      console.error(`[mrp-list-snapshot] r2 touch company=${companyId}`, e);
    }
  }
  return touchSnapshot(sb, 'mrp_list_snapshots', companyId, nowIso, copiedFrom);
}

export const MRP_CHANGE_GATE_KEY = 'cron-gate:mrp-snapshot:v2';

/** The scm tables computeMrp's default view is built from (routes/mrp.ts and the loaders it calls in
    lib/mrp-delivered.ts, lib/mrp-pco-incoming.ts, lib/unowned-incoming-cover.ts, lib/dead-stock-tags.ts,
    lib/hard-bound-batch-binding.ts), embeds included. A write to any other table leaves the result as it
    was, so the gate does not count it. */
export const MRP_GATE_TABLES: readonly string[] = [
  'mfg_sales_orders', 'mfg_sales_order_items', 'delivery_orders', 'delivery_order_items',
  'purchase_orders', 'purchase_order_items', 'purchase_order_item_allocations',
  'purchase_consignment_orders', 'purchase_consignment_order_items',
  'grns', 'grn_items', 'inventory_balances', 'inventory_lots',
  'mfg_products', 'suppliers', 'warehouses', 'warehouse_racks', 'state_warehouse_mappings',
  'mrp_category_lead_times', 'mrp_supplier_category_lead_times', 'fabric_trackings', 'dead_stock_tags',
];

/**
 * Refresh every live company's two stored MRP snapshots (page + list) — the scheduled (cron-cadence.ts)
 * job, run from the Worker's `scheduled()` handler where env.DB + the SCM client
 * are already to hand (so no pgrest-shim / lead-buffer plumbing). Best-effort per
 * company: one company's failure is logged and never blocks another's, and the
 * whole job is fire-and-forget (`ctx.waitUntil`) so a slow run never stalls the
 * cron slot. `nowIso` is injected by the caller.
 *
 * When no row of a table the plan is built from (MRP_GATE_TABLES), no lead
 * buffer and not the postage switch (`computeMrp` reads it) changed since the last full run (and that
 * run is under an hour old), the stored results are still right: only their
 * time moves to now, so the lists keep reading them (listMrpMaxAgeMs) with no MRP
 * reads. Supabase egress, 2 Dec 2026: this job read millions of rows a night.
 */
export async function refreshAllMrpSnapshots(env: Env, nowIso: string, today: string): Promise<void> {
  const sb = getSupabaseService(env);
  const leadBuffers = await loadLeadBuffers((env as { DB: unknown }).DB as Parameters<typeof loadLeadBuffers>[0]);
  const bucket = (env as { POD_BUCKET?: R2Bucket }).POD_BUCKET ?? null;
  const views = [
    {
      label: 'mrp-snapshot',
      touch: (companyId: number) => touchSnapshot(sb, 'mrp_snapshots', companyId, nowIso, null),
      refresh: (companyId: number, sharedReads: MrpSharedReads) => refreshMrpSnapshot(sb, companyId, leadBuffers, nowIso, sharedReads),
    },
    {
      label: 'mrp-list-snapshot',
      touch: (companyId: number) => touchListSnapshot(sb, bucket, companyId, nowIso),
      refresh: (companyId: number, sharedReads: MrpSharedReads) => refreshListMrpSnapshot(sb, bucket, companyId, leadBuffers, nowIso, sharedReads),
    },
  ];
  const postageOn = await postageIsOn(sb).catch((e: Error) => {
    // eslint-disable-next-line no-console -- cron outcome line, read in the Worker log
    console.warn('[cron mrp-snapshot] postage switch unreadable, refreshing anyway:', e.message);
    return nowIso;
  });
  await refreshUnlessUnchanged(env, MRP_CHANGE_GATE_KEY, MRP_GATE_TABLES, `${today}|${JSON.stringify(leadBuffers)}|${postageOn}`, async (unchanged) => {
    let allOk = true;
    for (const companyId of MRP_REFRESH_COMPANY_IDS) {
      const sharedReads: MrpSharedReads = new Map();
      for (const v of views) {
        try {
          if (unchanged && await v.touch(companyId)) {
            // eslint-disable-next-line no-console -- cron outcome line, read in the Worker log
            console.log(`[cron ${v.label}] company=${companyId} unchanged, kept`);
            continue;
          }
          const { computedAt } = await v.refresh(companyId, sharedReads);
          // eslint-disable-next-line no-console -- cron outcome line, read in the Worker log
          console.log(`[cron ${v.label}] company=${companyId} computedAt=${computedAt}`);
        } catch (e) {
          allOk = false;
          // eslint-disable-next-line no-console -- cron outcome line, read in the Worker log
          console.error(`[cron ${v.label}] company=${companyId}`, e);
        }
      }
    }
    return allOk;
  });
}
