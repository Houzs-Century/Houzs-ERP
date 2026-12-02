// ----------------------------------------------------------------------------
// company-scope-file: every read here is pinned to HARD_BOUND_COMPANY_ID
// (inventory_lots, purchase_orders, purchase_order_items,
// purchase_order_item_allocations, mfg_sales_order_items),
// so the answer can only ever describe company 1's goods.
//
// hard-bound-batch-binding — which received batch a company-1 hard-bound line
// stands on. ONE decision shared by the stored allocator (so-stock-allocation.ts)
// and MRP (routes/mrp.ts), so the two engines cannot disagree about a line.
//
// Owner rulings, 2026-12-01 and 2026-12-02:
//   · "Houzs keeps its batch no, but it is hard binding."
//   · "Hard binding is the top rule. Below it, the 2990 rule applies."
//   · "Once converted to a PO it is hard binding, from start to finish."
//     So the units a live purchase order holds for the line (poQty) wait for
//     that PO: the pool covers only what no PO holds, and goods the line held
//     softly before the PO was raised go back to the pool the same sweep.
//     Callers pass poQty net of units already delivered (a delivered unit is
//     taken to be a PO unit), so a partly delivered line still reaches the pool.
//
// So a line is READY only from goods that are ON HAND in its own (selling)
// warehouse, under its own item code:
//   1. its OWN batch first: the PO number of a received purchase-order line
//      linked to it, under its own variant (canonical key). Capped by the batch's open lots,
//      so a unit transferred to a showroom, repair-returned or adjusted out no
//      longer lights the line, and a spec change after receipt does not either.
//   2. then, for whatever its own batch does not cover, the POOL, as 2990
//      pools: any open lot NOT held by a live hard binding. That is a freed
//      batch (PO line of a cancelled line or a CANCELLED / CLOSED order), a
//      stock PO (no sales line, and no allocation slice naming a live one), and
//      every stock-in with no PO at all (adjustment, stock-take gain, opening
//      stock, transfer in, goods back from a return). Matched on the canonical
//      variant key, which must be NON-BLANK on both sides: blank never matches
//      (docs/bugs/0572: blank-variant migrated stock lit HC-SO-013253 JAGER-(Q)
//      with no PO). A lot of a company-1 PO batch is pooled only up to what is
//      free of it NOW: its free received qty, and never more than its on-hand
//      units beyond what every live owner of the batch still needs (qty less
//      delivered), whether or not that owner is in this sweep. So a free unit
//      that already shipped does not leave a live owner's unit poolable, and a
//      live owner of the batch is never robbed. A line
//      standing only on pooled goods carries the first batch it draws in
//      allocated_batch_no (null for un-batched goods).
// Oldest order first (effective delivery date, then doc no, then line id); one
// lot unit serves one line.
// ----------------------------------------------------------------------------

import { HARD_BOUND_COMPANY_ID } from './binding-mode';
import { canonicalVariantKey } from '../shared';
import { SO_LINK_DEAD_STATUSES } from './release-so-po-allocations';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { chunkIn, paginateAll } from './paginate-all';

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
  heldQty: number;
  poQty: number;
};

export type BatchLot = {
  warehouseId: string;
  itemCode: string;
  variantKey: string;
  batchNo: string | null;
  qty: number;
  receivedAt: string;
};

export type BatchBind = { qtyReady: number; batchNo: string | null; via: 'own' | 'free' | null };

const FAR_FUTURE = '9999-12-31';
const lotKey = (wh: string, batch: string, code: string, vk: string): string => `${wh}|${batch}|${code}|${vk}`;
export const freeBatchKey = (batch: string, code: string): string => `${batch}|${code}`;

/** No variant recorded: empty, or only placeholder values. Pooled goods never
 *  bind on a blank key (docs/bugs/0572). */
export const isBlankVariantKey = (vk: string | null | undefined): boolean => canonicalVariantKey(vk) === '';

/** The units a line already holds and keeps ahead of FIFO (sticky): its stored
 *  stock_qty_ready while it reads READY or PARTIAL, else none. */
export const heldQtyOf = (status: string | null, qtyReady: number | null): number =>
  status === 'READY' || status === 'PARTIAL' ? Math.max(0, Number(qtyReady ?? 0)) : 0;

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

/** The pure decision. `lots` must already be company 1's open lots in SELLING
 *  warehouses only. `poBatches` names the batches that are company-1 PO
 *  numbers: such a batch is pooled only up to `freeCap` (freeBatchKey(batch,
 *  code) -> qty received on that PO's free lines, i.e. dead or stock lines);
 *  any other lot, un-batched included, is pooled whole. `heldQty` is the
 *  line's stored stock_qty_ready when it reads READY / PARTIAL (else 0): the
 *  units it keeps ahead of FIFO. */
export function bindHardBoundBatches(input: {
  lines: readonly BindLine[];
  lots: readonly BatchLot[];
  freeCap: ReadonlyMap<string, number>;
  poBatches: ReadonlySet<string>;
}): Map<string, BatchBind> {
  const remaining = new Map<string, number>();
  const receivedAt = new Map<string, string>();
  const poolKeysAt = new Map<string, Map<string, Set<string>>>();
  const ownLotKeysByCanonical = new Map<string, Set<string>>();
  for (const l of input.lots) {
    if (!(l.qty > 0)) continue;
    const batch = l.batchNo ?? '';
    const k = lotKey(l.warehouseId, batch, l.itemCode, l.variantKey);
    remaining.set(k, (remaining.get(k) ?? 0) + l.qty);
    const ok = lotKey(l.warehouseId, batch, l.itemCode, canonicalVariantKey(l.variantKey));
    (ownLotKeysByCanonical.get(ok) ?? ownLotKeysByCanonical.set(ok, new Set()).get(ok)!).add(k);
    const prev = receivedAt.get(batch);
    if (prev === undefined || (l.receivedAt && l.receivedAt < prev)) receivedAt.set(batch, l.receivedAt);
    if (isBlankVariantKey(l.variantKey)) continue;
    const at = `${l.warehouseId}|${l.itemCode}|${canonicalVariantKey(l.variantKey)}`;
    const byBatch = poolKeysAt.get(at) ?? poolKeysAt.set(at, new Map()).get(at)!;
    (byBatch.get(batch) ?? byBatch.set(batch, new Set()).get(batch)!).add(k);
  }
  const cap = new Map(input.freeCap);
  const ordered = [...input.lines].sort(compareBindPriority);
  const poolLeft = new Map(ordered.map((l) => [l.id, Math.max(0, l.need - Math.min(Math.max(0, Number(l.poQty) || 0), l.need))]));
  const out = new Map<string, BatchBind>();

  for (const line of ordered) {
    let got = 0;
    let first: string | null = null;
    if (line.warehouseId && line.need > 0) {
      const own = [...new Set(line.ownBatches)].sort((a, b) =>
        (a === line.currentBatch ? -1 : b === line.currentBatch ? 1 : a.localeCompare(b, undefined, { numeric: true })));
      for (const b of own) {
        if (got >= line.need) break;
        for (const k of ownLotKeysByCanonical.get(lotKey(line.warehouseId, b, line.itemCode, canonicalVariantKey(line.variantKey))) ?? []) {
          if (got >= line.need) break;
          const have = remaining.get(k) ?? 0;
          if (have <= 0) continue;
          const take = Math.min(have, line.need - got);
          remaining.set(k, have - take);
          got += take;
          first ??= b;
        }
      }
    }
    out.set(line.id, { qtyReady: got, batchNo: first, via: got > 0 ? 'own' : null });
  }

  const drawPool = (line: BindLine, want: number, only: string | undefined): { took: number; first: string | null | undefined } => {
    let took = 0;
    let first: string | null | undefined;
    if (!line.warehouseId || want <= 0 || isBlankVariantKey(line.variantKey)) return { took, first };
    const byBatch = poolKeysAt.get(`${line.warehouseId}|${line.itemCode}|${canonicalVariantKey(line.variantKey)}`);
    if (!byBatch) return { took, first };
    const capped = (b: string): boolean => b !== '' && input.poBatches.has(b);
    const onHand = (b: string): number => [...(byBatch.get(b) ?? [])].reduce((t, k) => t + Math.max(0, remaining.get(k) ?? 0), 0);
    const avail = (b: string): number => (capped(b)
      ? Math.min(onHand(b), Math.max(0, cap.get(freeBatchKey(b, line.itemCode)) ?? 0))
      : onHand(b));
    const candidates = [...byBatch.keys()]
      .filter((b) => (only === undefined || b === only) && avail(b) > 0)
      .sort((a, b) => {
        if (a === line.currentBatch) return -1;
        if (b === line.currentBatch) return 1;
        const fullA = avail(a) >= want ? 0 : 1;
        const fullB = avail(b) >= want ? 0 : 1;
        if (fullA !== fullB) return fullA - fullB;
        const ra = receivedAt.get(a) ?? '';
        const rb = receivedAt.get(b) ?? '';
        return ra !== rb ? ra.localeCompare(rb) : a.localeCompare(b, undefined, { numeric: true });
      });
    for (const b of candidates) {
      if (want <= 0) break;
      const used = Math.min(avail(b), want);
      if (used <= 0) continue;
      if (capped(b)) {
        const ck = freeBatchKey(b, line.itemCode);
        cap.set(ck, (cap.get(ck) ?? 0) - used);
      }
      let left = used;
      for (const k of byBatch.get(b) ?? []) {
        if (left <= 0) break;
        const have = remaining.get(k) ?? 0;
        if (have <= 0) continue;
        const t = Math.min(have, left);
        remaining.set(k, have - t);
        left -= t;
      }
      took += used;
      want -= used;
      if (first === undefined) first = b === '' ? null : b;
    }
    return { took, first };
  };
  const credit = (line: BindLine, took: number, first: string | null | undefined): void => {
    const cur = out.get(line.id)!;
    if (took <= 0) return;
    poolLeft.set(line.id, (poolLeft.get(line.id) ?? 0) - took);
    out.set(line.id, cur.qtyReady > 0
      ? { qtyReady: cur.qtyReady + took, batchNo: cur.batchNo, via: cur.via ?? 'free' }
      : { qtyReady: took, batchNo: first ?? null, via: 'free' });
  };

  /* STICKY (owner 2026-12-02): a line already READY / PARTIAL on soft-bound
     goods keeps them; an older order arriving later does not take them. Its
     units are found again in the batch it carries (un-batched when none). A
     line whose carried batch is its own PO has no soft claim to keep. */
  for (const line of ordered) {
    const cur = out.get(line.id)!;
    const keep = Math.min(Math.min(line.heldQty, line.need) - cur.qtyReady, poolLeft.get(line.id) ?? 0);
    if (keep <= 0) continue;
    if (line.currentBatch && line.ownBatches.includes(line.currentBatch)) continue;
    const { took, first } = drawPool(line, keep, line.currentBatch ?? '');
    credit(line, took, first);
  }
  for (const line of ordered) {
    const cur = out.get(line.id)!;
    if (!(line.need > 0) || cur.qtyReady >= line.need) continue;
    const want = Math.min(line.need - cur.qtyReady, poolLeft.get(line.id) ?? 0);
    if (want <= 0) continue;
    const { took, first } = drawPool(line, want, undefined);
    credit(line, took, first);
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
  poBatches: Set<string>;
  ownBatchesBySoItem: Map<string, string[]>;
  poQtyBySoItem: Map<string, number>;
  poNosBySoItem: Map<string, Set<string>>;
};

type LinkedLine = {
  id: string; cancelled: boolean | null; qty?: number | null;
  so: { status: string | null } | Array<{ status: string | null }> | null;
  dos?: Array<{ qty: number | null; do: { status: string | null } | Array<{ status: string | null }> | null }> | null;
};

const isDead = (l: LinkedLine | undefined): boolean => {
  if (!l) return false;
  const so = Array.isArray(l.so) ? l.so[0] : l.so;
  return l.cancelled === true || SO_LINK_DEAD_STATUSES.has(String(so?.status ?? '').toUpperCase());
};

/** Units a live line still needs: qty less what its delivered DOs carried.
 *  Infinity when qty is unknown, so the caller reserves the whole receipt. */
export const stillOwedOf = (l: Pick<LinkedLine, 'qty' | 'dos'>): number => {
  const qty = Number(l.qty);
  if (l.qty == null || !Number.isFinite(qty)) return Infinity;
  let delivered = 0;
  for (const d of l.dos ?? []) {
    const doRow = Array.isArray(d.do) ? d.do[0] : d.do;
    if (doRow && doCountsAsDelivered(doRow.status)) delivered += Math.max(0, Number(d.qty ?? 0));
  }
  return Math.max(0, qty - delivered);
};

/** PURE. The pool cap of each company-1 PO batch + item code: its free
 *  received qty, never more than the units of it on hand in selling warehouses
 *  beyond what live owners still need (`owed`), so a free unit that already
 *  shipped cannot leave an owner's unit poolable. */
export function capFreeBatches(
  freeReceived: ReadonlyMap<string, number>,
  owed: ReadonlyMap<string, number>,
  lots: readonly BatchLot[],
): Map<string, number> {
  const onHand = new Map<string, number>();
  for (const l of lots) {
    if (!l.batchNo || !(l.qty > 0)) continue;
    const k = freeBatchKey(l.batchNo, l.itemCode);
    onHand.set(k, (onHand.get(k) ?? 0) + l.qty);
  }
  const out = new Map<string, number>();
  for (const [k, free] of freeReceived) {
    out.set(k, Math.max(0, Math.min(free, (onHand.get(k) ?? 0) - (owed.get(k) ?? 0))));
  }
  return out;
}

/** The DB half, shared by the allocator and MRP. `itemCodes` are the bound
 *  lines' codes (only their lots can matter); `sellingOnly` drops lots in a
 *  non-selling warehouse (lib/non-selling-warehouse.ts). Throws on a failed
 *  read: an empty answer would read as "nothing on hand" and un-READY every
 *  bound line. */
export async function loadHardBoundBatchInputs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  itemCodes: readonly string[],
  sellingOnly: (warehouseId: string) => boolean,
  soItemIds: readonly string[],
): Promise<HardBoundBatchInputs> {
  const { qty: poQtyBySoItem, poNos: poNosBySoItem } = await loadLinkedPoLinks(sb, soItemIds);
  const { data: lotRows, error: lotErr } = await chunkIn<{
    warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string | null; qty_remaining: number; received_at: string | null;
  }>([...new Set(itemCodes.filter(Boolean))], (batch, from, to) => sb.from('inventory_lots')
    .select('warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at')
    .eq('company_id', HARD_BOUND_COMPANY_ID)
    .in('item_code', batch)
    .gt('qty_remaining', 0)
    .order('id')
    .range(from, to));
  if (lotErr) throw new Error(`hard-bound lot load failed: ${lotErr.message}`);
  const lots: BatchLot[] = [];
  for (const r of lotRows ?? []) {
    if (!sellingOnly(r.warehouse_id)) continue;
    const ra: unknown = r.received_at;
    lots.push({
      warehouseId: r.warehouse_id, itemCode: r.item_code, variantKey: r.variant_key ?? '',
      batchNo: r.batch_no || null, qty: Number(r.qty_remaining),
      receivedAt: ra instanceof Date ? ra.toISOString() : String(r.received_at ?? ''),
    });
  }
  const freeCap = new Map<string, number>();
  const ownBatchesBySoItem = new Map<string, string[]>();
  const poBatches = new Set<string>();
  const batchNos = [...new Set(lots.map((l) => l.batchNo).filter((b): b is string => !!b))];
  if (batchNos.length === 0) return { lots, freeCap, poBatches, ownBatchesBySoItem, poQtyBySoItem, poNosBySoItem };

  const { data: poRows, error: poErr } = await chunkIn<{ id: string; po_number: string }>(batchNos, (batch, from, to) => sb
    .from('purchase_orders').select('id, po_number')
    .eq('company_id', HARD_BOUND_COMPANY_ID)
    .in('po_number', batch).order('id').range(from, to));
  if (poErr) throw new Error(`hard-bound PO load failed: ${poErr.message}`);
  const poNoById = new Map(poRows.map((p) => [String(p.id), String(p.po_number)]));
  for (const po of poNoById.values()) poBatches.add(po);
  if (poNoById.size === 0) return { lots, freeCap, poBatches, ownBatchesBySoItem, poQtyBySoItem, poNosBySoItem };

  const { data: poLineRows, error: poLineErr } = await chunkIn<{ id: string; purchase_order_id: string; item_code: string; so_item_id: string | null; received_qty: number | null }>(
    [...poNoById.keys()], (batch, from, to) => sb
      .from('purchase_order_items').select('id, purchase_order_id, item_code, so_item_id, received_qty')
      .eq('company_id', HARD_BOUND_COMPANY_ID)
      .in('purchase_order_id', batch)
      .gt('received_qty', 0)
      .order('id').range(from, to));
  if (poLineErr) throw new Error(`hard-bound PO line load failed: ${poLineErr.message}`);
  const received = poLineRows.filter((r) => poNoById.has(String(r.purchase_order_id)));
  const linked = received.filter((r) => r.so_item_id);
  const stockLines = received.filter((r) => !r.so_item_id);

  const sliceSoByPoLine = new Map<string, string[]>();
  if (stockLines.length > 0) {
    const { data: sliceRows, error: sliceErr } = await chunkIn<{ purchase_order_item_id: string; so_item_id: string | null }>(
      stockLines.map((r) => String(r.id)), (batch, from, to) => sb
        .from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id')
        .eq('company_id', HARD_BOUND_COMPANY_ID)
        .in('purchase_order_item_id', batch)
        .not('so_item_id', 'is', null)
        .order('id').range(from, to));
    if (sliceErr) throw new Error(`hard-bound PO slice load failed: ${sliceErr.message}`);
    for (const s of sliceRows) {
      if (!s.so_item_id) continue;
      const k = String(s.purchase_order_item_id);
      sliceSoByPoLine.set(k, [...(sliceSoByPoLine.get(k) ?? []), String(s.so_item_id)]);
    }
  }

  const soIds = [...new Set([...linked.map((r) => String(r.so_item_id)), ...[...sliceSoByPoLine.values()].flat()])];
  const { data: soRows, error: soErr } = await chunkIn<LinkedLine>(soIds, (batch, from, to) => sb
    .from('mfg_sales_order_items').select('id, cancelled, qty, so:mfg_sales_orders!inner(status), dos:delivery_order_items(qty, do:delivery_orders(status))')
    .eq('company_id', HARD_BOUND_COMPANY_ID)
    .in('id', batch).order('id').range(from, to));
  if (soErr) throw new Error(`hard-bound SO line load failed: ${soErr.message}`);
  const soById = new Map(soRows.map((l) => [String(l.id), l]));
  const freeReceived = new Map<string, number>();
  const owed = new Map<string, number>();
  const addTo = (m: Map<string, number>, po: string, code: string, qty: number): void => {
    const k = freeBatchKey(po, code);
    m.set(k, (m.get(k) ?? 0) + qty);
  };
  for (const r of linked) {
    const po = poNoById.get(String(r.purchase_order_id))!;
    const sid = String(r.so_item_id);
    const line = soById.get(sid);
    if (!line) continue;
    if (isDead(line)) {
      addTo(freeReceived, po, r.item_code, Number(r.received_qty ?? 0));
    } else {
      addTo(owed, po, r.item_code, Math.min(Number(r.received_qty ?? 0), stillOwedOf(line)));
      const own = ownBatchesBySoItem.get(sid) ?? [];
      if (!own.includes(po)) own.push(po);
      ownBatchesBySoItem.set(sid, own);
    }
  }
  /* A stock PO line (owner 2026-12-02) is free unless a slice still names a
     live sales line: that unit was bought for a customer, not for stock. A
     slice naming a line this read cannot see counts as live, never as free. */
  for (const r of stockLines) {
    const slicedTo = sliceSoByPoLine.get(String(r.id)) ?? [];
    const po = poNoById.get(String(r.purchase_order_id))!;
    const received = Number(r.received_qty ?? 0);
    if (slicedTo.some((sid) => { const l = soById.get(sid); return !l || !isDead(l); })) {
      const still = [...new Set(slicedTo)].reduce((t, sid) => {
        const l = soById.get(sid);
        return t + (!l ? Infinity : isDead(l) ? 0 : stillOwedOf(l));
      }, 0);
      addTo(owed, po, r.item_code, Math.min(received, still));
      continue;
    }
    addTo(freeReceived, po, r.item_code, received);
  }
  for (const [k, n] of capFreeBatches(freeReceived, owed, lots)) freeCap.set(k, n);
  return { lots, freeCap, poBatches, ownBatchesBySoItem, poQtyBySoItem, poNosBySoItem };
}

const PO_NOT_SUPPLY = new Set(['CANCELLED', 'DRAFT']);
const PO_FINISHED = new Set(['RECEIVED', 'CLOSED']);

/** soItemId -> units its live purchase-order lines hold: ordered qty on an open
 *  PO, received qty on a RECEIVED / CLOSED one (a short-closed remainder is not
 *  coming), nothing on a CANCELLED or DRAFT one, the live set of
 *  lib/bound-line-ordered.ts and MRP's PO_DEAD. A consolidated PO line's
 *  allocation slices are the authoritative answer for it (0235), so a line
 *  with slices counts by slice and not by its own so_item_id. Two whole-company
 *  reads, so the cost does not grow with the number of lines asked about. */
export async function loadLinkedPoQty(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  soItemIds: readonly string[],
): Promise<Map<string, number>> {
  return (await loadLinkedPoLinks(sb, soItemIds)).qty;
}

/** loadLinkedPoQty plus the PO numbers behind each line's units. */
export async function loadLinkedPoLinks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  soItemIds: readonly string[],
): Promise<{ qty: Map<string, number>; poNos: Map<string, Set<string>> }> {
  const out = new Map<string, number>();
  const poNos = new Map<string, Set<string>>();
  const want = new Set(soItemIds.filter(Boolean).map(String));
  if (want.size === 0) return { qty: out, poNos };
  const add = (sid: string, n: number, po: string | null | undefined): void => {
    if (!want.has(sid)) return;
    out.set(sid, (out.get(sid) ?? 0) + n);
    if (po && n > 0) {
      const set = poNos.get(sid) ?? new Set<string>();
      set.add(String(po));
      poNos.set(sid, set);
    }
  };
  type PoRef = { qty: number | null; received_qty: number | null; po: { status: string | null; po_number?: string | null } | null };
  const { data: direct, error } = await paginateAll<PoRef & { id: string; so_item_id: string }>((from, to) => sb
    .from('purchase_order_items').select('id, so_item_id, qty, received_qty, po:purchase_orders!inner(status, po_number)')
    .eq('company_id', HARD_BOUND_COMPANY_ID)
    .not('so_item_id', 'is', null)
    .order('id').range(from, to));
  if (error) throw new Error(`hard-bound linked PO load failed: ${error.message}`);
  const { data: slices, error: sliceErr } = await paginateAll<{ qty: number; so_item_id: string | null; purchase_order_item_id: string; poi: PoRef | null }>((from, to) => sb
    .from('purchase_order_item_allocations')
    .select('qty, so_item_id, purchase_order_item_id, poi:purchase_order_items!inner(qty, received_qty, po:purchase_orders!inner(status, po_number))')
    .eq('company_id', HARD_BOUND_COMPANY_ID)
    .order('id').range(from, to));
  if (sliceErr) throw new Error(`hard-bound PO slice load failed: ${sliceErr.message}`);
  const sliced = new Set((slices ?? []).map((r) => String(r.purchase_order_item_id)));
  for (const r of direct ?? []) {
    if (sliced.has(String(r.id))) continue;
    add(String(r.so_item_id), linkedPoUnits(r.po?.status ?? null, r.qty, r.received_qty), r.po?.po_number);
  }
  for (const r of slices ?? []) {
    if (!r.so_item_id) continue;
    const line = linkedPoUnits(r.poi?.po?.status ?? null, r.poi?.qty ?? null, r.poi?.received_qty ?? null);
    add(String(r.so_item_id), Math.min(Math.max(0, Number(r.qty)), line), r.poi?.po?.po_number);
  }
  return { qty: out, poNos };
}

export type ShippedDoLine = { qty: number | null; shippedFrom: unknown };
type ShipStamp = { pos?: Array<{ po?: string | null; qty?: number | null }> | null; adj_qty?: number | null };

/** PURE. Units of a line's shipped DO lines that the ship stamp
 *  (delivery_order_items.shipped_from) places on ANOTHER purchase order or on
 *  an adjustment, so they did not use up the line's own order. A line with no
 *  stamp, or the part of a stamp that names no source, proves nothing and is
 *  not counted here: the caller then treats it as the line's own PO units. */
export function shippedOffOwnPo(shipped: readonly ShippedDoLine[], ownPoNos: ReadonlySet<string>): number {
  let off = 0;
  for (const d of shipped) {
    const qty = Math.max(0, Number(d.qty ?? 0));
    const s = d.shippedFrom as ShipStamp | null;
    if (!s || typeof s !== 'object') continue;
    let elsewhere = Math.max(0, Number(s.adj_qty ?? 0));
    for (const p of s.pos ?? []) {
      if (!p.po || ownPoNos.has(String(p.po))) continue;
      elsewhere += p.qty == null ? qty : Math.max(0, Number(p.qty));
    }
    off += Math.min(qty, elsewhere);
  }
  return off;
}

/** PURE. What a line's own purchase orders still hold for it: their units less
 *  the delivered units that came from them (delivered less what the stamp
 *  proves came from elsewhere). Owner 2026-12-02: a line that took free stock
 *  for part of its qty still waits for its own PO for the rest. */
export function ownPoQtyLeft(poUnits: number, delivered: number, offOwnPo: number): number {
  return Math.max(0, poUnits - Math.max(0, delivered - offOwnPo));
}

/** PURE. The units one linked PO line holds for its sales line. */
export function linkedPoUnits(status: string | null, qty: number | null, receivedQty: number | null): number {
  const st = String(status ?? '').toUpperCase();
  if (!st || PO_NOT_SUPPLY.has(st)) return 0;
  const got = Math.max(0, Number(receivedQty ?? 0));
  return PO_FINISHED.has(st) ? got : Math.max(got, Math.max(0, Number(qty ?? 0)));
}

export type BindingKind = { binding_kind: 'po' | 'stock' | null; binding_ref: string | null };

/** Which tier a READY / PARTIAL line stands on, for display (owner 2026-12-02):
 *  'po' = hard binding, lit by its own PO; 'stock' = soft binding, pooled stock.
 *  Derived from stored fields, the same way bindHardBoundBatches writes them:
 *  a company-1 hard-bound line carrying a batch that is not its own PO is
 *  soft-bound on that batch; with an own received PO it is hard-bound; with
 *  neither it stands on un-batched pooled goods. A 2990 line is always 'stock'.
 *  Company-1 lines outside the hard-bound groups carry no label. */
export function bindingKindOf(line: {
  companyId: number | null;
  hardBound: boolean;
  stockStatus: string | null;
  allocatedBatchNo: string | null;
}, ownReceivedPos: readonly string[]): BindingKind {
  const none: BindingKind = { binding_kind: null, binding_ref: null };
  if (line.stockStatus !== 'READY' && line.stockStatus !== 'PARTIAL') return none;
  if (line.companyId !== HARD_BOUND_COMPANY_ID) {
    return line.companyId == null ? none : { binding_kind: 'stock', binding_ref: line.allocatedBatchNo };
  }
  if (!line.hardBound) return none;
  const batch = line.allocatedBatchNo;
  if (batch && !ownReceivedPos.includes(batch)) return { binding_kind: 'stock', binding_ref: batch };
  if (ownReceivedPos.length > 0) return { binding_kind: 'po', binding_ref: batch ?? ownReceivedPos[0]! };
  return { binding_kind: 'stock', binding_ref: null };
}
