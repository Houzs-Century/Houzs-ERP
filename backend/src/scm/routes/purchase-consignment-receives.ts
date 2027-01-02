
import { yymmFor } from '../../services/documentRefs';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import { consignmentAudit, CONSIGNMENT_AUDIT_SPECS, CONSIGNMENT_AUDIT_NOTE } from '../lib/consignment-audit';
import { pcReceiveCancelBlocker, pcReceiveCancelReason } from '../lib/pc-receive-cancel-guard';
import type { Env, Variables } from '../env';
import { qtyCapRefusal } from '../lib/qty-cap';
import { dateOrNull, coerceEmptyDates } from '../lib/date-coerce';
import { buildVariantSummary, computeVariantKey, type VariantAttrs } from '../shared';
import {
  orderSofaModuleRowsWithinBuilds,
  sortSoLinesByGroupRank,
} from '../shared/so-line-display';
import { writeMovements, defaultWarehouseId, resolveWarehouseLotCosts } from '../lib/inventory-movements';
import { withReversalRefs } from '../lib/reversal-pairing';
import { loadKnownPurchaseCostSen, normalizeMaterialCode } from '../lib/zero-cost-receipt-guard';
import { reconcileUncostedAfterIn } from '../lib/oversell-retrocost';
import { paginateAll, chunkIn, readAllIn, readAll } from '../lib/paginate-all';
import { grnLineNetReceived } from '../lib/po-net-received';
import { assertSourceLinesInCompany, assertWarehouseInCompany } from '../lib/ref-in-company';
import { mintMonthlyDocNo } from '../lib/doc-no';
import { scopeToCompany, activeCompanyId, stampCompany, companyDocPrefix,
  requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY,
  isCrossCompanySource, crossCompanyConversionBlocked } from '../lib/companyScope';
import { todayMyt } from '../lib/my-time';
import { changedLockedCols, identityLockedRefusal } from '../shared/header-inherited-lock';
import { PCR_LOCK_COLS, PCR_LOCK_LABELS } from '../shared/document-policy';
import { enrichLinesWithFabricSupplierCode } from '../lib/fabric-supplier-code';
import { stockBucketKeyResolver } from '../lib/stock-bucket-key';
import { reverseWouldGoNegative } from '../lib/stock-reverse-guard';
import { deferScmAfterCommit, runScmPgCommand } from '../lib/pg-supabase-transaction';
import { scheduleStockAllocationAfterCommand } from '../lib/stock-allocation-job';
import { refuseWithoutWriting } from '../lib/no-write-refusal';
import { planPcReceiveRelocation, requestedWarehouseId, PC_RECEIVE_GOODS_LEFT_MESSAGE,
  type PcReceiveRelocationRow, type PcReceiveStockMove } from '../lib/pc-receive-relocate';

export const purchaseConsignmentReceives = new Hono<{ Bindings: Env; Variables: Variables }>();
purchaseConsignmentReceives.use('*', supabaseAuth);
purchaseConsignmentReceives.use('*', consignmentAudit(CONSIGNMENT_AUDIT_SPECS.PC_RECEIVE));

/* The IN cost for a consignment-receive line, in tiers (owner 2026-08-20). A
 * consignment receive is legitimately 0-priced (the supplier still owns the
 * goods until settlement), so we never BLOCK it the way GRN does; we resolve the
 * missing cost instead of opening a 0-cost lot a later sale would under-cost on:
 *   1. the line's own price, if any;
 *   2. else the SKU's current on-hand weighted-avg cost (open lots);
 *   3. else its last KNOWN historical purchase cost (any priced lot — covers a
 *      SKU that was priced but is now fully sold out, which tier 2 misses);
 *   4. else 0 — a genuinely never-priced SKU, same as GRN allows.
 * `undefined` (not 0) means "no value at this tier": a present-but-0 on-hand cost
 * wins over the historical tier, preserving the pre-existing `?? ` semantics. */
export function resolvePcReceiveUnitCostSen(
  lineCostSen: number,
  onHandBucketCostSen: number | undefined,
  historicalCostSen: number | undefined,
): number {
  if (lineCostSen > 0) return lineCostSen;
  if (onHandBucketCostSen !== undefined) return onHandBucketCostSen;
  if (historicalCostSen !== undefined) return historicalCostSen;
  return 0;
}

async function postPcReceiveAndRollup(sb: any, receiveId: string): Promise<{ ok: true; recountError?: string; movementErrors?: string[] } | { ok: false; reason: string; status?: number }> {
  const { data: items } = await sb.from('purchase_consignment_receive_items')
    .select('pc_order_item_id')
    .eq('pc_receive_id', receiveId);

  const touchedPcoItemIds = (items ?? [])
    .map((it: { pc_order_item_id: string | null }) => it.pc_order_item_id);
  const recount = await recomputePcoReceived(sb, touchedPcoItemIds);

  const { data, error } = await sb.from('purchase_consignment_receives').update({
    status: 'POSTED',
    posted_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('id', receiveId).neq('status', 'CLOSED').neq('status', 'CANCELLED').select('id, status, posted_at').maybeSingle();
  if (error) return { ok: false, reason: error.message, status: 500 };
  if (!data) return { ok: false, reason: 'cannot_post', status: 409 };

  let movementErrors: string[] = [];
  try { movementErrors = await resyncReceiveInventory(sb, receiveId, null, null); }
  catch (e) { movementErrors = [`resync failed: ${e instanceof Error ? e.message : 'unknown'}`]; }

  return {
    ok: true,
    ...(recount.ok ? {} : { recountError: recount.reason }),
    ...(movementErrors.length ? { movementErrors } : {}),
  };
}

async function resyncReceiveInventory(sb: any, receiveId: string, performedBy: string | null, atomic: Context | null): Promise<string[]> {
  const { data: header } = await sb.from('purchase_consignment_receives')
    .select('receive_number, status, warehouse_id, pc_order_no, company_id').eq('id', receiveId).maybeSingle();
  if (!header) return [];
  const status = ((header as { status: string | null }).status ?? '').toUpperCase();
  const receiveNo = (header as { receive_number: string }).receive_number ?? receiveId;
  const cancelled = status === 'CANCELLED';

  const batchNo = (header as { pc_order_no: string | null }).pc_order_no ?? null;
  const warehouseId = (header as { warehouse_id: string | null }).warehouse_id
    ?? (await defaultWarehouseId(sb, (header as { company_id?: number | null }).company_id ?? undefined));

  type Bucket = { item_code: string; variant_key: string; product_name: string | null; qty: number; unit_cost_sen: number };
  const targetByBucket = new Map<string, Bucket>();
  if (!cancelled && warehouseId) {
    const { data: lines } = await sb.from('purchase_consignment_receive_items')
      .select('item_code, material_name, qty_accepted, unit_price_sen, item_group, variants')
      .eq('pc_receive_id', receiveId);
    // Commander 2026-06-18 — a consignment receive often carries a 0 price (the
    // supplier still owns the goods until settlement), so fall back to the SKU's
    // current on-hand weighted-avg cost instead of opening a 0-cost FIFO lot a
    // later sale would consume and under-state COGS on. Same fix the sales-side
    // consignment-returns.ts got for BUG-2026-06-07-001; this in-path was missed.
    //
    // Owner 2026-08-20 — the on-hand fallback misses a SKU that WAS priced but is
    // now fully sold out (resolveWarehouseLotCosts reads only OPEN lots), so a
    // repeat 0-price consignment receipt of it still opened a 0-cost lot. This is
    // the residual the "match GRN" review flagged — but the right fix is NOT
    // GRN's block-and-ack (a consignment receive is LEGITIMATELY 0-priced, so
    // blocking every one would fight the normal case): it is a second, silent
    // cost tier. Below the on-hand cost we consult the SKU's last KNOWN historical
    // purchase cost (the same inventory_lots lookup GRN's guard uses), so a
    // known-cost SKU never opens a 0-cost lot, with zero operator friction. A
    // genuinely never-priced SKU still books at 0 — same as GRN lets it.
    const costByBucket = await resolveWarehouseLotCosts(sb, warehouseId);
    const zeroPricedCodes = ((lines ?? []) as Array<{ item_code: string; unit_price_sen: number | null }>)
      .filter((l) => !(Number(l.unit_price_sen ?? 0) > 0))
      .map((l) => l.item_code);
    const histCost = zeroPricedCodes.length
      ? await loadKnownPurchaseCostSen(sb, zeroPricedCodes, (header as { company_id?: number | null }).company_id ?? null)
      : new Map<string, number>();
    const keyOf = await stockBucketKeyResolver(sb, (header as { company_id?: number | null }).company_id ?? null,
      ((lines ?? []) as Array<{ item_code: string; item_group: string | null; variants: unknown }>).map((it) => ({ item_code: it.item_code, item_group: it.item_group ?? null, variants: it.variants ?? null, warehouse_id: warehouseId })));
    for (const it of ((lines ?? []) as Array<{ item_code: string; material_name: string | null; qty_accepted: number | null; unit_price_sen: number | null; item_group: string | null; variants: unknown }>)) {
      const qty = Number(it.qty_accepted ?? 0);
      if (qty <= 0) continue;
      const vk = keyOf({ item_code: it.item_code, item_group: it.item_group ?? null, variants: it.variants ?? null, warehouse_id: warehouseId });
      const lineCost = Number(it.unit_price_sen ?? 0);
      const unitCost = resolvePcReceiveUnitCostSen(
        lineCost,
        costByBucket.get(`${it.item_code}::${vk}`),
        histCost.get(normalizeMaterialCode(it.item_code)),
      );
      const k = `${it.item_code}::${vk}`;
      const cur = targetByBucket.get(k);
      if (cur) cur.qty += qty;
      else targetByBucket.set(k, { item_code: it.item_code, variant_key: vk, product_name: it.material_name, qty, unit_cost_sen: unitCost });
    }
  }

  const { data: movs } = await sb.from('inventory_movements')
    .select('movement_type, warehouse_id, item_code, variant_key, batch_no, qty, total_cost_sen, product_name')
    .eq('source_doc_id', receiveId)
    .in('source_doc_type', ['PC_RECEIVE', 'STOCK_TRANSFER']);
  type Agg = { in_qty: number; out_qty: number; product_name: string | null };
  const aggByBucket = new Map<string, Agg>();
  for (const m of (movs ?? []) as Array<{ movement_type: string; warehouse_id: string; item_code: string; variant_key: string | null; batch_no?: string | null; qty: number; total_cost_sen: number | null; product_name: string | null }>) {
    const k = `${m.item_code}::${m.variant_key ?? ''}`;
    let a = aggByBucket.get(k);
    if (!a) { a = { in_qty: 0, out_qty: 0, product_name: m.product_name }; aggByBucket.set(k, a); }
    if (m.movement_type === 'IN') a.in_qty += Number(m.qty ?? 0);
    else if (m.movement_type === 'OUT') a.out_qty += Number(m.qty ?? 0);
    if (!a.product_name) a.product_name = m.product_name;
  }

  const lotBatch = batchNo ?? ((movs ?? []).length === 0 ? receiveNo : null);
  type MovOut = Parameters<typeof writeMovements>[1][number];
  const writes: MovOut[] = [];
  const pcReceiveEmitted = new Set<string>();
  for (const k of new Set<string>([...targetByBucket.keys(), ...aggByBucket.keys()])) {
    const t = targetByBucket.get(k);
    const a = aggByBucket.get(k) ?? { in_qty: 0, out_qty: 0, product_name: null };
    const delta = (t?.qty ?? 0) - (a.in_qty - a.out_qty);
    if (delta === 0) continue;
    if (!warehouseId) continue;
    const [pc, vk] = k.split('::');
    const pname = t?.product_name ?? a.product_name ?? null;
    if (delta > 0) {
      const neverMoved = a.in_qty === 0 && a.out_qty === 0;
      const usePcReceive = neverMoved && !pcReceiveEmitted.has(`${pc}::${vk}`);
      if (usePcReceive) pcReceiveEmitted.add(`${pc}::${vk}`);
      writes.push({
        movement_type: 'IN', warehouse_id: warehouseId, item_code: pc ?? '', variant_key: vk ?? '', product_name: pname,
        qty: delta, unit_cost_sen: t?.unit_cost_sen ?? 0,
        source_doc_type: usePcReceive ? 'PC_RECEIVE' : 'STOCK_TRANSFER',
        source_doc_id: receiveId, source_doc_no: receiveNo,
        ...(lotBatch ? { batch_no: lotBatch } : {}),
        performed_by: performedBy,
        notes: usePcReceive ? 'Consignment stock received IN' : 'PC Receive resync: line qty increased / added.',
      });
    } else {
      writes.push({
        movement_type: 'OUT', warehouse_id: warehouseId, item_code: pc ?? '', variant_key: vk ?? '', product_name: pname,
        qty: -delta,
        source_doc_type: 'STOCK_TRANSFER',
        source_doc_id: receiveId, source_doc_no: cancelled ? `${receiveNo}-CANCEL` : receiveNo,
        ...(lotBatch ? { batch_no: lotBatch } : {}),
        performed_by: performedBy,
        notes: cancelled ? 'PC Receive cancelled — stock out again' : 'PC Receive resync: line qty reduced / deleted.',
      });
    }
  }

  if (writes.length === 0) return [];
  const resyncCompanyId = (header as { company_id?: number | null }).company_id ?? null;
  const paired = await withReversalRefs(sb, writes, { sourceDocTypes: ['PC_RECEIVE', 'STOCK_TRANSFER'], docId: receiveId, companyId: resyncCompanyId });
  if (!paired.ok) return [paired.reason];
  const res = await writeMovements(sb, paired.rows, resyncCompanyId);
  if (atomic) {
    if (!res.ok) return [res.reason ?? 'PC receive inventory resync failed'];
    const posted = paired.rows;
    deferScmAfterCommit(atomic, async () => { await reconcileUncostedAfterIn(atomic.get('supabase'), posted, performedBy); });
    await scheduleStockAllocationAfterCommand(atomic, sb, `pc-receive-append:${receiveId}`);
    return [];
  }
  if (res.ok) await reconcileUncostedAfterIn(sb, paired.rows, performedBy);
  try {
    const { recomputeAllocationAfterSave } = await import('../lib/stock-allocation-job');
    await recomputeAllocationAfterSave(sb, 'purchase-consignment-receive');
  } catch { }
  return res.ok ? [] : [res.reason ?? 'PC receive inventory resync failed'];
}

const HEADER =
  'id, receive_number, purchase_consignment_order_id, pc_order_no, supplier_id, received_at, delivery_note_ref, status, notes, ' +
  'warehouse_id, ' +
  'currency, subtotal_sen, tax_sen, total_sen, ' +
  'posted_at, created_at, created_by, updated_at';
const ITEM =
  'id, pc_receive_id, pc_order_item_id, material_kind, item_code, material_name, supplier_sku, ' +
  'qty_received, qty_accepted, qty_rejected, rejection_reason, unit_price_sen, notes, ' +
  'item_group, description, description2, uom, discount_sen, variants, ' +
  'gap_inches, divan_height_inches, divan_price_sen, leg_height_inches, leg_price_sen, ' +
  'custom_specials, line_suffix, special_order_price_sen, ' +
  'line_total_sen, delivery_date, unit_cost_sen, ' +
  'invoiced_qty, returned_qty, created_at, ' +
  'rack_id';

const nextNumber = async (sb: any, prefix: string, table: string, col: string, c: any): Promise<string> => {
  const yymm = yymmFor();
  const p = companyDocPrefix(c);
  return mintMonthlyDocNo(sb, table, col, `${p}${prefix}-${yymm}`);
};

async function recomputePcReceiveTotals(sb: any, receiveId: string) {
  const { data: items, error: itemsErr } = await sb.from('purchase_consignment_receive_items')
    .select('line_total_sen')
    .eq('pc_receive_id', receiveId);
  if (itemsErr) {
    /* eslint-disable-next-line no-console */
    console.error('[pcr-recompute] item read failed — header left unchanged:', receiveId, itemsErr.message);
    return;
  }
  const subtotal = (items ?? []).reduce((s: number, r: any) => s + (r.line_total_sen ?? 0), 0);
  const { error: updErr } = await sb.from('purchase_consignment_receives').update({
    subtotal_sen: subtotal,
    total_sen: subtotal,
    updated_at: new Date().toISOString(),
  }).eq('id', receiveId);
  if (updErr) {
    /* eslint-disable-next-line no-console */
    console.error('[pcr-recompute] header update failed — totals left STALE:', receiveId, updErr.message);
  }
}

async function verifyPcReceiveOverReceipt(
  sb: any,
  receiveId: string,
  pcoItemIds: Array<string | null | undefined>,
): Promise<{ pcoItemId: string; requested: number; remaining: number } | { unreadable: string } | null> {
  const ids = [...new Set(pcoItemIds.filter((x): x is string => Boolean(x)))];
  if (ids.length === 0) return null;
  try {
    const { data: pcoItems } = await sb.from('purchase_consignment_order_items')
      .select('id, qty').in('id', ids);
    const capById = new Map<string, number>(
      ((pcoItems ?? []) as Array<{ id: string; qty: number }>).map((r) => [r.id, r.qty ?? 0]),
    );
    const { data: sib, error: sibErr } = await readAllIn(ids, (batch, from, to) => sb.from('purchase_consignment_receive_items')
      .select('pc_order_item_id, qty_accepted, pc_receive_id')
      .in('pc_order_item_id', batch).order('created_at').order('id').range(from, to));
    if (sibErr) return { unreadable: sibErr.message };
    const sibRows = (sib ?? []) as Array<{ pc_order_item_id: string; qty_accepted: number; pc_receive_id: string }>;
    const receiveIds = [...new Set(sibRows.map((r) => r.pc_receive_id).filter(Boolean))];
    const cancelled = new Set<string>();
    if (receiveIds.length > 0) {
      const { data: gs } = await sb.from('purchase_consignment_receives').select('id, status').in('id', receiveIds);
      for (const g of (gs ?? []) as Array<{ id: string; status: string }>) {
        if (g.status === 'CANCELLED') cancelled.add(g.id);
      }
    }
    const liveByPcoi = new Map<string, number>();
    const thisReceiveByPcoi = new Map<string, number>();
    for (const r of sibRows) {
      if (cancelled.has(r.pc_receive_id)) continue;
      const q = Number(r.qty_accepted ?? 0);
      liveByPcoi.set(r.pc_order_item_id, (liveByPcoi.get(r.pc_order_item_id) ?? 0) + q);
      if (r.pc_receive_id === receiveId) thisReceiveByPcoi.set(r.pc_order_item_id, (thisReceiveByPcoi.get(r.pc_order_item_id) ?? 0) + q);
    }
    for (const pcoiId of ids) {
      const cap = capById.get(pcoiId) ?? 0;
      const live = liveByPcoi.get(pcoiId) ?? 0;
      if (live > cap) {
        const mine = thisReceiveByPcoi.get(pcoiId) ?? 0;
        return { pcoItemId: pcoiId, requested: mine, remaining: cap - (live - mine) };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function recomputePcoReceived(
  sb: any,
  pcoItemIds: Array<string | null | undefined>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const ids = [...new Set(pcoItemIds.filter((x): x is string => Boolean(x)))];
  if (ids.length === 0) return { ok: true };

  try {
    const { data: rlines, error: rlinesErr } = await readAllIn(ids, (batch, from, to) => sb.from('purchase_consignment_receive_items')
      .select('pc_order_item_id, qty_accepted, returned_qty, returned_closed_qty, pc_receive_id')
      .in('pc_order_item_id', batch).order('created_at').order('id').range(from, to));
    if (rlinesErr) return { ok: false, reason: `received lines: ${rlinesErr.message}` };
    const rows = (rlines ?? []) as Array<{ pc_order_item_id: string; qty_accepted: number; returned_qty: number; returned_closed_qty: number; pc_receive_id: string }>;
    const receiveIds = [...new Set(rows.map((r) => r.pc_receive_id).filter(Boolean))];
    const cancelled = new Set<string>();
    if (receiveIds.length > 0) {
      const { data: gs } = await sb.from('purchase_consignment_receives').select('id, status').in('id', receiveIds);
      for (const g of (gs ?? []) as Array<{ id: string; status: string }>) {
        if (g.status === 'CANCELLED') cancelled.add(g.id);
      }
    }
    const recvByPcoi = new Map<string, number>(ids.map((id) => [id, 0]));
    for (const r of rows) {
      if (cancelled.has(r.pc_receive_id)) continue;
      recvByPcoi.set(r.pc_order_item_id, (recvByPcoi.get(r.pc_order_item_id) ?? 0) + grnLineNetReceived(r));
    }
    const itemWrites = await Promise.all([...recvByPcoi.entries()].map(([pcoiId, recv]) =>
      sb.from('purchase_consignment_order_items').update({ received_qty: recv }).eq('id', pcoiId),
    ));
    const itemErr = itemWrites.find((r: { error?: { message?: string } | null }) => r?.error);
    if (itemErr) {
      return { ok: false, reason: `received_qty write failed: ${itemErr.error?.message ?? 'unknown'}` };
    }

    const { data: pcoiRows } = await sb.from('purchase_consignment_order_items')
      .select('purchase_consignment_order_id').in('id', ids);
    const pcoIds = [...new Set(((pcoiRows ?? []) as Array<{ purchase_consignment_order_id: string }>)
      .map((r) => r.purchase_consignment_order_id).filter(Boolean))];
    for (const pcoId of pcoIds) {
      const { data: lines } = await sb.from('purchase_consignment_order_items')
        .select('qty, received_qty').eq('purchase_consignment_order_id', pcoId);
      const ll = (lines ?? []) as Array<{ qty: number; received_qty: number }>;
      if (ll.length === 0) continue;
      const anyReceived = ll.some((l) => (l.received_qty ?? 0) > 0);
      const fully = ll.every((l) => (l.received_qty ?? 0) >= l.qty);
      const newStatus = fully ? 'RECEIVED' : anyReceived ? 'PARTIALLY_RECEIVED' : 'SUBMITTED';
      const { data: head } = await sb.from('purchase_consignment_orders')
        .select('received_at').eq('id', pcoId).maybeSingle();
      const prevReceivedAt = (head as { received_at: string | null } | null)?.received_at ?? null;
      const patch: Record<string, unknown> = { status: newStatus, updated_at: new Date().toISOString() };
      patch.received_at = fully ? (prevReceivedAt ?? new Date().toISOString()) : null;
      const { error: pcoErr } = await sb.from('purchase_consignment_orders')
        .update(patch).eq('id', pcoId).neq('status', 'CANCELLED');
      if (pcoErr) {
        return { ok: false, reason: `PC order status write failed for ${pcoId}: ${pcoErr.message ?? 'unknown'}` };
      }
    }
    return { ok: true };
  } catch (e) {
    console.error('[recomputePcoReceived] best-effort recount failed', { pcoItemIds: ids, error: e });
    return { ok: false, reason: (e as Error)?.message ?? 'recount threw' };
  }
}

/* Header field-level lock (owner 2026-08-20, §8 GAP-1) — supplier + currency freeze
   once a PC Return exists. Column set + labels come from the ONE rulebook
   (shared/document-policy.ts) so they can't drift from the siblings. */
const PCR_IDENTITY_LOCK_COLS = PCR_LOCK_COLS;
const PCR_IDENTITY_LABELS = PCR_LOCK_LABELS;

async function pcReceiveHasDownstream(sb: any, receiveId: string): Promise<{ error: string; message: string } | null> {
  const { data, error } = await sb.from('purchase_consignment_receive_items')
    .select('returned_qty').eq('pc_receive_id', receiveId);
  if (error) {
    return { error: 'downstream_check_failed', message: `Could not check whether this Receive has a Consignment Return, so it is locked for safety — try again (${error.message}).` };
  }
  const any = ((data ?? []) as Array<{ returned_qty: number }>)
    .some((r) => (r.returned_qty ?? 0) > 0);
  if (any) return { error: 'pc_receive_has_downstream', message: 'Receive has a Consignment Return — delete it first to edit' };
  return null;
}

function computePcReceiveFlags(items: Array<{ qty_accepted?: number | null; returned_qty?: number | null }>) {
  const accepted = items.filter((r) => (r.qty_accepted ?? 0) > 0);
  const hasChildren = items.some((r) => (r.returned_qty ?? 0) > 0);
  const fullyReturned = accepted.length > 0 && accepted.every((r) => (r.returned_qty ?? 0) >= (r.qty_accepted ?? 0));
  return { has_children: hasChildren, fully_returned: fullyReturned };
}

/** Return numbers per Receive, for the list's "PC Return No." column. A Receive with no Return has no entry. */
export function pcReturnNumbersByReceive(rows: Array<{ pc_receive_id: string; return_number: string }>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of rows) {
    out.set(r.pc_receive_id, [...(out.get(r.pc_receive_id) ?? []), r.return_number]);
  }
  return out;
}

purchaseConsignmentReceives.get('/', async (c) => {
  const sb = c.get('supabase');
  let q = sb.from('purchase_consignment_receives').select(`${HEADER}, supplier:suppliers(id, code, name), purchase_consignment_order:purchase_consignment_orders(id, pc_number), warehouse:warehouses(id, code)`).order('received_at', { ascending: false });
  const status = c.req.query('status'); if (status) q = q.eq('status', status);
  const supplierId = c.req.query('supplierId'); if (supplierId) q = q.eq('supplier_id', supplierId);
  q = scopeToCompany(q, c);
  q = q.order('id');
  const { data, error } = await readAll((from, to) => q.range(from, to));
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);

  const rows = (data ?? []) as Array<{ id: string } & Record<string, unknown>>;
  const ids = rows.map((g) => g.id);
  const linesByReceive = new Map<string, Array<{ qty_accepted: number | null; returned_qty: number | null }>>();
  if (ids.length > 0) {
    const { data: lineRows, error: lineErr } = await readAllIn(ids, (batch, from, to) => sb
      .from('purchase_consignment_receive_items')
      .select('pc_receive_id, qty_accepted, returned_qty')
      .in('pc_receive_id', batch).order('created_at').order('id').range(from, to));
    if (lineErr) return c.json({ error: 'load_failed', reason: lineErr.message }, 500);
    for (const li of (lineRows ?? []) as Array<{ pc_receive_id: string; qty_accepted: number | null; returned_qty: number | null }>) {
      const arr = linesByReceive.get(li.pc_receive_id) ?? [];
      arr.push({ qty_accepted: li.qty_accepted, returned_qty: li.returned_qty });
      linesByReceive.set(li.pc_receive_id, arr);
    }
  }
  const { data: returnRows, error: returnErr } = ids.length > 0
    ? await readAllIn(ids, (batch, from, to) => scopeToCompany(sb.from('purchase_consignment_returns').select('pc_receive_id, return_number').in('pc_receive_id', batch), c).neq('status', 'CANCELLED').order('return_date', { ascending: true }).order('return_number', { ascending: true }).order('id').range(from, to))
    : { data: [], error: null };
  if (returnErr) return c.json({ error: 'load_failed', reason: returnErr.message }, 500);
  const returnsByReceive = pcReturnNumbersByReceive(returnRows as Array<{ pc_receive_id: string; return_number: string }>);
  const receives = rows.map((g) => ({
    ...g,
    total_sen: (g.total_sen as number | null | undefined) ?? 0,
    ...computePcReceiveFlags(linesByReceive.get(g.id) ?? []),
    return_numbers: returnsByReceive.get(g.id) ?? [],
  }));
  return c.json({ grns: receives });
});

purchaseConsignmentReceives.get('/outstanding-pco-items', async (c) => {
  const sb = c.get('supabase');
  const { data: items, error } = await scopeToCompany(
    sb
      .from('purchase_consignment_order_items')
      .select(`
      id, purchase_consignment_order_id, material_kind, item_code, material_name, item_group,
      description, qty, received_qty, unit_price_sen, warehouse_id, variants, delivery_date,
      pco:purchase_consignment_orders!inner ( id, pc_number, supplier_id, status, po_date, expected_at,
        purchase_location_id, supplier:suppliers ( code, name ) )
    `),
    c,
  )
    .order('purchase_consignment_order_id', { ascending: false })
    .limit(500);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);

  type Row = {
    id: string; purchase_consignment_order_id: string; material_kind: string; item_code: string;
    material_name: string; item_group: string | null; description: string | null;
    qty: number; received_qty: number; unit_price_sen: number;
    warehouse_id: string | null; variants: unknown; delivery_date: string | null;
    pco: {
      id: string; pc_number: string; supplier_id: string; status: string;
      po_date: string; expected_at: string | null; purchase_location_id: string | null;
      supplier: { code: string; name: string } | null;
    };
  };

  const rows = ((items ?? []) as unknown as Row[])
    .filter((r) => r.pco.status === 'SUBMITTED' || r.pco.status === 'PARTIALLY_RECEIVED')
    .filter((r) => r.qty - (r.received_qty ?? 0) > 0);

  const outstanding = rows.map((r) => ({
    pcoItemId:       r.id,
    pcoId:           r.pco.id,
    pcoDocNo:        r.pco.pc_number,
    itemCode:        r.item_code,
    description:     r.description ?? r.material_name,
    itemGroup:       r.item_group ?? '',
    qty:             r.qty,
    receivedQty:     r.received_qty ?? 0,
    remainingQty:    r.qty - (r.received_qty ?? 0),
    unitPriceSen:  r.unit_price_sen,
    warehouseId:     r.warehouse_id,
    variants:        r.variants,
    deliveryDate:    r.delivery_date ?? null,
    supplierId:      r.pco.supplier_id,
    supplierCode:    r.pco.supplier?.code ?? '',
    supplierName:    r.pco.supplier?.name ?? '',
    poDate:          r.pco.po_date,
    expectedAt:      r.pco.expected_at,
  }));

  return c.json({ items: outstanding });
});

export type PcReceiveLineDownstream = { docNumber: string; docType: 'PR'; qty: number; status: string };
export async function pcReceiveLineDownstream(
  sb: any,
  receiveItemIds: string[],
): Promise<Map<string, PcReceiveLineDownstream[]>> {
  const out = new Map<string, PcReceiveLineDownstream[]>();
  const ids = [...new Set(receiveItemIds.filter((x): x is string => Boolean(x)))];
  if (ids.length === 0) return out;

  const { data: prLines, error: prLinesErr } = await readAllIn(ids, (batch, from, to) => sb
    .from('purchase_consignment_return_items')
    .select('pc_receive_item_id, qty_returned, purchase_consignment_return_id')
    .in('pc_receive_item_id', batch).order('id').range(from, to));
  if (prLinesErr) throw new Error(`purchase_consignment_return_items: ${prLinesErr.message}`);
  const rows = (prLines ?? []) as Array<{ pc_receive_item_id: string | null; qty_returned: number; purchase_consignment_return_id: string }>;
  const prIds = [...new Set(rows.map((r) => r.purchase_consignment_return_id).filter(Boolean))];
  if (prIds.length === 0) return out;
  const { data: prHeads } = await sb.from('purchase_consignment_returns').select('id, return_number, status').in('id', prIds);
  const prMeta = new Map<string, { docNumber: string; status: string }>();
  for (const p of (prHeads ?? []) as Array<{ id: string; return_number: string | null; status: string | null }>) {
    if ((p.status ?? '').toUpperCase() === 'CANCELLED') continue;
    prMeta.set(p.id, { docNumber: p.return_number ?? '—', status: (p.status ?? '').toUpperCase() });
  }
  for (const r of rows) {
    if (!r.pc_receive_item_id) continue;
    const meta = prMeta.get(r.purchase_consignment_return_id);
    if (!meta) continue;
    const arr = out.get(r.pc_receive_item_id) ?? [];
    arr.push({ docNumber: meta.docNumber, docType: 'PR', qty: Number(r.qty_returned ?? 0), status: meta.status });
    out.set(r.pc_receive_item_id, arr);
  }
  return out;
}

purchaseConsignmentReceives.get('/outstanding-order-lines', async (c) => {
  const sb = c.get('supabase');
  const { data: orders, error: oErr } = await paginateAll((from, to) => scopeToCompany(
    sb
      .from('purchase_consignment_orders')
      .select('id, pc_number, supplier_id, status, supplier:suppliers(id, code, name)'),
    c,
  )
    .neq('status', 'CANCELLED')
    .order('pc_number', { ascending: false }).order('id')
    .range(from, to));
  if (oErr) return c.json({ error: 'load_failed', reason: oErr.message }, 500);
  const orderList = (orders ?? []) as Array<{ id: string; pc_number: string; supplier_id: string | null; supplier?: { name?: string | null } | null }>;
  if (orderList.length === 0) return c.json({ lines: [] });
  const orderById = new Map(orderList.map((o) => [o.id, o]));
  const orderIds = orderList.map((o) => o.id);

  const { data: items, error: iErr } = await chunkIn<Record<string, unknown>>(orderIds, (batch, from, to) => sb
    .from('purchase_consignment_order_items')
    .select('id, purchase_consignment_order_id, material_kind, item_code, material_name, supplier_sku, item_group, description, uom, qty, received_qty, unit_price_sen, variants')
    .in('purchase_consignment_order_id', batch).order('created_at').order('id')
    .range(from, to));
  if (iErr) return c.json({ error: 'load_failed', reason: iErr.message }, 500);
  const itemList = (items ?? []) as Array<Record<string, unknown>>;

  const lines = itemList.map((it) => {
    const o = orderById.get(it.purchase_consignment_order_id as string);
    const ordered = Number(it.qty ?? 0);
    const received = Number(it.received_qty ?? 0);
    return {
      orderItemId: it.id as string,
      purchaseConsignmentOrderId: it.purchase_consignment_order_id as string,
      pcNumber: o?.pc_number ?? '',
      supplierId: o?.supplier_id ?? null,
      supplierName: o?.supplier?.name ?? null,
      materialKind: (it.material_kind as string) ?? 'OTHER',
      itemCode: it.item_code as string,
      materialName: (it.material_name as string) ?? '',
      supplierSku: (it.supplier_sku as string | null) ?? null,
      itemGroup: (it.item_group as string | null) ?? null,
      description: (it.description as string | null) ?? null,
      uom: (it.uom as string | null) ?? null,
      ordered,
      received,
      outstanding: ordered - received,
      unitPriceSen: Number(it.unit_price_sen ?? 0),
      variants: it.variants ?? null,
    };
  }).filter((l) => l.outstanding > 0);

  return c.json({ lines });
});

purchaseConsignmentReceives.get('/:id', async (c) => {
  const sb = c.get('supabase'); const id = c.req.param('id');
  const [h, i] = await Promise.all([
    scopeToCompany(sb.from('purchase_consignment_receives').select(`${HEADER}, supplier:suppliers(id, code, name), purchase_consignment_order:purchase_consignment_orders(id, pc_number)`).eq('id', id), c).maybeSingle(),
    sb.from('purchase_consignment_receive_items').select(ITEM).eq('pc_receive_id', id).order('created_at'),
  ]);
  if (h.error) return c.json({ error: 'load_failed', reason: h.error.message }, 500);
  if (!h.data) return c.json({ error: 'not_found' }, 404);
  const itemRows = (i.data ?? []) as Array<{ qty_accepted?: number | null; returned_qty?: number | null }>;
  const receive = { ...(h.data as Record<string, unknown>), ...computePcReceiveFlags(itemRows) };

  type PcrLineRow = Record<string, unknown> & { id: string; pc_order_item_id: string | null; item_code: string };
  const lineItems = orderSofaModuleRowsWithinBuilds(
    sortSoLinesByGroupRank(
      ((i.data ?? []) as unknown as Array<Record<string, unknown> & { id: string; pc_order_item_id: string | null; item_code: string }>)
        .map((it): PcrLineRow => ({ ...it, item_code: it.item_code })),
      (r) => r.item_group as string | null | undefined,
    ),
  );
  const headerReceivedAt = (h.data as { received_at?: string | null }).received_at ?? null;
  const pcoItemIds = [...new Set(lineItems.map((it) => it.pc_order_item_id).filter((x): x is string => Boolean(x)))];
  const pcoNoByItemId = new Map<string, string>();
  const downstreamMap = await pcReceiveLineDownstream(sb, lineItems.map((it) => it.id));
  if (pcoItemIds.length > 0) {
    const { data: pcoiRows } = await sb.from('purchase_consignment_order_items')
      .select('id, pco:purchase_consignment_orders ( pc_number )')
      .in('id', pcoItemIds);
    for (const r of (pcoiRows ?? []) as Array<{ id: string; pco: { pc_number: string } | Array<{ pc_number: string }> | null }>) {
      const pco = Array.isArray(r.pco) ? r.pco[0] : r.pco;
      if (pco?.pc_number) pcoNoByItemId.set(r.id, pco.pc_number);
    }
  }
  const items = lineItems.map((it) => ({
    ...it,
    source_pco_number: it.pc_order_item_id ? (pcoNoByItemId.get(it.pc_order_item_id) ?? null) : null,
    received_at: headerReceivedAt,
    downstream: downstreamMap.get(it.id) ?? [],
  }));
  // Stamp each line's supplier fabric code so the on-screen line reads
  // "BF-01 (PC151-01)" — same READ enrichment as the SO/PO/DO/SI details
  // (owner 2026-07-24). ONE batched query; fail-soft.
  await enrichLinesWithFabricSupplierCode(sb, c, items);
  return c.json({ grn: receive, items });
});

purchaseConsignmentReceives.get('/:id/linked', async (c) => {
  const sb = c.get('supabase'); const id = c.req.param('id');

  const [recvRes, prRes] = await Promise.all([
    scopeToCompany(sb.from('purchase_consignment_receives')
      .select('id, purchase_consignment_order_id, purchase_consignment_order:purchase_consignment_orders(id, pc_number)')
      .eq('id', id), c)
      .maybeSingle(),
    sb.from('purchase_consignment_returns')
      .select('id, return_number, status, return_date')
      .eq('pc_receive_id', id)
      .order('return_date', { ascending: false }),
  ]);

  if (recvRes.error) return c.json({ error: 'load_failed', reason: recvRes.error.message }, 500);
  if (!recvRes.data) return c.json({ error: 'not_found' }, 404);
  if (prRes.error)  return c.json({ error: 'load_failed', reason: prRes.error.message  }, 500);

  const raw = recvRes.data as unknown as {
    purchase_consignment_order?: { id: string; pc_number: string } | Array<{ id: string; pc_number: string }> | null;
  };
  const pcoJoin = raw.purchase_consignment_order;
  const pco: { id: string; pc_number: string } | null =
    Array.isArray(pcoJoin) ? (pcoJoin[0] ?? null) : (pcoJoin ?? null);

  return c.json({
    purchaseConsignmentOrder: pco,
    returns:                  prRes.data ?? [],
  });
});

purchaseConsignmentReceives.post('/', async (c) => {
  /* company-scope: the parent PC Order named in the body is refused when it
     belongs to another company (isCrossCompanySource, below); the other by-id
     writes roll back the header this handler just inserted. Verified 2026-08-13. */
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (body.status === 'DRAFT') return c.json({ error: 'draft_status_not_supported', message: 'Consignment receives post immediately on create.' }, 400);
  if (!body.supplierId) return c.json({ error: 'supplier_required' }, 400);
  const items = body.items as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(items) || !items.length) return c.json({ error: 'items_required' }, 400);

  const sb = c.get('supabase'); const user = c.get('user');

  {
    const acceptedByPcoItem = new Map<string, number>();
    for (const it of items) {
      const pcoItemId = (it.pcOrderItemId as string | undefined) ?? null;
      if (!pcoItemId) continue;
      const accepted = Number(it.qtyAccepted ?? it.qtyReceived ?? 0);
      acceptedByPcoItem.set(pcoItemId, (acceptedByPcoItem.get(pcoItemId) ?? 0) + accepted);
    }
    if (acceptedByPcoItem.size > 0) {
      const xl = await assertSourceLinesInCompany(sb, c, 'purchase_consignment_order_items', [...acceptedByPcoItem.keys()]);
      if (!xl.ok) return c.json(xl.body, xl.status);
      const { data: pcoItems } = await sb.from('purchase_consignment_order_items')
        .select('id, qty, received_qty').in('id', [...acceptedByPcoItem.keys()]);
      const remByPcoItem = new Map<string, number>(
        ((pcoItems ?? []) as Array<{ id: string; qty: number; received_qty: number }>)
          .map((r) => [r.id, (r.qty ?? 0) - (r.received_qty ?? 0)]),
      );
      for (const [pcoItemId, accepted] of acceptedByPcoItem) {
        const remaining = remByPcoItem.get(pcoItemId) ?? 0;
        if (accepted > remaining) {
          return c.json({ error: 'qty_exceeds_remaining', pcoItemId, requested: accepted, remaining }, 409);
        }
      }
    }
  }

  {
    const whCheck = await assertWarehouseInCompany(sb, body.warehouseId, activeCompanyId(c) ?? null);
    if (!whCheck.ok) return c.json(whCheck.body, whCheck.status);
  }

  const receiveNumber = await nextNumber(sb, 'PCR', 'purchase_consignment_receives', 'receive_number', c);

  const pcOrderId = (body.purchaseConsignmentOrderId as string | undefined) ?? null;
  let pcOrderNo: string | null = null;
  if (pcOrderId) {
    const { data: pcoHead } = await sb.from('purchase_consignment_orders').select('pc_number, company_id').eq('id', pcOrderId).maybeSingle();
    const pco = pcoHead as { pc_number?: string | null; company_id?: number | null } | null;
    if (pco && isCrossCompanySource(pco.company_id, c)) {
      return c.json(crossCompanyConversionBlocked(pco.pc_number ?? null, pco.company_id, c), 409);
    }
    pcOrderNo = pco?.pc_number ?? null;
  }

  const { data: header, error: hErr } = await sb.from('purchase_consignment_receives').insert({
    company_id: activeCompanyId(c),
    receive_number: receiveNumber,
    purchase_consignment_order_id: pcOrderId,
    pc_order_no: pcOrderNo,
    supplier_id: body.supplierId,
    received_at: dateOrNull(body.receivedAt) ?? todayMyt(),
    delivery_note_ref: (body.deliveryNoteRef as string) ?? null,
    notes: (body.notes as string) ?? null,
    warehouse_id: (body.warehouseId as string | undefined) ?? null,
    status: 'POSTED',
    posted_at: new Date().toISOString(),
    created_by: user.id,
  }).select(HEADER).single();
  if (hErr) return c.json({ error: 'insert_failed', reason: hErr.message }, 500);
  const h = header as unknown as { id: string; receive_number: string };

  const rows = items.map((it) => {
    const qtyReceived = Number(it.qtyReceived ?? 0);
    const unitPriceSen = Number(it.unitPriceSen ?? 0);
    const discountSen = Number(it.discountSen ?? 0);
    return {
      pc_receive_id: h.id,
      pc_order_item_id: (it.pcOrderItemId as string | undefined) ?? null,
      material_kind: it.materialKind,
      item_code: it.itemCode,
      material_name: it.materialName,
      supplier_sku: (it.supplierSku as string | undefined) ?? null,
      qty_received: qtyReceived,
      qty_accepted: Number(it.qtyAccepted ?? it.qtyReceived ?? 0),
      qty_rejected: Number(it.qtyRejected ?? 0),
      rejection_reason: (it.rejectionReason as string | undefined) ?? null,
      unit_price_sen: unitPriceSen,
      discount_sen: discountSen,
      line_total_sen: (qtyReceived * unitPriceSen) - discountSen,
      delivery_date: dateOrNull(it.deliveryDate),
      unit_cost_sen: Number(it.unitCostSen ?? 0),
      notes: (it.notes as string | undefined) ?? null,
      item_group: (it.itemGroup as string | undefined) ?? null,
      variants: it.variants ?? null,
      description: (it.description as string | undefined) ?? null,
      description2: buildVariantSummary(String(it.itemGroup ?? ''), (it.variants as Record<string, unknown> | null) ?? null) || null,
      rack_id: (it.rackId as string | undefined) || null,
    };
  });
  const { error: iErr } = await sb.from('purchase_consignment_receive_items').insert(stampCompany(rows, c));
  if (iErr) { await sb.from('purchase_consignment_receives').delete().eq('id', h.id); return c.json({ error: 'items_insert_failed', reason: iErr.message }, 500); }

  {
    const over = await verifyPcReceiveOverReceipt(sb, h.id, items.map((it) => (it.pcOrderItemId as string | undefined) ?? null));
    if (over) {
      await sb.from('purchase_consignment_receive_items').delete().eq('pc_receive_id', h.id);
      await sb.from('purchase_consignment_receives').delete().eq('id', h.id);
      if ('unreadable' in over) return c.json({ error: 'load_failed', reason: over.unreadable }, 500);
      return c.json({ error: 'qty_exceeds_remaining', pcoItemId: over.pcoItemId, requested: over.requested, remaining: over.remaining }, 409);
    }
  }

  const posted = await postPcReceiveAndRollup(sb, h.id);
  await recomputePcReceiveTotals(sb, h.id);

  const postedErrs = posted.ok && posted.movementErrors?.length ? posted.movementErrors : undefined;
  return c.json({ id: h.id, grnNumber: h.receive_number, ...(postedErrs ? { movementErrors: postedErrs } : {}) }, 201);
});

export const createPcReceiveFromPcosHandler = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  /* company-scope: both source reads below are SCOPED, so another company's PC
     Order is not visible here at all; the by-id writes are this handler's own
     rollback. */
  const sb = c.get('supabase'); const user = c.get('user');
  let body: { purchaseConsignmentOrderIds?: string[]; deliveryNoteRef?: string; notes?: string; warehouseId?: string };
  try { body = (await c.req.json()) as typeof body; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const pcoIds = body.purchaseConsignmentOrderIds ?? [];
  if (pcoIds.length === 0) return c.json({ error: 'pco_ids_required' }, 400);
  {
    const whCheck = await assertWarehouseInCompany(sb, body.warehouseId, activeCompanyId(c) ?? null);
    if (!whCheck.ok) return c.json(whCheck.body, whCheck.status);
  }

  const { data: pcos, error: pcoErr } = await scopeToCompany(sb.from('purchase_consignment_orders')
    .select('id, pc_number, supplier_id, status, company_id')
    .in('id', pcoIds), c);
  if (pcoErr) return c.json({ error: 'load_failed', reason: pcoErr.message }, 500);
  const pcoList = (pcos ?? []) as Array<{ id: string; pc_number: string; supplier_id: string; status: string; company_id?: number | null }>;
  if (pcoList.length === 0) return c.json({ error: 'pcos_not_found' }, 404);

  const supplierIds = new Set(pcoList.map((p) => p.supplier_id));
  if (supplierIds.size > 1) {
    return c.json({ error: 'mixed_suppliers', message: 'All selected PC Orders must be from the same supplier' }, 400);
  }
  const supplierId = [...supplierIds][0]!;

  const { data: items, error: itemsErr } = await readAllIn(pcoIds, (batch, from, to) => scopeToCompany(sb.from('purchase_consignment_order_items')
    .select('id, purchase_consignment_order_id, material_kind, item_code, material_name, qty, received_qty, unit_price_sen, ' +
      'item_group, description, description2, uom, variants, gap_inches, divan_height_inches, divan_price_sen, ' +
      'leg_height_inches, leg_price_sen, custom_specials, line_suffix, special_order_price_sen, discount_sen, unit_cost_sen, delivery_date')
    .in('purchase_consignment_order_id', batch), c).order('created_at').order('id').range(from, to));
  if (itemsErr) return c.json({ error: 'load_failed', reason: itemsErr.message }, 500);
  const itemList = ((items ?? []) as unknown as Array<{
    id: string; purchase_consignment_order_id: string; material_kind: string; item_code: string;
    material_name: string; qty: number; received_qty: number; unit_price_sen: number;
    item_group?: string | null; description?: string | null; description2?: string | null;
    uom?: string; variants?: unknown; gap_inches?: number | null;
    divan_height_inches?: number | null; divan_price_sen?: number;
    leg_height_inches?: number | null; leg_price_sen?: number;
    custom_specials?: unknown; line_suffix?: string | null; special_order_price_sen?: number;
    discount_sen?: number; unit_cost_sen?: number; delivery_date?: string | null;
  }>).filter((it) => it.qty - (it.received_qty ?? 0) > 0);

  if (itemList.length === 0) return c.json({ error: 'nothing_outstanding', message: 'No outstanding lines came back for this PC Order. Open it and check its received balance before treating it as received in full.' }, 400);

  const receiveNumber = await nextNumber(sb, 'PCR', 'purchase_consignment_receives', 'receive_number', c);

  const pcoNumbersJoined = pcoList.map((p) => p.pc_number).join(', ');
  const { data: header, error: hErr } = await sb.from('purchase_consignment_receives').insert({
    company_id: activeCompanyId(c),
    receive_number: receiveNumber,
    purchase_consignment_order_id: pcoList[0]!.id,
    pc_order_no: pcoList[0]!.pc_number,
    supplier_id: supplierId,
    received_at: todayMyt(),
    delivery_note_ref: body.deliveryNoteRef ?? null,
    notes: `Batch-converted from ${pcoList.length} PC Orders: ${pcoNumbersJoined}${body.notes ? ` · ${body.notes}` : ''}`,
    warehouse_id: body.warehouseId ?? null,
    status: 'POSTED',
    posted_at: new Date().toISOString(),
    created_by: user.id,
  }).select('id, receive_number').single();
  if (hErr) return c.json({ error: 'insert_failed', reason: hErr.message }, 500);
  const h = header as unknown as { id: string; receive_number: string };

  const rows = itemList.map((it) => {
    const qtyReceived = it.qty - (it.received_qty ?? 0);
    const discountSen = it.discount_sen ?? 0;
    return {
      pc_receive_id: h.id,
      pc_order_item_id: it.id,
      material_kind: it.material_kind,
      item_code: it.item_code,
      material_name: it.material_name,
      qty_received: qtyReceived,
      qty_accepted: qtyReceived,
      qty_rejected: 0,
      unit_price_sen: it.unit_price_sen,
      line_total_sen: (qtyReceived * it.unit_price_sen) - discountSen,
      unit_cost_sen: it.unit_cost_sen ?? 0,
      item_group: it.item_group ?? null,
      description: it.description ?? null,
      description2: it.description2 ?? null,
      uom: it.uom ?? 'UNIT',
      variants: it.variants ?? null,
      gap_inches: it.gap_inches ?? null,
      divan_height_inches: it.divan_height_inches ?? null,
      divan_price_sen: it.divan_price_sen ?? 0,
      leg_height_inches: it.leg_height_inches ?? null,
      leg_price_sen: it.leg_price_sen ?? 0,
      custom_specials: it.custom_specials ?? null,
      line_suffix: it.line_suffix ?? null,
      special_order_price_sen: it.special_order_price_sen ?? 0,
      discount_sen: discountSen,
      delivery_date: it.delivery_date ?? null,
    };
  });
  const { error: iErr } = await sb.from('purchase_consignment_receive_items').insert(stampCompany(rows, c));
  if (iErr) { await sb.from('purchase_consignment_receives').delete().eq('id', h.id); return c.json({ error: 'items_insert_failed', reason: iErr.message }, 500); }

  {
    const over = await verifyPcReceiveOverReceipt(sb, h.id, itemList.map((it) => it.id));
    if (over) {
      await sb.from('purchase_consignment_receive_items').delete().eq('pc_receive_id', h.id);
      await sb.from('purchase_consignment_receives').delete().eq('id', h.id);
      if ('unreadable' in over) return c.json({ error: 'load_failed', reason: over.unreadable }, 500);
      return c.json({ error: 'qty_exceeds_remaining', pcoItemId: over.pcoItemId, requested: over.requested, remaining: over.remaining }, 409);
    }
  }

  const posted = await postPcReceiveAndRollup(sb, h.id);
  await recomputePcReceiveTotals(sb, h.id);

  const postedErrs = posted.ok && posted.movementErrors?.length ? posted.movementErrors : undefined;
  return c.json({ id: h.id, grnNumber: h.receive_number, pcoCount: pcoList.length, lineCount: itemList.length, ...(postedErrs ? { movementErrors: postedErrs } : {}) }, 201);
};
purchaseConsignmentReceives.post('/from-pcos', createPcReceiveFromPcosHandler);

purchaseConsignmentReceives.patch('/:id/post', async (c) => {
  const sb = c.get('supabase'); const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data: cur } = await scopeToCompanyId(sb.from('purchase_consignment_receives').select('id, status, posted_at').eq('id', id), co.companyId).maybeSingle();
  if (!cur) return c.json(NOT_THIS_COMPANY, 404);
  const row = cur as { id: string; status: string; posted_at: string | null };
  if (row.status === 'POSTED') {
    return c.json({ receive: row });
  }
  if (row.status === 'CANCELLED') {
    return c.json({ error: 'receive_cancelled_final', message: 'A cancelled PC Receive cannot be re-posted — its stock was already reversed. Create a new receive.' }, 409);
  }
  const res = await postPcReceiveAndRollup(sb, id);
  if (!res.ok) return c.json({ error: 'post_failed', reason: res.reason }, 500);
  const { data } = await scopeToCompanyId(sb.from('purchase_consignment_receives').select('id, status, posted_at').eq('id', id), co.companyId).maybeSingle();
  return c.json({ receive: data, ...(res.recountError ? { recountError: res.recountError } : {}), ...(res.movementErrors?.length ? { movementErrors: res.movementErrors } : {}) });
});

async function pcReceiveCancelRefusal(
  sb: Parameters<typeof pcReceiveHasDownstream>[0], id: string, receiveNo: string, companyId: number,
): Promise<{ body: { error: string; message: string }; status: 409 | 503 } | null> {
  const childLock = await pcReceiveHasDownstream(sb, id);
  if (childLock) return { body: childLock, status: 409 };
  const billedOrSold = await pcReceiveCancelBlocker(sb, id, companyId);
  if (billedOrSold) return { body: billedOrSold, status: 409 };
  const moved = await reverseWouldGoNegative(sb, { sourceDocTypes: ['PC_RECEIVE', 'STOCK_TRANSFER'], docId: id, docNo: receiveNo, companyId });
  if (moved) return moved;
  return null;
}

export const pcReceiveCancelCheckHandler = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  const id = c.req.param('id') ?? '';
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data: cur, error: readErr } = await scopeToCompanyId(sb.from('purchase_consignment_receives')
    .select('id, status, receive_number').eq('id', id), co.companyId).maybeSingle();
  if (readErr) return c.json({ error: 'load_failed', reason: readErr.message }, 500);
  if (!cur) return c.json(NOT_THIS_COMPANY, 404);
  const head = cur as { status: string; receive_number: string };
  if (head.status === 'CANCELLED') return c.json({ ok: false, error: 'already_cancelled', message: 'This PC Receive is already cancelled.' });
  const blocked = await pcReceiveCancelRefusal(sb, id, head.receive_number, co.companyId);
  if (blocked) return c.json({ ok: false, ...blocked.body });
  return c.json({ ok: true });
};
purchaseConsignmentReceives.get('/:id/cancel-check', pcReceiveCancelCheckHandler);

export const cancelPurchaseConsignmentReceiveHandler = async (c: any) => {
  const id = c.req.param('id');
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { cancel_reason?: unknown; reason?: unknown } | null = null;
  try { body = (await c.req.json()) as typeof body; } catch { body = null; }

  const { data: cur, error: readErr } = await scopeToCompanyId(sb.from('purchase_consignment_receives')
    .select('id, status, receive_number')
    .eq('id', id), co.companyId).maybeSingle();
  if (readErr) return c.json({ error: 'load_failed', reason: readErr.message }, 500);
  if (!cur) return c.json(NOT_THIS_COMPANY, 404);
  const head = cur as { id: string; status: string; receive_number: string };
  if (head.status === 'CANCELLED') {
    const { data } = await scopeToCompanyId(sb.from('purchase_consignment_receives').select(HEADER).eq('id', id), co.companyId).maybeSingle();
    return c.json({ receive: data ?? { id, status: 'CANCELLED' } });
  }
  const reason = pcReceiveCancelReason(body);
  if (!reason) return c.json({ error: 'reason_required', message: 'Specify why this PC Receive is cancelled.' }, 400);

  const blocked = await pcReceiveCancelRefusal(sb, id, head.receive_number, co.companyId);
  if (blocked) return c.json(blocked.body, blocked.status);

  const { data: lines, error: linesErr } = await sb.from('purchase_consignment_receive_items')
    .select('pc_order_item_id')
    .eq('pc_receive_id', id);
  if (linesErr) return c.json({ error: 'load_failed', reason: linesErr.message }, 500);
  const lineList = (lines ?? []) as Array<{ pc_order_item_id: string | null }>;
  const statusBefore = head.status;

  const { data: updRow, error: updErr } = await scopeToCompanyId(sb.from('purchase_consignment_receives')
    .update({ status: 'CANCELLED', updated_at: new Date().toISOString() })
    .eq('id', id), co.companyId).neq('status', 'CANCELLED').select('id').maybeSingle();
  if (updErr) return c.json({ error: 'cancel_failed', reason: updErr.message }, 500);
  if (!updRow) {
    const { data } = await scopeToCompanyId(sb.from('purchase_consignment_receives').select(HEADER).eq('id', id), co.companyId).maybeSingle();
    return c.json({ receive: data ?? { id, status: 'CANCELLED' } });
  }

  const performedBy = c.get('user')?.id ?? null;
  let reversalErrors: string[];
  try { reversalErrors = await resyncReceiveInventory(sb, id, performedBy, null); }
  catch (e) { reversalErrors = [e instanceof Error ? e.message : 'stock reversal threw']; }
  if (reversalErrors.length > 0) {
    await scopeToCompanyId(sb.from('purchase_consignment_receives')
      .update({ status: statusBefore, updated_at: new Date().toISOString() }).eq('id', id), co.companyId);
    let restoreErrors: string[];
    try { restoreErrors = await resyncReceiveInventory(sb, id, performedBy, null); }
    catch (e) { restoreErrors = [e instanceof Error ? e.message : 'stock restore threw']; }
    return c.json({
      error: 'cancel_reversal_failed',
      message: `The stock of this PC Receive could not be reversed, so it was NOT cancelled: ${reversalErrors.join('; ')}`,
      ...(restoreErrors.length ? { restoreErrors } : {}),
    }, 500);
  }

  c.set(CONSIGNMENT_AUDIT_NOTE, `Cancelled: ${reason}`);
  const recount = await recomputePcoReceived(sb, lineList.map((it) => it.pc_order_item_id));

  const { data } = await scopeToCompanyId(sb.from('purchase_consignment_receives').select(HEADER).eq('id', id), co.companyId).maybeSingle();
  return c.json({ receive: data ?? { id, status: 'CANCELLED' }, ...(recount.ok ? {} : { recountError: recount.reason }) });
};
purchaseConsignmentReceives.patch('/:id/cancel', cancelPurchaseConsignmentReceiveHandler);


purchaseConsignmentReceives.patch('/:id', async (c) => {
  const id = c.req.param('id');
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const [from, to] of [
    ['supplierId', 'supplier_id'], ['receivedAt', 'received_at'],
    ['deliveryNoteRef', 'delivery_note_ref'],
    ['notes', 'notes'], ['currency', 'currency'],
  ] as const) {
    if (body[from] !== undefined) updates[to] = body[from];
  }
  coerceEmptyDates(updates);
  const { data: beforeRow, error: bErr } = await scopeToCompanyId(sb.from('purchase_consignment_receives')
    .select('supplier_id, currency, status, warehouse_id, receive_number').eq('id', id), co.companyId).maybeSingle();
  if (bErr) return c.json({ error: 'update_failed', reason: bErr.message }, 500);
  if (!beforeRow) return c.json(NOT_THIS_COMPANY, 404);
  const before = beforeRow as { supplier_id: string | null; currency: string | null; status: string | null; warehouse_id: string | null; receive_number: string | null };
  /* Header inherited-field lock (owner 2026-08-20, §8 GAP-1): supplier + currency
     freeze once a live PC Return exists; received date / delivery-note ref / notes
     stay editable. This header previously had no downstream guard at all. */
  {
    const locked = changedLockedCols(PCR_IDENTITY_LOCK_COLS, updates, before as Record<string, unknown>);
    if (locked.length > 0 && (await pcReceiveHasDownstream(sb, id))) {
      return c.json(identityLockedRefusal({
        error: 'pc_receive_identity_locked', fields: locked, labels: PCR_IDENTITY_LABELS,
        what: 'PC Receive', child: 'PC Return', ownFields: 'received date, delivery-note ref and notes',
      }), 409);
    }
  }

  const performedBy = c.get('user')?.id ?? null;
  const receiveNo = before.receive_number ?? id;
  const oldWh = before.warehouse_id ?? null;
  const newWh = requestedWarehouseId(body.warehouseId);
  let relocation: PcReceiveRelocationRow[] = [];
  if (newWh !== undefined && newWh !== oldWh) {
    const status = (before.status ?? '').toUpperCase();
    if (status !== 'POSTED') {
      return c.json({ error: 'pc_receive_locked', message: `This receive is ${status || 'not posted'}, so Receive Into can no longer be changed.` }, 409);
    }
    if (!newWh) return c.json({ error: 'warehouse_required', message: 'Pick the warehouse this receive goes into.' }, 400);
    const { data: wh, error: whErr } = await scopeToCompanyId(sb.from('warehouses').select('id').eq('id', newWh), co.companyId).maybeSingle();
    if (whErr) return c.json({ error: 'lookup_failed', reason: whErr.message }, 500);
    if (!wh) return c.json({ error: 'warehouse_not_found', message: 'That warehouse does not belong to this company.' }, 404);
    const left = await reverseWouldGoNegative(sb, { sourceDocTypes: ['PC_RECEIVE', 'STOCK_TRANSFER'], docId: id, docNo: receiveNo, companyId: co.companyId });
    if (left) return c.json(left.status === 409 ? { error: 'goods_already_moved', message: PC_RECEIVE_GOODS_LEFT_MESSAGE } : left.body, left.status);
    const { data: moves, error: movesErr } = await scopeToCompanyId(sb.from('inventory_movements')
      .select('id, movement_type, warehouse_id, item_code, variant_key, batch_no, qty, created_at, reverses_movement_id, unit_cost_sen, product_name')
      .eq('source_doc_id', id).in('source_doc_type', ['PC_RECEIVE', 'STOCK_TRANSFER']), co.companyId);
    if (movesErr) return c.json({ error: 'lookup_failed', reason: movesErr.message }, 500);
    relocation = planPcReceiveRelocation((moves ?? []) as PcReceiveStockMove[], { receiveId: id, receiveNo, newWarehouseId: newWh, performedBy });
    updates.warehouse_id = newWh;
  }

  const { data, error } = await scopeToCompanyId(sb.from('purchase_consignment_receives').update(updates).eq('id', id), co.companyId).select(HEADER).maybeSingle();
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  if (!data) return c.json(NOT_THIS_COMPANY, 404);

  if (relocation.length > 0) {
    const wrote = await writeMovements(sb, relocation, co.companyId);
    if (!wrote.ok) {
      const { error: backErr } = await scopeToCompanyId(sb.from('purchase_consignment_receives')
        .update({ warehouse_id: oldWh, updated_at: new Date().toISOString() }).eq('id', id), co.companyId);
      if (backErr) {
        return c.json({ error: 'relocate_stranded', reason: wrote.reason ?? 'unknown', undoReason: backErr.message,
          message: 'The stock could not be moved AND Receive Into could not be put back: this receive names the new warehouse while its stock is still in the old one. Change Receive Into back.' }, 500);
      }
      return c.json({ error: 'relocate_failed', reason: wrote.reason ?? 'unknown',
        message: 'The stock could not be moved to the new warehouse, so Receive Into was NOT changed. Please try again.' }, 500);
    }
    await reconcileUncostedAfterIn(sb, relocation, performedBy);
    try {
      const { recomputeAllocationAfterSave } = await import('../lib/stock-allocation-job');
      await recomputeAllocationAfterSave(sb, 'pc-receive-relocate');
    } catch { }
  }
  return c.json({ receive: data });
});

purchaseConsignmentReceives.post('/:id/items', async (c) => {
  const receiveId = c.req.param('id');
  let it: Record<string, unknown>;
  try { it = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (!it.itemCode) return c.json({ error: 'item_code_required' }, 400);
  if (!it.materialName) return c.json({ error: 'material_name_required' }, 400);

  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data: parent } = await scopeToCompanyId(sb.from('purchase_consignment_receives').select('id').eq('id', receiveId), co.companyId).maybeSingle();
  if (!parent) return c.json(NOT_THIS_COMPANY, 404);
  const childLock = await pcReceiveHasDownstream(sb, receiveId);
  if (childLock) return c.json(childLock, 409);

  const qtyReceived = Number(it.qty ?? 1);
  const unitPriceSen = Number(it.unitPriceSen ?? 0);
  const discountSen = Number(it.discountSen ?? 0);
  const lineTotal = (qtyReceived * unitPriceSen) - discountSen;

  const addLinePcoItemId = (it.pcOrderItemId as string) ?? null;
  if (addLinePcoItemId) {
    const xl = await assertSourceLinesInCompany(sb, c, 'purchase_consignment_order_items', [addLinePcoItemId]);
    if (!xl.ok) return c.json(xl.body, xl.status);
    const capLock = await qtyCapRefusal(sb, {
      table: 'purchase_consignment_order_items', id: addLinePcoItemId,
      capColumn: 'qty', drawnColumns: ['received_qty'],
      requested: qtyReceived, what: 'PC Order line',
    });
    if (capLock) return c.json({ ...capLock, pcoItemId: addLinePcoItemId }, 409);
  }

  const row: Record<string, unknown> = {
    pc_receive_id: receiveId,
    pc_order_item_id: (it.pcOrderItemId as string) ?? null,
    material_kind: (it.materialKind as string) ?? 'mfg_product',
    item_code: it.itemCode,
    material_name: it.materialName,
    supplier_sku: (it.supplierSku as string) ?? null,
    qty_received: qtyReceived,
    qty_accepted: qtyReceived,
    qty_rejected: 0,
    unit_price_sen: unitPriceSen,
    discount_sen: discountSen,
    line_total_sen: lineTotal,
    unit_cost_sen: Number(it.unitCostSen ?? 0),
    notes: (it.notes as string) ?? null,
    gap_inches: (it.gapInches as number) ?? null,
    divan_height_inches: (it.divanHeightInches as number) ?? null,
    divan_price_sen: Number(it.divanPriceSen ?? 0),
    leg_height_inches: (it.legHeightInches as number) ?? null,
    leg_price_sen: Number(it.legPriceSen ?? 0),
    custom_specials: (it.customSpecials as unknown) ?? null,
    line_suffix: (it.lineSuffix as string) ?? null,
    special_order_price_sen: Number(it.specialOrderPriceSen ?? 0),
    variants: (it.variants as unknown) ?? null,
    item_group: (it.itemGroup as string) ?? null,
    description: (it.description as string) ?? null,
    description2: buildVariantSummary(String(it.itemGroup ?? ''), (it.variants as Record<string, unknown> | null) ?? null) || null,
    uom: (it.uom as string) ?? 'UNIT',
    delivery_date: dateOrNull(it.deliveryDate),
  };
  const { data, error } = await sb.from('purchase_consignment_receive_items').insert({ company_id: activeCompanyId(c), ...row }).select(ITEM).single();
  if (error) return c.json({ error: 'insert_failed', reason: error.message }, 500);

  if (addLinePcoItemId) {
    const inserted = data as unknown as { id: string } | null;
    const { data: pcoItem } = await sb.from('purchase_consignment_order_items')
      .select('qty').eq('id', addLinePcoItemId).maybeSingle();
    if (pcoItem) {
      const cap = (pcoItem as { qty: number }).qty ?? 0;
      const { data: sib } = await sb.from('purchase_consignment_receive_items')
        .select('qty_accepted, pc_receive_id').eq('pc_order_item_id', addLinePcoItemId);
      const sibRows = (sib ?? []) as Array<{ qty_accepted: number; pc_receive_id: string }>;
      const receiveIds = [...new Set(sibRows.map((r) => r.pc_receive_id))];
      const cancelled = new Set<string>();
      if (receiveIds.length > 0) {
        const { data: gs } = await sb.from('purchase_consignment_receives').select('id, status').in('id', receiveIds);
        for (const g of (gs ?? []) as Array<{ id: string; status: string }>) {
          if (g.status === 'CANCELLED') cancelled.add(g.id);
        }
      }
      const liveAccepted = sibRows
        .filter((r) => !cancelled.has(r.pc_receive_id))
        .reduce((s, r) => s + Number(r.qty_accepted ?? 0), 0);
      if (liveAccepted > cap && inserted?.id) {
        await sb.from('purchase_consignment_receive_items').delete().eq('id', inserted.id);
        return c.json({ error: 'qty_exceeds_remaining', pcoItemId: addLinePcoItemId, requested: qtyReceived, remaining: cap - (liveAccepted - qtyReceived) }, 409);
      }
    }
  }

  await recomputePcReceiveTotals(sb, receiveId);
  try { await recomputePcoReceived(sb, [addLinePcoItemId]); } catch { }
  let movementErrors: string[] = [];
  try { movementErrors = await resyncReceiveInventory(sb, receiveId, c.get('user')?.id ?? null, null); }
  catch (e) { movementErrors = [`resync failed: ${e instanceof Error ? e.message : 'unknown'}`]; }
  return c.json({ item: data, ...(movementErrors.length ? { movementErrors } : {}) }, 201);
});

export type PcoAppendLine = { pcOrderItemId: string; qty: number };

/** Parse the body of `POST /:id/items/from-pco`: the client names PC Order lines and a qty, nothing else. */
export function parsePcoAppendLines(body: unknown):
  | { ok: true; lines: PcoAppendLine[] }
  | { ok: false; error: string; message: string } {
  const raw = (body as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: 'lines_required', message: 'Tick at least one PC Order line to add.' };
  }
  if (raw.length > 200) {
    return { ok: false, error: 'too_many_lines', message: 'Add at most 200 lines at a time.' };
  }
  const seen = new Set<string>();
  const lines: PcoAppendLine[] = [];
  for (const r of raw as Array<Record<string, unknown> | null>) {
    const id = typeof r?.pcOrderItemId === 'string' ? r.pcOrderItemId.trim() : '';
    const qty = Number(r?.qty);
    if (!id) return { ok: false, error: 'pc_order_item_required', message: 'Every line must name its PC Order line.' };
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, error: 'invalid_qty', message: 'Every line needs a quantity above 0.' };
    }
    if (seen.has(id)) return { ok: false, error: 'duplicate_line', message: 'The same PC Order line was sent twice.' };
    seen.add(id);
    lines.push({ pcOrderItemId: id, qty });
  }
  return { ok: true, lines };
}

async function livePcoNetReceived(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- receives either the service client or the runScmPgCommand PostgREST-shaped shim; same reason as grns.ts's pg command handlers
  sb: any,
  pcoItemIds: string[],
): Promise<{ ok: true; byId: Map<string, number> } | { ok: false; reason: string }> {
  const { data: rlines, error } = await readAllIn(pcoItemIds, (batch, from, to) => sb.from('purchase_consignment_receive_items')
    .select('pc_order_item_id, qty_accepted, returned_qty, returned_closed_qty, pc_receive_id')
    .in('pc_order_item_id', batch).order('created_at').order('id').range(from, to));
  if (error) return { ok: false, reason: error.message };
  const rows = (rlines ?? []) as Array<{ pc_order_item_id: string; qty_accepted: number | null; returned_qty: number | null; returned_closed_qty: number | null; pc_receive_id: string }>;
  const receiveIds = [...new Set(rows.map((r) => r.pc_receive_id).filter(Boolean))];
  const cancelled = new Set<string>();
  if (receiveIds.length > 0) {
    const { data: heads, error: hErr } = await sb.from('purchase_consignment_receives').select('id, status').in('id', receiveIds);
    if (hErr) return { ok: false, reason: hErr.message };
    for (const h of (heads ?? []) as Array<{ id: string; status: string | null }>) {
      if ((h.status ?? '').toUpperCase() === 'CANCELLED') cancelled.add(h.id);
    }
  }
  const byId = new Map<string, number>(pcoItemIds.map((id) => [id, 0]));
  for (const r of rows) {
    if (cancelled.has(r.pc_receive_id)) continue;
    byId.set(r.pc_order_item_id, (byId.get(r.pc_order_item_id) ?? 0) + grnLineNetReceived(r));
  }
  return { ok: true, byId };
}

type PcoAppendSource = {
  id: string; purchase_consignment_order_id: string; material_kind: string | null; item_code: string;
  material_name: string | null; supplier_sku: string | null; item_group: string | null; description: string | null;
  uom: string | null; qty: number | null; received_qty: number | null; unit_price_sen: number | null; variants: unknown;
};

/**
 * Append PC Order lines to a posted PC Receive (the GRN "From Purchase Order" twin).
 * One transaction: lines, PC Order received qty and the stock IN commit together or not at all.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the pg command client is a PostgREST-shaped shim, not a SupabaseClient; same reason as grns.ts's pg command handlers
export async function appendPcoLinesCommand(c: Context<{ Bindings: Env; Variables: Variables }>, sb: any): Promise<Response> {
  const receiveId = c.req.param('id') ?? '';
  let body: unknown;
  try { body = await c.req.json(); } catch { return refuseWithoutWriting(c, { error: 'invalid_json' }, 400); }
  const parsed = parsePcoAppendLines(body);
  if (!parsed.ok) return refuseWithoutWriting(c, { error: parsed.error, message: parsed.message }, 400);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return refuseWithoutWriting(c, co.refusal, 409);

  const { data: head, error: headErr } = await scopeToCompanyId(sb.from('purchase_consignment_receives')
    .select('id, status, supplier_id, received_at').eq('id', receiveId), co.companyId).maybeSingle();
  if (headErr) return refuseWithoutWriting(c, { error: 'lookup_failed', reason: headErr.message }, 500);
  if (!head) return refuseWithoutWriting(c, NOT_THIS_COMPANY, 404);
  const receive = head as { id: string; status: string | null; supplier_id: string | null; received_at: string | null };
  const status = (receive.status ?? '').toUpperCase();
  if (status !== 'POSTED') {
    return refuseWithoutWriting(c, { error: 'pc_receive_locked', message: `This receive is ${status || 'not posted'}, so lines can no longer be added.` }, 409);
  }
  const childLock = await pcReceiveHasDownstream(sb, receiveId);
  if (childLock) return refuseWithoutWriting(c, childLock, 409);

  const ids = parsed.lines.map((l) => l.pcOrderItemId);
  const xl = await assertSourceLinesInCompany(sb, c, 'purchase_consignment_order_items', ids);
  if (!xl.ok) return refuseWithoutWriting(c, xl.body, xl.status);

  const { data: srcRows, error: srcErr } = await scopeToCompanyId(sb.from('purchase_consignment_order_items')
    .select('id, purchase_consignment_order_id, material_kind, item_code, material_name, supplier_sku, item_group, description, uom, qty, received_qty, unit_price_sen, variants')
    .in('id', ids), co.companyId);
  if (srcErr) return refuseWithoutWriting(c, { error: 'lookup_failed', reason: srcErr.message }, 500);
  const srcById = new Map(((srcRows ?? []) as PcoAppendSource[]).map((r) => [r.id, r]));
  const missing = ids.find((id) => !srcById.has(id));
  if (missing) {
    return refuseWithoutWriting(c, { error: 'pc_order_line_not_found', pcoItemId: missing, message: 'A picked PC Order line no longer exists in this company. Refresh the list and pick again.' }, 404);
  }

  const pcoIds = [...new Set([...srcById.values()].map((r) => r.purchase_consignment_order_id))];
  const { data: pcoRows, error: pcoErr } = await scopeToCompanyId(sb.from('purchase_consignment_orders')
    .select('id, pc_number, supplier_id, status').in('id', pcoIds), co.companyId);
  if (pcoErr) return refuseWithoutWriting(c, { error: 'lookup_failed', reason: pcoErr.message }, 500);
  const pcoById = new Map(((pcoRows ?? []) as Array<{ id: string; pc_number: string | null; supplier_id: string | null; status: string | null }>).map((p) => [p.id, p]));
  for (const id of ids) {
    const pco = pcoById.get(srcById.get(id)!.purchase_consignment_order_id);
    if (!pco) {
      return refuseWithoutWriting(c, { error: 'pc_order_line_not_found', pcoItemId: id, message: 'The PC Order of a picked line could not be read in this company.' }, 404);
    }
    if ((pco.status ?? '').toUpperCase() === 'CANCELLED') {
      return refuseWithoutWriting(c, { error: 'pc_order_cancelled', pcoItemId: id, pcNumber: pco.pc_number, message: `PC Order ${pco.pc_number ?? ''} is cancelled, so its lines cannot be received.` }, 409);
    }
    if (!receive.supplier_id || String(pco.supplier_id ?? '') !== String(receive.supplier_id)) {
      return refuseWithoutWriting(c, {
        error: 'pco_supplier_mismatch', pcoItemId: id, pcNumber: pco.pc_number,
        message: `PC Order ${pco.pc_number ?? ''} is from a different supplier. One receive takes goods from one supplier.`,
      }, 409);
    }
  }

  for (const src of srcById.values()) {
    const { error: lockErr } = await scopeToCompanyId(sb.from('purchase_consignment_order_items')
      .update({ received_qty: Number(src.received_qty ?? 0) }).eq('id', src.id), co.companyId);
    if (lockErr) return refuseWithoutWriting(c, { error: 'lookup_failed', reason: lockErr.message }, 500);
  }
  const live = await livePcoNetReceived(sb, ids);
  if (!live.ok) return refuseWithoutWriting(c, { error: 'lookup_failed', reason: live.reason }, 500);
  for (const l of parsed.lines) {
    const src = srcById.get(l.pcOrderItemId)!;
    const remaining = Number(src.qty ?? 0) - (live.byId.get(l.pcOrderItemId) ?? 0);
    if (l.qty > remaining) {
      return refuseWithoutWriting(c, {
        error: 'qty_exceeds_remaining', pcoItemId: l.pcOrderItemId, itemCode: src.item_code,
        pcNumber: pcoById.get(src.purchase_consignment_order_id)?.pc_number ?? null,
        requested: l.qty, remaining: Math.max(0, remaining),
        message: `${src.item_code}: only ${Math.max(0, remaining)} left to receive on this PC Order line, ${l.qty} asked.`,
      }, 409);
    }
  }

  const inserted: unknown[] = [];
  for (const l of parsed.lines) {
    const src = srcById.get(l.pcOrderItemId)!;
    const unitPriceSen = Number(src.unit_price_sen ?? 0);
    const row = {
      company_id: co.companyId,
      pc_receive_id: receiveId,
      pc_order_item_id: src.id,
      material_kind: src.material_kind ?? 'mfg_product',
      item_code: src.item_code,
      material_name: src.material_name || src.item_code,
      supplier_sku: src.supplier_sku ?? null,
      qty_received: l.qty,
      qty_accepted: l.qty,
      qty_rejected: 0,
      unit_price_sen: unitPriceSen,
      discount_sen: 0,
      line_total_sen: l.qty * unitPriceSen,
      unit_cost_sen: 0,
      item_group: src.item_group ?? null,
      description: src.description ?? null,
      description2: buildVariantSummary(String(src.item_group ?? ''), (src.variants as Record<string, unknown> | null) ?? null) || null,
      uom: src.uom ?? 'UNIT',
      variants: src.variants ?? null,
      delivery_date: dateOrNull(receive.received_at),
    };
    const { data, error } = await sb.from('purchase_consignment_receive_items').insert(row).select(ITEM).single();
    if (error) return c.json({ error: 'insert_failed', reason: error.message }, 500);
    inserted.push(data);
  }

  const after = await livePcoNetReceived(sb, ids);
  if (!after.ok) return c.json({ error: 'lookup_failed', reason: after.reason }, 500);
  for (const id of ids) {
    const cap = Number(srcById.get(id)!.qty ?? 0);
    if ((after.byId.get(id) ?? 0) > cap) {
      return c.json({ error: 'qty_exceeds_remaining', pcoItemId: id, message: 'Another receive took this PC Order line at the same time. Nothing was added; refresh and pick again.' }, 409);
    }
  }

  await recomputePcReceiveTotals(sb, receiveId);
  const recount = await recomputePcoReceived(sb, ids);
  if (!recount.ok) {
    return c.json({ error: 'pco_recount_failed', reason: recount.reason, message: 'The PC Order received quantity could not be recounted, so nothing was added. Please try again.' }, 500);
  }
  const movementErrors = await resyncReceiveInventory(sb, receiveId, c.get('user').id, c);
  if (movementErrors.length > 0) {
    return c.json({ error: 'stock_in_failed', movementErrors, message: 'The stock could not be booked in, so nothing was added. Please try again.' }, 500);
  }
  return c.json({ added: inserted.length, items: inserted }, 201);
}

purchaseConsignmentReceives.post('/:id/items/from-pco', async (c) => runScmPgCommand(c, async (sb) => appendPcoLinesCommand(c, sb)));

purchaseConsignmentReceives.patch('/:id/items/:itemId', async (c) => {
  const receiveId = c.req.param('id'); const itemId = c.req.param('itemId');
  let it: Record<string, unknown>;
  try { it = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const childLock = await pcReceiveHasDownstream(sb, receiveId);
  if (childLock) return c.json(childLock, 409);

  const { data: prev } = await scopeToCompanyId(sb.from('purchase_consignment_receive_items')
    .select('qty_received, qty_accepted, unit_price_sen, discount_sen, item_group, variants, pc_order_item_id, item_code, material_name')
    .eq('id', itemId).eq('pc_receive_id', receiveId), co.companyId).maybeSingle();
  if (!prev) return c.json(NOT_THIS_COMPANY, 404);

  const qtyReceived = it.qty !== undefined ? Number(it.qty) : (prev as { qty_received: number }).qty_received;

  {
    const pcoItemId = (prev as { pc_order_item_id: string | null }).pc_order_item_id;
    const prevQty = (prev as { qty_received: number }).qty_received ?? 0;
    if (pcoItemId && qtyReceived > prevQty) {
      const capLock = await qtyCapRefusal(sb, {
        table: 'purchase_consignment_order_items', id: pcoItemId,
        capColumn: 'qty', drawnColumns: ['received_qty'],
        requested: qtyReceived, ownPriorDraw: prevQty, what: 'PC Order line',
      });
      if (capLock) return c.json({ ...capLock, pcoItemId }, 409);
    }
  }

  const unit = it.unitPriceSen !== undefined ? Number(it.unitPriceSen) : (prev as { unit_price_sen: number }).unit_price_sen;
  const discount = it.discountSen !== undefined ? Number(it.discountSen) : ((prev as { discount_sen: number }).discount_sen ?? 0);
  const lineTotal = (qtyReceived * unit) - discount;

  const updates: Record<string, unknown> = {
    qty_received: qtyReceived,
    qty_accepted: qtyReceived,
    unit_price_sen: unit,
    discount_sen: discount,
    line_total_sen: lineTotal,
  };
  for (const [from, to] of [
    ['itemCode', 'item_code'], ['materialName', 'material_name'],
    ['supplierSku', 'supplier_sku'], ['itemGroup', 'item_group'],
    ['description', 'description'], ['uom', 'uom'],
    ['unitCostSen', 'unit_cost_sen'], ['notes', 'notes'],
    ['gapInches', 'gap_inches'], ['divanHeightInches', 'divan_height_inches'],
    ['divanPriceSen', 'divan_price_sen'], ['legHeightInches', 'leg_height_inches'],
    ['legPriceSen', 'leg_price_sen'], ['customSpecials', 'custom_specials'],
    ['lineSuffix', 'line_suffix'], ['specialOrderPriceSen', 'special_order_price_sen'],
    ['variants', 'variants'], ['deliveryDate', 'delivery_date'],
  ] as const) {
    if (it[from] !== undefined) updates[to] = it[from];
  }
  coerceEmptyDates(updates);
  {
    const effGroup = (it.itemGroup ?? (prev as { item_group?: string }).item_group) as string | null | undefined;
    const effVariants = (it.variants ?? (prev as { variants?: unknown }).variants) as Record<string, unknown> | null | undefined;
    updates['description2'] = buildVariantSummary(String(effGroup ?? ''), effVariants ?? null) || null;
  }

  const { error } = await scopeToCompanyId(sb.from('purchase_consignment_receive_items').update(updates).eq('id', itemId).eq('pc_receive_id', receiveId), co.companyId);
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);

  await recomputePcReceiveTotals(sb, receiveId);
  try { await recomputePcoReceived(sb, [(prev as { pc_order_item_id: string | null }).pc_order_item_id]); } catch { }
  let movementErrors: string[] = [];
  try { movementErrors = await resyncReceiveInventory(sb, receiveId, c.get('user')?.id ?? null, null); }
  catch (e) { movementErrors = [`resync failed: ${e instanceof Error ? e.message : 'unknown'}`]; }
  return c.json({ ok: true, ...(movementErrors.length ? { movementErrors } : {}) });
});

purchaseConsignmentReceives.delete('/:id/items/:itemId', async (c) => {
  const receiveId = c.req.param('id'); const itemId = c.req.param('itemId');
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const childLock = await pcReceiveHasDownstream(sb, receiveId);
  if (childLock) return c.json(childLock, 409);

  const { data: del, error } = await scopeToCompanyId(sb.from('purchase_consignment_receive_items').delete().eq('id', itemId).eq('pc_receive_id', receiveId), co.companyId).select('pc_order_item_id').maybeSingle();
  if (error) return c.json({ error: 'delete_failed', reason: error.message }, 500);
  if (!del) return c.json(NOT_THIS_COMPANY, 404);

  const l = del as { pc_order_item_id: string | null };
  try { await recomputePcoReceived(sb, [l.pc_order_item_id]); } catch { }

  await recomputePcReceiveTotals(sb, receiveId);
  try { await resyncReceiveInventory(sb, receiveId, c.get('user')?.id ?? null, null); } catch { }
  return c.body(null, 204);
});
