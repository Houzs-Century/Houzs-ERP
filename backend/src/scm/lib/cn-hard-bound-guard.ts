import { readAllIn } from './paginate-all';
import { planOutConsume, type OutLot } from './fifo-out-consume';
import { heldElsewhereQty, type BatchHolder } from './hard-bound-lot-hold';
import { isBoundLineForCompany } from './so-stock-allocation';

/** One stock-out a Consignment Note is about to write. */
export type CnOut = { warehouseId: string; itemCode: string; variantKey: string; batchNo: string | null; qty: number };

export type BucketLot = OutLot & { warehouseId: string; itemCode: string; variantKey: string };

export type BoundTake = { itemCode: string; batchNo: string; qty: number; ownerSoDocNos: string[] };

const bucketOf = (wh: string, item: string, vk: string) => `${wh}::${item}::${vk}`;

/**
 * Which units of another sales order's hard-bound purchase-order batch these
 * outs would take. Each out is walked exactly as fn_inventory_movement_fifo walks
 * a non-DO OUT (exact batch, then plain FIFO, no hold), so a take reported here is
 * a take the trigger would really make. Owner rule: bound goods are untouchable.
 */
export function boundStockTaken(
  outs: ReadonlyArray<CnOut>,
  lots: ReadonlyArray<BucketLot>,
  holders: ReadonlyArray<BatchHolder>,
  ownSoDocNos: ReadonlyArray<string>,
): BoundTake[] {
  const state = new Map<string, OutLot[]>();
  const initial = new Map<string, OutLot[]>();
  for (const l of lots) {
    const k = bucketOf(l.warehouseId, l.itemCode, l.variantKey);
    const lot: OutLot = { lotId: l.lotId, receivedAt: l.receivedAt, qtyRemaining: l.qtyRemaining, unitCostSen: l.unitCostSen, batchNo: l.batchNo || null };
    (state.get(k) ?? state.set(k, []).get(k)!).push(lot);
    (initial.get(k) ?? initial.set(k, []).get(k)!).push({ ...lot });
  }
  const takenByLot = new Map<string, number>();
  for (const o of outs) {
    if (!(o.qty > 0)) continue;
    const k = bucketOf(o.warehouseId, o.itemCode, o.variantKey);
    const before = state.get(k) ?? [];
    const res = planOutConsume(o.qty, o.batchNo || null, before, null);
    const prev = new Map(before.map((l) => [l.lotId, l.qtyRemaining]));
    for (const l of res.lotsAfter) {
      const took = (prev.get(l.lotId) ?? 0) - l.qtyRemaining;
      if (took > 0) takenByLot.set(`${k}::${l.lotId}`, (takenByLot.get(`${k}::${l.lotId}`) ?? 0) + took);
    }
    state.set(k, res.lotsAfter);
  }
  const own = new Set(ownSoDocNos);
  const out: BoundTake[] = [];
  for (const [k, bucketLots] of initial) {
    const itemCode = k.split('::')[1] ?? '';
    const batches = new Set(bucketLots.map((l) => l.batchNo).filter((b): b is string => !!b));
    for (const batch of batches) {
      const inBatch = bucketLots.filter((l) => l.batchNo === batch);
      const taken = inBatch.reduce((s, l) => s + (takenByLot.get(`${k}::${l.lotId}`) ?? 0), 0);
      if (taken <= 0) continue;
      const held = heldElsewhereQty(holders, batch, itemCode, ownSoDocNos);
      if (held <= 0) continue;
      const onHand = inBatch.reduce((s, l) => s + Math.max(0, l.qtyRemaining), 0);
      const free = Math.max(0, onHand - held);
      if (taken <= free) continue;
      const owners = [...new Set(holders
        .filter((h) => h.batchNo === batch && h.itemCode === itemCode && !own.has(h.soDocNo) && h.owedQty > 0)
        .map((h) => h.soDocNo))].sort();
      out.push({ itemCode, batchNo: batch, qty: taken - free, ownerSoDocNos: owners });
    }
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase query builder is chained loosely here; rows are typed at read()
type Sb = { from: (t: string) => any };
type Read<T> = { ok: true; rows: T[] } | { ok: false; reason: string };

async function read<T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<Read<T>> {
  const { data, error } = await q;
  if (error) return { ok: false, reason: error.message };
  return { ok: true, rows: (data ?? []) as T[] };
}

/**
 * The live hard-bound sales lines holding `batchNos` (purchase-order numbers) of
 * `companyId`: a PO line raised for the sales line, or a stock PO line's
 * allocation slice. Mirrors scm.fn_hard_bound_held_qty, with the company gate of
 * isBoundLineForCompany (company 1 every bound group, company 2 DINING, and
 * bedframe / sofa on an order created from 2026-12-17).
 */
export async function loadBatchHolders(
  sb: Sb,
  companyId: number,
  batchNos: ReadonlyArray<string>,
  itemCodes: ReadonlyArray<string>,
): Promise<Read<BatchHolder>> {
  if (batchNos.length === 0 || itemCodes.length === 0) return { ok: true, rows: [] };
  const pos = await read<{ id: string; po_number: string }>(
    sb.from('purchase_orders').select('id, po_number').eq('company_id', companyId).in('po_number', [...batchNos]));
  if (!pos.ok) return pos;
  if (pos.rows.length === 0) return { ok: true, rows: [] };
  const poNo = new Map(pos.rows.map((p) => [p.id, p.po_number]));
  const lines = await read<{ id: string; purchase_order_id: string; so_item_id: string | null; item_code: string; received_qty: number | null }>(
    sb.from('purchase_order_items').select('id, purchase_order_id, so_item_id, item_code, received_qty')
      .in('purchase_order_id', [...poNo.keys()]).in('item_code', [...itemCodes]));
  if (!lines.ok) return lines;
  const received = lines.rows.filter((l) => Number(l.received_qty ?? 0) > 0);
  if (received.length === 0) return { ok: true, rows: [] };
  const pairs: Array<{ line: (typeof received)[number]; soItemId: string }> = [];
  for (const l of received) if (l.so_item_id) pairs.push({ line: l, soItemId: l.so_item_id });
  const stockLines = received.filter((l) => !l.so_item_id);
  if (stockLines.length > 0) {
    const allocs = await read<{ purchase_order_item_id: string; so_item_id: string | null }>(
      sb.from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id')
        .eq('company_id', companyId).in('purchase_order_item_id', stockLines.map((l) => l.id)));
    if (!allocs.ok) return allocs;
    const byId = new Map(stockLines.map((l) => [l.id, l]));
    for (const a of allocs.rows) {
      const line = byId.get(a.purchase_order_item_id);
      if (line && a.so_item_id) pairs.push({ line, soItemId: a.so_item_id });
    }
  }
  if (pairs.length === 0) return { ok: true, rows: [] };
  const soItemIds = [...new Set(pairs.map((p) => p.soItemId))];
  const soLines = await read<{ id: string; doc_no: string | null; qty: number | null; cancelled: boolean | null; item_group: string | null; item_code: string | null; c2_order_bound: boolean | null }>(
    sb.from('mfg_sales_order_items').select('id, doc_no, qty, cancelled, item_group, item_code, c2_order_bound')
      .eq('company_id', companyId).in('id', soItemIds));
  if (!soLines.ok) return soLines;
  const bound = soLines.rows.filter((s) => s.doc_no && !s.cancelled && isBoundLineForCompany(companyId, s.item_group, s.item_code, s.c2_order_bound));
  if (bound.length === 0) return { ok: true, rows: [] };
  const orders = await read<{ doc_no: string; status: string | null }>(
    sb.from('mfg_sales_orders').select('doc_no, status').eq('company_id', companyId).in('doc_no', [...new Set(bound.map((s) => s.doc_no!))]));
  if (!orders.ok) return orders;
  const liveOrder = new Set(orders.rows.filter((o) => !['CANCELLED', 'CLOSED'].includes(String(o.status ?? '').toUpperCase())).map((o) => o.doc_no));
  const live = bound.filter((s) => liveOrder.has(s.doc_no!));
  if (live.length === 0) return { ok: true, rows: [] };
  const doItems = await read<{ so_item_id: string; qty: number | null; delivery_order_id: string }>(
    sb.from('delivery_order_items').select('so_item_id, qty, delivery_order_id').in('so_item_id', live.map((s) => s.id)));
  if (!doItems.ok) return doItems;
  const doIds = [...new Set(doItems.rows.map((d) => d.delivery_order_id))];
  const counted = new Set<string>();
  if (doIds.length > 0) {
    const dos = await read<{ id: string; status: string | null }>(sb.from('delivery_orders').select('id, status').in('id', doIds));
    if (!dos.ok) return dos;
    for (const d of dos.rows) if (!['DRAFT', 'CANCELLED'].includes(String(d.status ?? '').toUpperCase())) counted.add(d.id);
  }
  const delivered = new Map<string, number>();
  for (const d of doItems.rows) if (counted.has(d.delivery_order_id)) delivered.set(d.so_item_id, (delivered.get(d.so_item_id) ?? 0) + Number(d.qty ?? 0));
  const liveById = new Map(live.map((s) => [s.id, s]));
  const rows: BatchHolder[] = [];
  for (const p of pairs) {
    const s = liveById.get(p.soItemId);
    if (!s) continue;
    rows.push({
      batchNo: poNo.get(p.line.purchase_order_id) ?? '',
      itemCode: p.line.item_code,
      poItemId: p.line.id,
      receivedQty: Number(p.line.received_qty ?? 0),
      soDocNo: s.doc_no!,
      owedQty: Math.max(0, Number(s.qty ?? 0) - (delivered.get(s.id) ?? 0)),
    });
  }
  return { ok: true, rows };
}

export type CnBoundCheck = { ok: true } | { ok: false; error: 'cn_takes_bound_stock' | 'cn_bound_check_failed'; message: string; taken: BoundTake[] };

/**
 * Refuse a Consignment Note stock-out that would take goods hard-bound to
 * another customer's sales order. `ownSoDocNos` are the sales orders the note's
 * lines serve as a loaner; their own bound goods may go.
 */
export async function cnBoundStockCheck(
  sb: Sb,
  input: { companyId: number | null; outs: ReadonlyArray<CnOut>; ownSoDocNos: ReadonlyArray<string> },
): Promise<CnBoundCheck> {
  const outs = input.outs.filter((o) => o.qty > 0);
  if (input.companyId == null || outs.length === 0) return { ok: true };
  const whs = [...new Set(outs.map((o) => o.warehouseId))];
  const items = [...new Set(outs.map((o) => o.itemCode))];
  const lotRows = await read<{ id: string; warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string | null; qty_remaining: number | null; received_at: string | null; unit_cost_sen: number | null }>(
    readAllIn(items, (batch, from, to) => sb.from('v_inventory_lots_open').select('id, warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at, unit_cost_sen')
      .in('warehouse_id', whs).in('item_code', batch).gt('qty_remaining', 0).order('id').range(from, to)));
  const failed = (reason: string): CnBoundCheck => ({
    ok: false, error: 'cn_bound_check_failed', taken: [],
    message: `Could not check whether this stock is reserved for another sales order, so the Consignment Note did not take it. Try again. (${reason})`,
  });
  if (!lotRows.ok) return failed(lotRows.reason);
  const lots: BucketLot[] = lotRows.rows.map((r) => ({
    lotId: r.id, warehouseId: r.warehouse_id, itemCode: r.item_code, variantKey: r.variant_key ?? '',
    batchNo: r.batch_no || null, qtyRemaining: Number(r.qty_remaining ?? 0),
    receivedAt: r.received_at ?? '', unitCostSen: Number(r.unit_cost_sen ?? 0),
  }));
  const batches = [...new Set(lots.map((l) => l.batchNo).filter((b): b is string => !!b))];
  const holders = await loadBatchHolders(sb, input.companyId, batches, items);
  if (!holders.ok) return failed(holders.reason);
  const taken = boundStockTaken(outs, lots, holders.rows, input.ownSoDocNos);
  if (taken.length === 0) return { ok: true };
  const parts = taken.map((t) => `${t.qty} x ${t.itemCode} (batch ${t.batchNo}) belongs to ${t.ownerSoDocNos.join(', ') || 'another sales order'}`);
  return {
    ok: false, error: 'cn_takes_bound_stock', taken,
    message: `This Consignment Note would take stock bought for another customer's order: ${parts.join('; ')}. Bound goods cannot be lent out. Pick another warehouse or wait for free stock.`,
  };
}
