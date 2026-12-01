// ----------------------------------------------------------------------------
// company-scope-file: every read here is pinned to HARD_BOUND_COMPANY_ID
// (inventory_lots, purchase_orders, purchase_order_items, mfg_sales_order_items),
// so the answer can only ever describe company 1's goods.
//
// hard-bound-batch-binding — which received batch a company-1 hard-bound line
// stands on. ONE decision shared by the stored allocator (so-stock-allocation.ts)
// and MRP (routes/mrp.ts), so the two engines cannot disagree about a line.
//
// Owner rulings, 2026-12-01:
//   · "The order is cancelled, so obviously no stock is allocated to it; that
//     stock is naturally free and can be assigned."
//   · "Houzs keeps its batch no, but it is hard binding."
//
// So a line is READY only from goods that are ON HAND in its own (selling)
// warehouse, under its own item code + variant, in a batch it may claim:
//   1. its OWN batch: the PO number of a received purchase-order line linked to
//      it. Capped by the batch's open lots, so a unit that was transferred to a
//      showroom, repair-returned or adjusted out no longer lights the line, and
//      a spec change after receipt (lots under the old variant) does not either.
//   2. otherwise a FREE batch: lots of a PO line whose sales line is no longer
//      live (line cancelled, or its order CANCELLED / CLOSED). The line binds it
//      by allocated_batch_no. At most the dead lines' received qty is free, so a
//      live owner of the same batch is never robbed.
// Oldest order first (effective delivery date, then doc no, then line id); one
// lot unit serves one line.
// ----------------------------------------------------------------------------

import { HARD_BOUND_COMPANY_ID } from './binding-mode';
import { SO_LINK_DEAD_STATUSES } from './release-so-po-allocations';
import { paginateAll, chunkIn } from './paginate-all';

export type BindLine = {
  id: string;
  docNo: string;
  deliveryDate: string | null;
  itemCode: string;
  variantKey: string;
  warehouseId: string | null;
  need: number;
  ownBatches: readonly string[];
  currentBatch: string | null;
};

export type BatchLot = {
  warehouseId: string;
  itemCode: string;
  variantKey: string;
  batchNo: string;
  qty: number;
  receivedAt: string;
};

export type BatchBind = { qtyReady: number; batchNo: string | null; via: 'own' | 'free' | null };

const FAR_FUTURE = '9999-12-31';
const lotKey = (wh: string, batch: string, code: string, vk: string): string => `${wh}|${batch}|${code}|${vk}`;
export const freeBatchKey = (batch: string, code: string): string => `${batch}|${code}`;

/** The allocator's FIFO: effective delivery date (undated last), doc no, line id. */
export function compareBindPriority(
  a: Pick<BindLine, 'deliveryDate' | 'docNo' | 'id'>,
  b: Pick<BindLine, 'deliveryDate' | 'docNo' | 'id'>,
): number {
  const ad = a.deliveryDate || FAR_FUTURE;
  const bd = b.deliveryDate || FAR_FUTURE;
  if (ad !== bd) return ad.localeCompare(bd);
  if (a.docNo !== b.docNo) return a.docNo.localeCompare(b.docNo);
  return a.id.localeCompare(b.id);
}

/** The pure decision. `lots` must already be company 1's open batched lots in
 *  SELLING warehouses only; `freeCap` maps freeBatchKey(batch, code) to the qty
 *  received on that batch's PO lines whose sales line is dead. */
export function bindHardBoundBatches(input: {
  lines: readonly BindLine[];
  lots: readonly BatchLot[];
  freeCap: ReadonlyMap<string, number>;
}): Map<string, BatchBind> {
  const remaining = new Map<string, number>();
  const receivedAt = new Map<string, string>();
  const batchesAt = new Map<string, Set<string>>();
  for (const l of input.lots) {
    if (!(l.qty > 0)) continue;
    const k = lotKey(l.warehouseId, l.batchNo, l.itemCode, l.variantKey);
    remaining.set(k, (remaining.get(k) ?? 0) + l.qty);
    const prev = receivedAt.get(l.batchNo);
    if (prev === undefined || (l.receivedAt && l.receivedAt < prev)) receivedAt.set(l.batchNo, l.receivedAt);
    const at = `${l.warehouseId}|${l.itemCode}|${l.variantKey}`;
    (batchesAt.get(at) ?? batchesAt.set(at, new Set()).get(at)!).add(l.batchNo);
  }
  const cap = new Map(input.freeCap);
  const ordered = [...input.lines].sort(compareBindPriority);
  const out = new Map<string, BatchBind>();

  for (const line of ordered) {
    let got = 0;
    let first: string | null = null;
    if (line.warehouseId && line.need > 0) {
      const own = [...new Set(line.ownBatches)].sort((a, b) =>
        (a === line.currentBatch ? -1 : b === line.currentBatch ? 1 : a.localeCompare(b, undefined, { numeric: true })));
      for (const b of own) {
        if (got >= line.need) break;
        const k = lotKey(line.warehouseId, b, line.itemCode, line.variantKey);
        const have = remaining.get(k) ?? 0;
        if (have <= 0) continue;
        const take = Math.min(have, line.need - got);
        remaining.set(k, have - take);
        got += take;
        first ??= b;
      }
    }
    out.set(line.id, { qtyReady: got, batchNo: first, via: got > 0 ? 'own' : null });
  }

  for (const line of ordered) {
    const cur = out.get(line.id);
    if (!cur || cur.qtyReady > 0 || !line.warehouseId || !(line.need > 0)) continue;
    const wh = line.warehouseId;
    const avail = (b: string): number => Math.min(
      remaining.get(lotKey(wh, b, line.itemCode, line.variantKey)) ?? 0,
      cap.get(freeBatchKey(b, line.itemCode)) ?? 0,
    );
    const candidates = [...(batchesAt.get(`${wh}|${line.itemCode}|${line.variantKey}`) ?? [])]
      .filter((b) => avail(b) > 0)
      .sort((a, b) => {
        if (a === line.currentBatch) return -1;
        if (b === line.currentBatch) return 1;
        const fullA = avail(a) >= line.need ? 0 : 1;
        const fullB = avail(b) >= line.need ? 0 : 1;
        if (fullA !== fullB) return fullA - fullB;
        const ra = receivedAt.get(a) ?? '';
        const rb = receivedAt.get(b) ?? '';
        return ra !== rb ? ra.localeCompare(rb) : a.localeCompare(b, undefined, { numeric: true });
      });
    const pick = candidates[0];
    if (!pick) continue;
    const take = Math.min(avail(pick), line.need);
    const k = lotKey(wh, pick, line.itemCode, line.variantKey);
    remaining.set(k, (remaining.get(k) ?? 0) - take);
    const ck = freeBatchKey(pick, line.itemCode);
    cap.set(ck, (cap.get(ck) ?? 0) - take);
    out.set(line.id, { qtyReady: take, batchNo: pick, via: 'free' });
  }
  return out;
}

/** What the allocator should write to allocated_batch_no for a company-1
 *  hard-bound non-sofa line: the free batch it binds, a clear when it holds a
 *  stored batch that is neither its own nor still bound, or `undefined` to
 *  leave the column alone (a line on its own PO keeps whatever it carried). */
export function batchColumnTarget(bind: BatchBind | undefined, line: Pick<BindLine, 'ownBatches' | 'currentBatch'>): string | null | undefined {
  if (bind?.via === 'free') return bind.batchNo;
  if (line.currentBatch && !line.ownBatches.includes(line.currentBatch)) return null;
  return undefined;
}

export type HardBoundBatchInputs = {
  lots: BatchLot[];
  freeCap: Map<string, number>;
  ownBatchesBySoItem: Map<string, string[]>;
};

type LinkedLine = { id: string; cancelled: boolean | null; so: { status: string | null } | Array<{ status: string | null }> | null };

const isDead = (l: LinkedLine | undefined): boolean => {
  if (!l) return false;
  const so = Array.isArray(l.so) ? l.so[0] : l.so;
  return l.cancelled === true || SO_LINK_DEAD_STATUSES.has(String(so?.status ?? '').toUpperCase());
};

/** The DB half, shared by the allocator and MRP. `sellingOnly` drops lots in a
 *  non-selling warehouse (lib/non-selling-warehouse.ts). Throws on a failed
 *  read: an empty answer would read as "nothing on hand" and un-READY every
 *  bound line. */
export async function loadHardBoundBatchInputs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  sellingOnly: (warehouseId: string) => boolean,
): Promise<HardBoundBatchInputs> {
  const { data: lotRows, error: lotErr } = await paginateAll<{
    warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string; qty_remaining: number; received_at: string | null;
  }>((from, to) => sb.from('inventory_lots')
    .select('warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at')
    .eq('company_id', HARD_BOUND_COMPANY_ID)
    .not('batch_no', 'is', null)
    .gt('qty_remaining', 0)
    .order('id')
    .range(from, to));
  if (lotErr) throw new Error(`hard-bound lot load failed: ${lotErr.message}`);
  const lots: BatchLot[] = [];
  for (const r of lotRows ?? []) {
    if (!r.batch_no || !sellingOnly(r.warehouse_id)) continue;
    const ra: unknown = r.received_at;
    lots.push({
      warehouseId: r.warehouse_id, itemCode: r.item_code, variantKey: r.variant_key ?? '',
      batchNo: r.batch_no, qty: Number(r.qty_remaining),
      receivedAt: ra instanceof Date ? ra.toISOString() : String(r.received_at ?? ''),
    });
  }
  const freeCap = new Map<string, number>();
  const ownBatchesBySoItem = new Map<string, string[]>();
  const batchNos = [...new Set(lots.map((l) => l.batchNo))];
  if (batchNos.length === 0) return { lots, freeCap, ownBatchesBySoItem };

  const { data: poRows, error: poErr } = await chunkIn<{ id: string; po_number: string }>(batchNos, (batch, from, to) => sb
    .from('purchase_orders').select('id, po_number')
    .eq('company_id', HARD_BOUND_COMPANY_ID)
    .in('po_number', batch).order('id').range(from, to));
  if (poErr) throw new Error(`hard-bound PO load failed: ${poErr.message}`);
  const poNoById = new Map(poRows.map((p) => [String(p.id), String(p.po_number)]));
  if (poNoById.size === 0) return { lots, freeCap, ownBatchesBySoItem };

  const { data: poLineRows, error: poLineErr } = await chunkIn<{ purchase_order_id: string; item_code: string; so_item_id: string | null; received_qty: number | null }>(
    [...poNoById.keys()], (batch, from, to) => sb
      .from('purchase_order_items').select('purchase_order_id, item_code, so_item_id, received_qty')
      .eq('company_id', HARD_BOUND_COMPANY_ID)
      .in('purchase_order_id', batch)
      .not('so_item_id', 'is', null)
      .gt('received_qty', 0)
      .order('id').range(from, to));
  if (poLineErr) throw new Error(`hard-bound PO line load failed: ${poLineErr.message}`);
  const linked = poLineRows.filter((r) => r.so_item_id && poNoById.has(String(r.purchase_order_id)));
  const soIds = [...new Set(linked.map((r) => String(r.so_item_id)))];
  const { data: soRows, error: soErr } = await chunkIn<LinkedLine>(soIds, (batch, from, to) => sb
    .from('mfg_sales_order_items').select('id, cancelled, so:mfg_sales_orders!inner(status)')
    .eq('company_id', HARD_BOUND_COMPANY_ID)
    .in('id', batch).order('id').range(from, to));
  if (soErr) throw new Error(`hard-bound SO line load failed: ${soErr.message}`);
  const soById = new Map(soRows.map((l) => [String(l.id), l]));
  for (const r of linked) {
    const po = poNoById.get(String(r.purchase_order_id))!;
    const sid = String(r.so_item_id);
    const line = soById.get(sid);
    if (!line) continue;
    if (isDead(line)) {
      const k = freeBatchKey(po, r.item_code);
      freeCap.set(k, (freeCap.get(k) ?? 0) + Number(r.received_qty ?? 0));
    } else {
      const own = ownBatchesBySoItem.get(sid) ?? [];
      if (!own.includes(po)) own.push(po);
      ownBatchesBySoItem.set(sid, own);
    }
  }
  return { lots, freeCap, ownBatchesBySoItem };
}
