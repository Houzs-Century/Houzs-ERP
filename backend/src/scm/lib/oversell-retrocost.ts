// ----------------------------------------------------------------------------
// Oversell (short-shipped) retro-costing — app-layer orchestration + the pure
// reference model of the receipt-time reconcile.
//
// THE BUG (money-critical, owner-approved 2026-07-20). The soft "ship anyway"
// oversell path lets a DO ship more than the warehouse holds. The FIFO trigger's
// fn_consume_fifo costs only what is on hand and discards the qty_short, so the
// short units ship at ZERO recorded cost and inventory_balances goes negative.
// The drop-ship receipt reconcile (fn_reconcile_dropship_batch, 0057/0088) only
// catches this up for is_dropship + batched DOs, so a NORMAL oversold DO is never
// retro-costed: COGS stays understated -> margin OVERSTATED permanently, and the
// signed-balance view diverges from the lot-value view forever.
//
// THE FIX. At GRN receipt (the IN that adds stock) reconcileUncostedOuts calls
// the DB function scm.fn_reconcile_uncosted_out (migration 0154) once per
// received (warehouse, product, variant) bucket. That function consumes each
// prior uncosted short OUT's shortfall from the newly-received open lots (plain
// FIFO, real cost), booking consumptions + restamping the OUT COGS; the caller
// then re-stamps the affected DO lines + Sales Invoices. See 0154 for the full
// mechanism and the anti "coverage-theft" guards.
//
// WHY A DB FUNCTION does the actual consumption: it needs atomic SELECT ... FOR
// UPDATE over the FIFO lots, which PostgREST/supabase-js cannot express. Doing it
// in the app layer would open a money-critical race (two receipts double-
// consuming a lot). The wrapper here only orchestrates (which buckets, the
// receipt cutoff) and collects the affected DOs to re-stamp — mirroring how
// reconcileDropshipBatches wraps fn_reconcile_dropship_batch.
//
// planUncostedRetrocost is the PURE, in-memory mirror of what the SQL function
// does. This repo's vitest harness rebuilds only the D1 side (the scm FIFO layer
// is Supabase Postgres + PL/pgSQL and cannot run under the Workers pool), so the
// SQL itself is untestable here — the model is the executable specification the
// SQL is written against, and what oversell-retrocost.test.ts exercises. KEEP THE
// TWO IN LOCKSTEP: any change to fn_reconcile_uncosted_out must change this too.
//
// That instruction was in capitals here and was still missed once (migration
// 0230 narrowed the SQL and left this file untouched, so the test suite went on
// asserting behaviour production no longer had). It is now ENFORCED rather than
// requested: oversell-retrocost.test.ts reads the newest migration that defines
// fn_reconcile_uncosted_out and fails if its guard set is not the guard set
// planUncostedRetrocost implements. Change one, the test names the other.
//
// SQL-ONLY (no lockstep counterpart): the 2026-07-20 enum-coercion hotfix —
// `UPPER(COALESCE(d.status::text, ''))` in fn_reconcile_uncosted_out (0154) and in
// its already-live sibling fn_reconcile_dropship_batch (0155) — is a Postgres
// plan-time fix only. doStatus is a plain string in this model, so the CANCELLED
// guard below (`(m.doStatus ?? '').toUpperCase()`) never reaches Postgres's enum
// input parser and needs no change. The two stay in lockstep on LOGIC; the ::text
// cast has no behavioural effect to mirror.
// ----------------------------------------------------------------------------

import { readAllIn } from './paginate-all';
import { pgrestIn } from './pgrest-in-list';
import { lotFreeQty, type HoldGuard } from './hard-bound-lot-hold';

export type RetroOutMovement = {
  movementId: string;
  doId: string;
  qty: number;
  createdAt: string;
  isDropship: boolean;
  strictBatchCommitted?: boolean;
  doStatus: string;
  alreadyConsumedQty: number;
  alreadyCostedSen: number;
  soDocNos?: string[];
  batchNo?: string | null;
  returnedQty?: number;
};

/** One open FIFO lot in the bucket (inventory_lots, qty_remaining > 0). */
export type RetroLot = {
  lotId: string;
  receivedAt: string;
  qtyRemaining: number;
  unitCostSen: number;
  batchNo?: string | null;
};

export type RetroPlanLine = {
  movementId: string;
  doId: string;
  retroQty: number;
  retroCostSen: number;
  newTotalCostSen: number;
  stillShortQty: number;
};

export type RetroPlan = {
  lines: RetroPlanLine[];
  lotsAfter: RetroLot[];
  totalRetroQty: number;
  affectedDoIds: string[];
};

/**
 * Pure reference model of scm.fn_reconcile_uncosted_out for ONE
 * (warehouse, product, variant) + company bucket. Given the bucket's prior OUT
 * movements, its open lots, and the receipt cutoff, returns the retro-cost plan
 * (which OUTs get topped up, by how much, from which lots) and the resulting lot
 * balances. No I/O — the SQL function performs the same walk atomically under row
 * locks in the database.
 *
 * Guards (identical to the SQL):
 *   - TEMPORAL: only OUTs created strictly before cutoffTs (prior to the receipt)
 *     — the direct defence against diverting a later order's stock.
 *   - is_dropship = false (0088 owns drop-ship) and status <> CANCELLED.
 *   - NOT a STRICT-BATCH per-line commitment (0230) — a bound sofa OUT is the
 *     batched reconcile's alone. A bound non-sofa OUT stays eligible here.
 *   - OLDEST-FIRST (created_at, then movementId) so limited stock covers the
 *     earliest short first.
 *   - IDEMPOTENT: shortfall = abs(qty) - alreadyConsumedQty, so a short already
 *     costed once contributes nothing on a re-run (never double-costed).
 *   - RETURNS NETTED (20261223T1900): an OUT is short by no more than its DO is in
 *     the same batch, i.e. OUT qty less units given back less units consumed.
 *
 * Lot side (20261204T1200, company 1 only): a lot gives an OUT only its
 * lotFreeQty, i.e. never the units another sales order's live hard binding
 * still holds (fn_hard_bound_lot_free_qty). `guard` is null for a bucket no
 * binding can hold (company 2, or lots with no batch); `itemCode` is the bucket's.
 */
export function planUncostedRetrocost(
  movements: RetroOutMovement[],
  lots: RetroLot[],
  cutoffTs: string,
  guard: { itemCode: string; companyId: number | null; holders: HoldGuard['holders'] } | null,
): RetroPlan {
  const lotsAfter: RetroLot[] = lots
    .map((l) => ({ ...l }))
    .sort((a, b) =>
      a.receivedAt < b.receivedAt ? -1
        : a.receivedAt > b.receivedAt ? 1
        : a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0);

  const eligible = movements
    .filter((m) =>
      m.createdAt < cutoffTs &&
      !m.isDropship &&
      !m.strictBatchCommitted &&
      (m.doStatus ?? '').toUpperCase() !== 'CANCELLED')
    .sort((a, b) =>
      a.createdAt < b.createdAt ? -1
        : a.createdAt > b.createdAt ? 1
        : a.movementId < b.movementId ? -1 : a.movementId > b.movementId ? 1 : 0);

  const bucketOf = (m: RetroOutMovement) => `${m.doId}::${m.batchNo ?? ''}`;
  const doShort = new Map<string, number>();
  for (const m of movements) {
    const k = bucketOf(m);
    doShort.set(k, (doShort.get(k) ?? -(m.returnedQty ?? 0)) + Math.abs(m.qty) - m.alreadyConsumedQty);
  }

  const lines: RetroPlanLine[] = [];
  const affected = new Set<string>();
  let totalRetroQty = 0;

  for (const m of eligible) {
    const bucketShort = doShort.get(bucketOf(m)) ?? 0;
    let short = Math.min(Math.abs(m.qty) - m.alreadyConsumedQty, bucketShort);
    if (short <= 0) continue;

    let retroQty = 0;
    let retroCostSen = 0;
    for (const lot of lotsAfter) {
      if (short <= 0) break;
      if (lot.qtyRemaining <= 0) continue;
      const free = guard
        ? lotFreeQty(lot, lotsAfter, guard.itemCode, { companyId: guard.companyId, holders: guard.holders, ownSoDocNos: m.soDocNos ?? [] })
        : lot.qtyRemaining;
      const take = Math.min(free, short);
      if (take <= 0) continue;
      lot.qtyRemaining -= take;
      retroQty += take;
      retroCostSen += take * lot.unitCostSen;
      short -= take;
    }
    if (retroQty === 0) continue;
    doShort.set(bucketOf(m), bucketShort - retroQty);

    lines.push({
      movementId: m.movementId,
      doId: m.doId,
      retroQty,
      retroCostSen,
      newTotalCostSen: m.alreadyCostedSen + retroCostSen,
      stillShortQty: short,
    });
    affected.add(m.doId);
    totalRetroQty += retroQty;
  }

  return { lines, lotsAfter, totalRetroQty, affectedDoIds: [...affected] };
}

/** A (warehouse, product, variant) bucket the reconcile should scan. batch_no is
 *  intentionally NOT part of the key: a normal oversell ships unbatched while the
 *  arriving lot is batched, so the reconcile matches on the SKU and consumes lots
 *  plain-FIFO regardless of batch (see 0154). */
export type UncostedBucket = {
  warehouse_id: string;
  item_code: string;
  variant_key: string;
};

/**
 * Receipt-time retro-cost of oversold NON-drop-ship DO OUTs. After a GRN posts
 * its IN movements (the FIFO trigger having opened the new lots), call this with
 * the received buckets and the receipt cutoff. For each distinct bucket it
 * invokes scm.fn_reconcile_uncosted_out, which consumes every prior uncosted
 * short OUT's shortfall from the new lots (plain FIFO, real cost) and restamps
 * the OUT COGS. Returns the qty reconciled and the DOs whose cost changed so the
 * caller can re-stamp their lines + Sales Invoices.
 *
 * Best-effort, mirroring reconcileDropshipBatches: a missing function (pre-0154)
 * or any error is logged and swallowed so the GRN post is never rolled back — but
 * NOTE it never fabricates a cost: on failure it simply reconciles nothing and
 * the shortfall is retried on the next receipt.
 *
 * @param cutoffTs ISO timestamp captured right AFTER the IN rows post. Only OUTs
 *   created before it (prior shipments) are eligible — the coverage-theft guard.
 */
export async function reconcileUncostedOuts(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  buckets: UncostedBucket[],
  cutoffTs: string,
  performedBy: string | null,
): Promise<{ ok: boolean; reconciled: number; affectedDoIds: string[]; reason?: string }> {
  const seen = new Set<string>();
  const distinct = buckets.filter((b) => {
    const k = `${b.warehouse_id}::${b.item_code}::${b.variant_key ?? ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (distinct.length === 0) return { ok: true, reconciled: 0, affectedDoIds: [] };

  let reconciled = 0;
  for (const b of distinct) {
    try {
      const { data, error } = await sb.rpc('fn_reconcile_uncosted_out', {
        p_warehouse_id: b.warehouse_id,
        p_product_code: b.item_code,
        p_variant_key: b.variant_key ?? '',
        p_before_ts: cutoffTs,
        p_created_by: performedBy,
      });
      if (error) {
        // eslint-disable-next-line no-console
        console.error('[oversell] retro-cost reconcile failed:', error.message);
      } else {
        reconciled += Number(data ?? 0);
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[oversell] retro-cost reconcile exception:', e);
    }
  }

  const affectedDoIds = new Set<string>();
  if (reconciled > 0) {
    try {
      const codes = [...new Set(distinct.map((b) => b.item_code))];
      const whs = [...new Set(distinct.map((b) => b.warehouse_id))];
      const { data: outs, error: outsErr } = await readAllIn(codes, (batch, from, to) => pgrestIn(sb
        .from('inventory_movements')
        .select('source_doc_type, source_doc_id, item_code, warehouse_id, variant_key, created_at')
        .eq('movement_type', 'OUT'), 'item_code', batch)
        .in('warehouse_id', whs)
        .lt('created_at', cutoffTs).order('id').range(from, to));
      if (outsErr) {
        // eslint-disable-next-line no-console
        console.error('[oversell-retrocost] reconcile OUT lookup failed:', (outsErr as { message?: unknown }).message ?? outsErr);
      }
      const bucketKeys = new Set(distinct.map((b) => `${b.warehouse_id}::${b.item_code}::${b.variant_key ?? ''}`));
      for (const m of (outs ?? []) as Array<{ source_doc_type: string | null; source_doc_id: string | null; item_code: string; warehouse_id: string; variant_key: string | null; created_at?: string | null }>) {
        if ((m.source_doc_type ?? '').toUpperCase() !== 'DO' || !m.source_doc_id) continue;
        if (m.created_at != null && m.created_at >= cutoffTs) continue;
        const k = `${m.warehouse_id}::${m.item_code}::${m.variant_key ?? ''}`;
        if (!bucketKeys.has(k)) continue;
        affectedDoIds.add(m.source_doc_id);
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[oversell] affected-DO lookup failed:', e);
    }
  }
  return { ok: true, reconciled, affectedDoIds: [...affectedDoIds] };
}


/** A movement row as any stock-IN path writes it. Typed loose on purpose so both
 *  the strongly-typed writeMovements payloads and the raw
 *  `Record<string, unknown>` inserts (stock take, adjustment) fit without a cast. */
export type PostedMovementRow = {
  movement_type?: unknown;
  warehouse_id?: unknown;
  item_code?: unknown;
  variant_key?: unknown;
  qty?: unknown;
};

/**
 * Retro-cost prior oversold OUTs from the lots a just-committed stock IN opened.
 * Call AFTER the movement rows are written (the FIFO trigger opens the lots on
 * insert, so they exist by the time this runs).
 *
 * Lot-opening test mirrors the FIFO trigger (`inventory-fifo-trigger.sql`):
 * `IN` always opens a lot; `ADJUSTMENT` opens one only when qty > 0 — a negative
 * ADJUSTMENT consumes lots exactly like an OUT and must NOT trigger a reconcile.
 * Rows that open nothing are ignored, so a mixed OUT/IN batch (a GRN warehouse
 * relocate, a resync delta) is safe to pass wholesale.
 *
 * @param rows the movement rows just committed (any mix; filtered here)
 * @param performedBy actor id stamped on the retro-cost consumptions
 */
export async function reconcileUncostedAfterIn(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  rows: PostedMovementRow[] | null | undefined,
  performedBy: string | null,
): Promise<{ reconciled: number; affectedDoIds: string[] }> {
  const none = { reconciled: 0, affectedDoIds: [] as string[] };
  try {
    const buckets: UncostedBucket[] = [];
    for (const r of rows ?? []) {
      const type = String(r?.movement_type ?? '').toUpperCase();
      const opensLot = type === 'IN' || (type === 'ADJUSTMENT' && Number(r?.qty ?? 0) > 0);
      if (!opensLot) continue;
      const warehouseId = typeof r?.warehouse_id === 'string' ? r.warehouse_id : '';
      const itemCode = typeof r?.item_code === 'string' ? r.item_code : '';
      if (!warehouseId || !itemCode) continue;
      buckets.push({
        warehouse_id: warehouseId,
        item_code: itemCode,
        variant_key: typeof r?.variant_key === 'string' ? r.variant_key : '',
      });
    }
    if (buckets.length === 0) return none;

    const cutoffTs = new Date().toISOString();
    const res = await reconcileUncostedOuts(sb, buckets, cutoffTs, performedBy);
    if (res.affectedDoIds.length > 0) {
      try {
        const { restampDoActualCost } = await import('../routes/delivery-orders-mfg');
        const { restampSiFromDo } = await import('./recost');
        for (const doId of res.affectedDoIds) {
          await restampDoActualCost(sb, doId);
          try { await restampSiFromDo(sb, doId); } catch { }
        }
      } catch (e) { /* eslint-disable-next-line no-console */ console.error('[oversell] DO restamp failed:', e); }
    }
    return { reconciled: res.reconciled, affectedDoIds: res.affectedDoIds };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[oversell] post-IN reconcile failed:', e);
    return none;
  }
}
