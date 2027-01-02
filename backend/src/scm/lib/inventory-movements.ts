
import { readAll, readAllIn } from './paginate-all';
import { pgrestIn } from './pgrest-in-list';
import { pairReversalRows, type DocMove } from './reversal-pairing';

type MovementInput = {
  movement_type: 'IN' | 'OUT' | 'ADJUSTMENT';
  warehouse_id: string;
  item_code: string;
  variant_key?: string;
  product_name?: string | null;
  qty: number;
  unit_cost_sen?: number;
  reverses_movement_id?: string | null;
  source_doc_type:
    | 'GRN' | 'DO' | 'DR' | 'CONSIGNMENT_NOTE' | 'PURCHASE_CONSIGNMENT_NOTE'
    | 'PURCHASE_RETURN' | 'STOCK_TRANSFER' | 'STOCK_TAKE' | 'ADJUSTMENT'
    | 'CS_DO' | 'CS_DR'
    | 'PC_RECEIVE' | 'PC_RETURN';
  source_doc_id?: string;
  source_doc_no?: string;
  movement_date?: string;
  company_id?: number | null;
  batch_no?: string | null;
  correction_seq?: number | null;
  performed_by?: string | null;
  notes?: string | null;
};

/**
 * Is this FIFO lot / movement CONSIGNMENT-sourced? — the ONE place that answers
 * it, so every stock surface agrees.
 *
 * Consignment is identified by the lot's SOURCE (it was fed by a Purchase
 * Consignment Receive), NOT by the warehouse's `is_consignment` flag: a PCR can
 * be mis-posted into a normal warehouse, so the warehouse flag is unreliable and
 * leaks consignment stock into owned VALUE (BUG-HISTORY 2026-07-25, HIGH).
 *
 * Two source signals, both carried directly on the lot (v_inventory_lots_open):
 *   1. `source_doc_type` — the FIRST receive into a bucket stamps `PC_RECEIVE`
 *      (give-backs `PC_RETURN`; the sales-side note is `PURCHASE_CONSIGNMENT_NOTE`).
 *   2. `source_doc_no` — a PC Receive's later delta top-ups are written as
 *      `STOCK_TRANSFER` movements but KEEP the receive number as source_doc_no
 *      (purchase-consignment-receives.ts resyncReceiveInventory). Receive numbers
 *      are `<CODE>-PCR-YYMM-NNN` or bare `PCR-YYMM-NNN`, so the `PCR-` doc-type
 *      token — matched with a boundary so it can't hit `PCO-`/`PCT-` or a
 *      substring — catches those top-up lots the type check alone would miss.
 *
 * A genuine inter-warehouse `STOCK_TRANSFER` mints its own non-PCR number, so it
 * is NOT matched on its doc number. It IS matched on the third signal:
 *   3. `batchNo` — a PC Receive stamps its PC Order number (else its own number)
 *      as the batch, and a stock transfer or a delivery return carries the batch
 *      onto the lot it opens, so consignment goods moved to a showroom (or
 *      returned by a customer) stay consignment. Lot readers pass it; a reader
 *      without the column omits it and keeps the two-signal answer.
 * Pure classification — no costing/AP/FIFO path is touched.
 */
export function isConsignmentLotSource(
  sourceDocType: string | null | undefined,
  sourceDocNo: string | null | undefined,
  batchNo?: string | null,
): boolean {
  const t = (sourceDocType ?? '').toUpperCase();
  if (t === 'PC_RECEIVE' || t === 'PC_RETURN' || t === 'PURCHASE_CONSIGNMENT_NOTE') return true;
  if (/(?:^|-)PCR-/i.test(sourceDocNo ?? '')) return true;
  return isConsignmentBatch(batchNo);
}

/** A batch minted by consignment purchasing: a PC Order number or a PC Receive number. */
export function isConsignmentBatch(batchNo: string | null | undefined): boolean {
  return /(?:^|-)PC[OR]-\d{4}-\d+$/i.test((batchNo ?? '').trim());
}

/**
 * Owner 2026-07-25 (dead-stock view) — is this SKU category MAKE-TO-ORDER?
 *
 * The owner's business is largely make-to-order: SOFA and BEDFRAME are built
 * against a customer Sales Order, so on-hand stock that NO SO claims (FREE) is an
 * ABNORMAL, strong dead-stock signal. MATTRESS is make-to-STOCK (kept on the
 * shelf to sell), so free stock there is NORMAL — a softer signal. Everything
 * else (ACCESSORY / SERVICE / unknown) is treated as make-to-stock (soft).
 *
 * ONE classifier so the drawer, the list badge and mobile agree. Case-insensitive
 * and null-safe; matches on a substring so `2990 SOFA`, `BEDFRAME-KING`, etc. all
 * resolve (same tolerance as mrp.ts catFromGroup).
 */
export function isMakeToOrderCategory(category: string | null | undefined): boolean {
  const c = (category ?? '').toUpperCase();
  return c.includes('SOFA') || c.includes('BEDFRAME');
}

/**
 * Owner 2026-07-25 (dead-stock view) — spread a bucket's MRP-ASSIGNED on-hand
 * quantity across its OPEN LOTS in FIFO order (oldest first, the order the next
 * DO consumes them), and attach WHICH SO(s) each lot's assigned units belong to.
 *
 * MRP allocates stock at the (warehouse, item_code, variant_key) BUCKET level,
 * not per lot; lots inside a bucket are FIFO. So the oldest lots are "assigned"
 * until the bucket's assigned quantity is exhausted, and the remainder is FREE
 * (a dead-stock candidate). This mirrors real consumption and lets each lot row
 * show its own assigned/free split + the claiming SO(s).
 *
 * PURE + null-safe: `lotQtys` is the per-lot remaining quantity in FIFO order;
 * `assigned` is the bucket total from mrpStockAssignment; `claims` is that
 * bucket's per-SO assigned quantities (earliest-delivery first). Returns one
 * entry per input lot. `assigned`/claims over the lot sum are capped, never
 * negative (a genuinely-unallocated bucket → every lot fully free).
 */
export type LotAssignmentSplit = {
  assignedQty: number;
  freeQty: number;
  assignedTo: Array<{ soDocNo: string; deliveryDate: string | null; qty: number }>;
};
export function distributeAssignedToLots(
  lotQtys: Array<number | null | undefined>,
  assigned: number,
  claims: Array<{ soDocNo: string; deliveryDate: string | null; qty: number }> | null | undefined,
): LotAssignmentSplit[] {
  let remainingAssigned = Math.max(0, Math.round(assigned || 0));
  const queue = (claims ?? [])
    .map((cl) => ({ soDocNo: cl.soDocNo, deliveryDate: cl.deliveryDate ?? null, qty: Math.max(0, Math.round(cl.qty || 0)) }))
    .filter((cl) => cl.qty > 0);
  let qi = 0;
  return (lotQtys ?? []).map((raw) => {
    const cap = Math.max(0, Math.round(Number(raw ?? 0)));
    const assignedQty = Math.min(remainingAssigned, cap);
    remainingAssigned -= assignedQty;
    const assignedTo: LotAssignmentSplit['assignedTo'] = [];
    let toFill = assignedQty;
    while (toFill > 0 && qi < queue.length) {
      const cl = queue[qi]!;
      const take = Math.min(cl.qty, toFill);
      if (take > 0) {
        const prev = assignedTo.find((a) => a.soDocNo === cl.soDocNo);
        if (prev) prev.qty += take;
        else assignedTo.push({ soDocNo: cl.soDocNo, deliveryDate: cl.deliveryDate, qty: take });
      }
      cl.qty -= take;
      toFill -= take;
      if (cl.qty <= 0) qi += 1;
    }
    return { assignedQty, freeQty: Math.max(0, cap - assignedQty), assignedTo };
  });
}

/**
 * Insert N movement rows in one go. Used after a document is posted to
 * record the stock impact. Never throws — returns true/false so callers
 * can log without rolling back the post.
 *
 * `sb` is the Supabase client from the Hono context; we accept it as `any`
 * because the route-side handlers use the loosely-typed client (no DB
 * generics) and the helper is a thin pass-through.
 */
export async function writeMovements(
  sb: any,
  rows: MovementInput[],
  companyId: number | null | undefined,
): Promise<{ ok: boolean; reason?: string }> {
  if (rows.length === 0) return { ok: true };
  if (companyId != null) {
    rows = rows.map((r) => (r.company_id != null ? r : { ...r, company_id: companyId }));
  }
  const todayMyt = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  rows = rows.map((r) => (r.movement_date ? r : { ...r, movement_date: todayMyt }));
  try {
    const { error } = await sb.from('inventory_movements').insert(rows);
    if (error) {
      const msg = error.message ?? '';
      const batchMissing = msg.includes('batch_no');
      if (batchMissing && rows.some((r) => 'batch_no' in r)) {
        const stripped = rows.map(({ batch_no: _b, ...rest }) => rest);
        const retry = await sb.from('inventory_movements').insert(stripped);
        if (!retry.error) return { ok: true };
        // eslint-disable-next-line no-console
        console.error('[inventory] movement insert failed (post batch_no strip):', retry.error.message);
        return { ok: false, reason: retry.error.message };
      }
      const seqMissing = msg.includes('correction_seq');
      if (seqMissing && rows.some((r) => 'correction_seq' in r)) {
        const stripped = rows.map(({ correction_seq: _s, ...rest }) => rest);
        const retry = await sb.from('inventory_movements').insert(stripped);
        if (!retry.error) return { ok: true };
        // eslint-disable-next-line no-console
        console.error('[inventory] movement insert failed (post correction_seq strip):', retry.error.message);
        return { ok: false, reason: retry.error.message };
      }
      const dateMissing = msg.includes('movement_date');
      if (dateMissing && rows.some((r) => 'movement_date' in r)) {
        const stripped = rows.map(({ movement_date: _d, ...rest }) => rest);
        const retry = await sb.from('inventory_movements').insert(stripped);
        if (!retry.error) return { ok: true };
        // eslint-disable-next-line no-console
        console.error('[inventory] movement insert failed (post movement_date strip):', retry.error.message);
        return { ok: false, reason: retry.error.message };
      }
      // eslint-disable-next-line no-console
      console.error('[inventory] movement insert failed:', error.message);
      return { ok: false, reason: error.message };
    }
    return { ok: true };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[inventory] movement insert exception:', e);
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Resolve a company's default warehouse id (the one flagged is_default = true).
 * Used as a fallback when a document doesn't carry its own warehouse_id
 * — e.g. legacy GRN rows back-filled to KL.
 *
 * `companyId` IS REQUIRED, and that is the whole point of this signature.
 *
 * Until 2026-08-03 this was `.eq('is_default', true).order('code').limit(1)`
 * with no company filter at all — a company-blind draw across every company's
 * warehouses, decided silently by alphabetical order of `code`. The hazard was
 * written down in routes/warehouse-mirror.ts (which forces is_default = false on
 * mirrored rows precisely so 2990's default cannot enter Houzs's draw), but the
 * batch importer never forced it, so prod carried company 2's
 * `CHINA WAREHOUSE / GUANGZHOU WAREHOUSE` with is_default = true. "CHINA" sorts
 * before company 1's "HQ", so EVERY fallback in the system — GRN, DO, delivery
 * return, consignment — resolved to the Guangzhou warehouse, for both companies.
 * Nico hit it as "stock not enough at GUANGZHOU WAREHOUSE" on a KL sales order
 * whose own lines were correctly stamped BALAKONG.
 *
 * Taking the company as a required argument makes that class of bug a compile
 * error rather than a silent wrong-warehouse post: a caller with no company in
 * hand cannot reach this function by accident. Returns null when the company has
 * no default flagged — callers already treat null as "no warehouse resolved" and
 * skip rather than guess.
 */
export async function defaultWarehouseId(
  sb: any,
  companyId: number | undefined,
): Promise<string | null> {
  if (companyId === undefined) return null;
  const { data } = await sb.from('warehouses')
    .select('id')
    .eq('is_default', true)
    .eq('company_id', companyId)
    .order('code', { ascending: true })
    .limit(1)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

/**
 * Resolve the dye-lot batch each (item_code, variant_key) bucket should carry
 * when shipping OUT of a warehouse, derived from the OPEN lots physically in that
 * warehouse. For each bucket: carry the batch ONLY when the warehouse holds the
 * stock under a SINGLE non-null batch (unambiguous — e.g. a showroom warehouse
 * loaded by one Purchase Consignment Receive). Multi-batch or plain stock →
 * un-batched (plain FIFO), never a guessed dye-lot. Mirrors how the sales-
 * consignment ship used to pick its dye-lot; the OUT carries this so a sofa
 * consumes the right lot + the movement shows its batch. Forward-compat: view
 * absent → empty map → every line un-batched. Best-effort (never throws).
 */
export async function resolveWarehouseLotBatches(
  sb: any,
  warehouseId: string,
): Promise<Map<string, string | null>> {
  const byBucket = new Map<string, string | null>();
  if (!warehouseId) return byBucket;
  try {
    const { data: lots, error } = await readAll((from, to) => sb
      .from('v_inventory_lots_open')
      .select('item_code, variant_key, batch_no, qty_remaining')
      .eq('warehouse_id', warehouseId)
      .not('batch_no', 'is', null)
      .gt('qty_remaining', 0).order('id').range(from, to));
    if (!error) {
      const batches = new Map<string, Set<string>>();
      for (const r of (lots ?? []) as Array<{ item_code: string; variant_key: string | null; batch_no: string | null }>) {
        if (!r.batch_no) continue;
        const k = `${r.item_code}::${r.variant_key ?? ''}`;
        const set = batches.get(k) ?? new Set<string>();
        set.add(r.batch_no);
        batches.set(k, set);
      }
      for (const [k, set] of batches.entries()) {
        byBucket.set(k, set.size === 1 ? [...set][0]! : null);
      }
    } else {
      // eslint-disable-next-line no-console -- the movement goes on without this fact, so the Worker log has to say so
      console.error('[inventory-movements] batch lots read failed:', error.message);
    }
  } catch { }
  return byBucket;
}

/**
 * Resolve the CURRENT weighted-average unit cost (sen) per (item_code,
 * variant_key) bucket from the OPEN lots in a warehouse. Used as a cost fallback
 * for a stock-IN whose document carries no cost (e.g. a free-entry consignment
 * return at 0): re-entering at the SKU's real on-hand cost — instead of opening a
 * 0-cost lot that a later FIFO sale would consume and under-state COGS. Returns 0
 * for a bucket with no open lots (genuinely unknown cost). Best-effort.
 */
export async function resolveWarehouseLotCosts(
  sb: any,
  warehouseId: string,
): Promise<Map<string, number>> {
  const byBucket = new Map<string, number>();
  if (!warehouseId) return byBucket;
  try {
    const { data: lots, error } = await readAll((from, to) => sb
      .from('v_inventory_lots_open')
      .select('item_code, variant_key, qty_remaining, unit_cost_sen')
      .eq('warehouse_id', warehouseId)
      .gt('qty_remaining', 0).order('id').range(from, to));
    if (!error) {
      const acc = new Map<string, { qty: number; cost: number }>();
      for (const r of (lots ?? []) as Array<{ item_code: string; variant_key: string | null; qty_remaining: number; unit_cost_sen: number | null }>) {
        const k = `${r.item_code}::${r.variant_key ?? ''}`;
        const q = Number(r.qty_remaining ?? 0);
        if (q <= 0) continue;
        const a = acc.get(k) ?? { qty: 0, cost: 0 };
        a.qty += q;
        a.cost += q * Number(r.unit_cost_sen ?? 0);
        acc.set(k, a);
      }
      for (const [k, a] of acc.entries()) {
        byBucket.set(k, a.qty > 0 ? Math.round(a.cost / a.qty) : 0);
      }
    } else {
      // eslint-disable-next-line no-console -- the movement goes on without this fact, so the Worker log has to say so
      console.error('[inventory-movements] lot costs read failed:', error.message);
    }
  } catch { }
  return byBucket;
}

/**
 * Receipt-time drop-ship reconcile (migration 0057). After a GRN writes its IN
 * movements (which the FIFO trigger turned into fresh batched lots), call this
 * with the (warehouse, item_code, variant_key, batch_no) buckets that were
 * just received. For each batched bucket it invokes fn_reconcile_dropship_batch,
 * which consumes the outstanding drop-ship SHORTFALL (= Σ OUT(batch) − Σ
 * already-consumed(batch)) from the new lots so coverage + valuation reflect
 * only the truly-available remainder. Idempotent + ledger-driven: a second GRN
 * for the same batch recomputes shortfall 0 and consumes nothing. Best-effort:
 * a missing function (pre-0057) or any error is swallowed so the GRN post is
 * never rolled back. Un-batched buckets are skipped (no drop-ship semantics).
 */
export async function reconcileDropshipBatches(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  buckets: Array<{ warehouse_id: string; item_code: string; variant_key: string; batch_no: string | null }>,
  performedBy: string | null,
): Promise<{ ok: boolean; reconciled: number; affectedDoIds: string[]; reason?: string }> {
  const seen = new Set<string>();
  const distinct = buckets.filter((b) => {
    if (!b.batch_no) return false;
    const k = `${b.warehouse_id}::${b.item_code}::${b.variant_key ?? ''}::${b.batch_no}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (distinct.length === 0) return { ok: true, reconciled: 0, affectedDoIds: [] };
  let reconciled = 0;
  for (const b of distinct) {
    try {
      const { error } = await sb.rpc('fn_reconcile_dropship_batch', {
        p_warehouse_id: b.warehouse_id,
        p_product_code: b.item_code,
        p_variant_key: b.variant_key ?? '',
        p_batch_no: b.batch_no,
        p_created_by: performedBy,
      });
      if (error) {
        // eslint-disable-next-line no-console
        console.error('[dropship] reconcile failed:', error.message);
      } else {
        reconciled += 1;
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[dropship] reconcile exception:', e);
    }
  }
  const affectedDoIds = new Set<string>();
  if (reconciled > 0) {
    try {
      const batches = [...new Set(distinct.map((b) => b.batch_no).filter((x): x is string => !!x))];
      const codes = [...new Set(distinct.map((b) => b.item_code))];
      const { data: outs, error: outsErr } = await readAllIn(codes, (batch, from, to) => pgrestIn(sb
        .from('inventory_movements')
        .select('source_doc_type, source_doc_id, batch_no, item_code')
        .eq('movement_type', 'OUT')
        .in('batch_no', batches), 'item_code', batch).order('id').range(from, to));
      if (outsErr) {
        // eslint-disable-next-line no-console
        console.error('[inventory-movements] reconcile OUT lookup failed:', (outsErr as { message?: unknown }).message ?? outsErr);
      }
      for (const m of (outs ?? []) as Array<{ source_doc_type: string | null; source_doc_id: string | null }>) {
        if ((m.source_doc_type ?? '').toUpperCase() !== 'DO' || !m.source_doc_id) continue;
        affectedDoIds.add(m.source_doc_id);
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[dropship] affected-DO lookup failed:', e);
    }
  }
  return { ok: true, reconciled, affectedDoIds: [...affectedDoIds] };
}

/**
 * Reverse EVERY inventory movement a document wrote, by posting an
 * opposite-direction movement (IN→OUT / OUT→IN) per original row. This is the
 * SAFE way to undo a posting: the FIFO trigger (migration 0095) treats the
 * reversing row like any other movement — a reversing IN re-opens a cost lot,
 * a reversing OUT consumes lots + recomputes COGS — so on-hand qty and the cost
 * basis both come back consistent. We never DELETE the original rows (that would
 * desync the lots/consumptions the trigger already wrote).
 *
 * LIVE CALLERS (only two): PURCHASE_RETURN cancel (routes/purchase-returns.ts)
 * and STOCK_TRANSFER cancel (routes/stock-transfers.ts). Both are safe because
 * neither source_doc_type carries a partial UNIQUE index on the source key, so
 * the balancing rows insert cleanly.
 *
 * Do NOT route DO or DR cancel through here: uq_inv_mov_do_source /
 * uq_inv_mov_dr_source (prod-only DDL, verified live 2026-08-11 via pg_indexes,
 * Actions run 31417585775; keyed WITHOUT movement_type) reject
 * this helper's same-key opposite row (see the idempotency note below), so the
 * reversal would silently fail (swallowed by the caller's best-effort catch) and
 * the stock would be left mis-stated. DO/DR cancel instead post signed-ADJUSTMENT
 * rows via reverseInventoryForDo / resyncInventoryForReturn; GRN-whole-cancel
 * likewise keeps its own bespoke reversal.
 *
 * ── Idempotency guard (no dedicated "reversed" column exists) ──────────────
 * We sum the SIGNED qty (IN = +qty, OUT = −qty) per (item_code, variant_key,
 * warehouse_id) across ALL rows for this (source_doc_type, source_doc_id),
 * INCLUDING any reversal rows we wrote on a prior call (they carry the same
 * source_doc_id). A bucket whose signed net is already 0 is fully reversed →
 * skip it. So calling reverseMovements twice is a no-op the second time, and a
 * partially-reversed doc (rare — a mid-batch failure) only reverses what's left.
 *
 * Best-effort, mirroring writeMovements: we never throw. Each reversal row is
 * inserted INDIVIDUALLY (not one batch) so a single failure — e.g. a partial
 * UNIQUE index that keys on (source_doc_type, source_doc_id, item_code,
 * variant_key) and therefore rejects a same-key opposite row, as DO/DR have
 * (uq_inv_mov_do_source / uq_inv_mov_dr_source, both confirmed live) — does not
 * sink the rest. We report counts so the caller can log without rolling back.
 *
 * ADJUSTMENT / non-IN/OUT rows are left alone (there's no well-defined opposite
 * for a signed adjustment, and they don't represent a document posting we own).
 */
export async function reverseMovements(
  sb: any,
  sourceDocType: string,
  sourceDocId: string,
  performedBy: string | null,
): Promise<{ ok: boolean; reversed: number; skipped: number; failed: number; reason?: string }> {
  const { openedLotRows, ...rev } = await reverseMovementsCore(sb, sourceDocType, sourceDocId, performedBy);
  if (openedLotRows.length > 0) {
    const { reconcileUncostedAfterIn } = await import('./oversell-retrocost');
    await reconcileUncostedAfterIn(sb, openedLotRows, performedBy);
  }
  return rev;
}

/** reverseMovements without its retro-cost reconcile: the rows only. A caller
 *  that runs the reversal inside a transaction (lib/purchase-return-stock.ts)
 *  reconciles `openedLotRows` itself after commit.
 *
 *  One opposite row per (warehouse, item, variant, batch) for whatever the
 *  document still nets there (a fully reversed bucket nets 0 and is skipped, so
 *  a second call is a no-op); pairReversalRows splits each across the movements
 *  it undoes, and the FIFO trigger (20261201T2100) puts them back exactly: an
 *  IN refills the lots the OUT drew, an OUT empties the lot the IN created. */
export async function reverseMovementsCore(
  sb: any,
  sourceDocType: string,
  sourceDocId: string,
  performedBy: string | null,
): Promise<{ ok: boolean; reversed: number; skipped: number; failed: number; reason?: string; openedLotRows: MovementInput[] }> {
  const none: MovementInput[] = [];
  try {
    const { data, error } = await readAll((from, to) => sb
      .from('inventory_movements')
      .select('id, movement_type, warehouse_id, item_code, variant_key, batch_no, product_name, qty, unit_cost_sen, source_doc_no, company_id, created_at, reverses_movement_id')
      .eq('source_doc_type', sourceDocType)
      .eq('source_doc_id', sourceDocId).order('id').range(from, to));
    if (error) return { ok: false, reversed: 0, skipped: 0, failed: 0, reason: error.message, openedLotRows: none };

    type Row = DocMove & {
      product_name: string | null;
      unit_cost_sen: number | null;
      source_doc_no: string | null;
      company_id: number | null;
    };
    const rows = ((data ?? []) as Row[]).filter((r) => r.movement_type === 'IN' || r.movement_type === 'OUT');
    const skipped = ((data ?? []) as Row[]).length - rows.length;
    if (rows.length === 0) return { ok: true, reversed: 0, skipped, failed: 0, openedLotRows: none };

    const bucketKey = (r: Row) => `${r.warehouse_id}::${r.item_code}::${r.variant_key ?? ''}::${r.batch_no ?? ''}`;
    const byBucket = new Map<string, { net: number; last: Row; lastOut: Row | null }>();
    for (const r of rows) {
      const k = bucketKey(r);
      const cur = byBucket.get(k) ?? { net: 0, last: r, lastOut: null };
      cur.net += r.movement_type === 'IN' ? Number(r.qty) : -Number(r.qty);
      cur.last = r;
      if (r.movement_type === 'OUT') cur.lastOut = r;
      byBucket.set(k, cur);
    }
    const opposites: MovementInput[] = [];
    for (const { net, last, lastOut } of byBucket.values()) {
      if (net === 0) continue;
      const opposite: 'IN' | 'OUT' = net > 0 ? 'OUT' : 'IN';
      opposites.push({
        movement_type: opposite,
        warehouse_id: last.warehouse_id,
        item_code: last.item_code,
        variant_key: last.variant_key ?? '',
        product_name: last.product_name,
        qty: Math.abs(net),
        ...(opposite === 'IN' ? { unit_cost_sen: Number((lastOut ?? last).unit_cost_sen ?? 0) } : {}),
        ...(last.batch_no ? { batch_no: last.batch_no } : {}),
        source_doc_type: sourceDocType as MovementInput['source_doc_type'],
        source_doc_id: sourceDocId,
        source_doc_no: last.source_doc_no ?? undefined,
        company_id: last.company_id,
        performed_by: performedBy,
        notes: `Reversal of ${sourceDocType} ${last.source_doc_no ?? sourceDocId} (cancel/line-delete)`,
      });
    }

    let reversed = 0, failed = 0;
    let reason: string | undefined;
    const openedLotRows: MovementInput[] = [];
    for (const row of pairReversalRows(opposites, rows)) {
      const res = await writeMovements(sb, [row], undefined);
      if (res.ok) {
        reversed += 1;
        if (row.movement_type === 'IN') openedLotRows.push(row);
      } else {
        failed += 1;
        reason = reason ?? res.reason;
      }
    }
    return { ok: failed === 0, reversed, skipped, failed, ...(reason ? { reason } : {}), openedLotRows };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[inventory] reverseMovements exception:', e);
    return { ok: false, reversed: 0, skipped: 0, failed: 0, reason: e instanceof Error ? e.message : String(e), openedLotRows: none };
  }
}
