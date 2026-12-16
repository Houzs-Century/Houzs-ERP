// ----------------------------------------------------------------------------
// company-scope-file: every read here is pinned to the caller's bound company
// (inventory_lots, purchase_orders, purchase_order_items, grn_items,
// purchase_order_item_allocations, mfg_sales_order_items), so the answer only
// ever describes that one company's goods. Company 1, and company 2 for its
// dining lines (owner decision 2026-12-08, option A).
//
// hard-bound-batch-binding — which received batch a company-1 hard-bound line
// stands on. ONE decision shared by the stored allocator (so-stock-allocation.ts)
// and MRP (routes/mrp.ts), so the two engines cannot disagree about a line.
//
// Owner rulings, 2026-12-01 and 2026-12-02:
//   · "Houzs keeps its batch no, but it is hard binding."
//   · "Hard binding is the top rule. Below it, the 2990 rule applies."
//   · "Once converted to a PO it is hard binding, from start to finish."
//     So the units its own purchase order has STILL TO DELIVER (poQty: ordered
//     less received on an open PO) and the own-batch units it binds this sweep
//     wait for that PO: the pool covers only the rest, and goods the line held
//     softly before the PO was raised go back to the pool the same sweep. A
//     received own unit that is gone (showroom transfer, stock-take loss,
//     write-off, another order's DO) blocks nothing: the line may pool for it.
//   · An own PO line raised for a variant the line no longer wants (both keys
//     non-blank, canonically different) is not the line's: it is out of
//     poQty, its batch is not own, and its received units are free stock.
//     So are received units beyond what the live line still needs (qty cut).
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
//      delivered), whether or not that owner is in this sweep, nor more of one
//      variant than is on hand of it beyond its live owners'. So a free unit
//      that already shipped does not leave a live owner's unit poolable, and a
//      live owner of the batch is never robbed. A line
//      standing only on pooled goods carries the first batch it draws in
//      allocated_batch_no (null for un-batched goods).
//   0. before both: units its OWN purchase-order line received through a
//      MIGRATED goods receipt (grns.migrated_no_stock, the AutoCount mirror).
//      That receipt posts no movement because the balance snapshot already
//      holds the units, with a blank variant, so no lot of the line's batch
//      will ever exist. Owner 2026-12-03 (甲): "PO 收了 GR 就代表收货了".
// Oldest order first (effective delivery date, then doc no, then line id); one
// lot unit serves one line.
// ----------------------------------------------------------------------------

import { HARD_BOUND_COMPANY_ID } from './binding-mode';
import { canonicalVariantKey, computeVariantKey, type VariantAttrs } from '../shared';
import { SO_LINK_DEAD_STATUSES } from './release-so-po-allocations';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { chunkIn, paginateAll } from './paginate-all';
import { loadAdjustmentPoCredits } from './adjustment-po-receipts';
import { isDsBatch } from './dead-stock-tags';
import { isDsSetBatch } from './ds-sofa-sets';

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
  migratedQty: number;
  migratedBatch: string | null;
  ownPoOnly: boolean;
  freeNeedsDs: boolean;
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
/** The per-variant half of the free cap: units of one canonical variant of a
 *  PO batch beyond what its live owners of that variant still need. Absent
 *  when no live owner holds that variant (no limit beyond freeBatchKey's). */
export const freeVariantKey = (batch: string, code: string, canonicalVk: string): string => `v|${batch}|${code}|${canonicalVk}`;

/** PURE. What the free cap leaves of a PO batch for one item + variant. */
export function freeCapLeft(cap: ReadonlyMap<string, number>, batch: string, code: string, variantKey: string): number {
  const total = Math.max(0, cap.get(freeBatchKey(batch, code)) ?? 0);
  const byVariant = cap.get(freeVariantKey(batch, code, canonicalVariantKey(variantKey)));
  return byVariant === undefined ? total : Math.min(total, Math.max(0, byVariant));
}

/** Spends `qty` of the free cap of a PO batch for one item + variant. */
export function spendFreeCap(cap: Map<string, number>, batch: string, code: string, variantKey: string, qty: number): void {
  const k = freeBatchKey(batch, code);
  cap.set(k, (cap.get(k) ?? 0) - qty);
  const vk = freeVariantKey(batch, code, canonicalVariantKey(variantKey));
  const v = cap.get(vk);
  if (v !== undefined) cap.set(vk, v - qty);
}

/** PURE. A line's own PO line was raised for a variant the line no longer
 *  wants (owner 2026-12-02, 2A): both keys are non-blank and canonically
 *  different. A blank side proves nothing, so the link stands. */
export function ownPoVariantMismatch(poVariantKey: string | null, lineVariantKey: string | null): boolean {
  const po = canonicalVariantKey(poVariantKey);
  const line = canonicalVariantKey(lineVariantKey);
  return po !== '' && line !== '' && po !== line;
}

/** Part of THE "free supply" rule (owner 2026-12-16): a sales line that can
 *  hold nothing: cancelled, or its order CANCELLED / CLOSED. A finished order
 *  (shipped, delivered, invoiced) is not dead: it holds what it still needs
 *  (heldUnits, qty less delivered). A DRAFT order is live. */
export function isDeadSoLine(cancelled: boolean | null, soStatus: string | null): boolean {
  return cancelled === true || SO_LINK_DEAD_STATUSES.has(String(soStatus ?? '').toUpperCase());
}

/** PURE. A holder's open PO entries, earliest first, split into what it keeps
 *  (up to `need`) and what is free (heldUnits). */
export function splitHeldOpen<E extends { qtyLeft: number }>(open: readonly E[], need: number): Array<{ entry: E; held: number; free: number }> {
  let left = need;
  return open.map((entry) => {
    const held = heldUnits(true, entry.qtyLeft, left);
    left -= held;
    return { entry, held, free: entry.qtyLeft - held };
  });
}

/** soItemId -> holder (dead, still owed, current variant): the LinkedLine read
 *  classifyPoBatches uses, for the open-PO side of the rule. */
export async function loadSupplyHolders(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  soItemIds: readonly string[],
): Promise<Map<string, BatchOwner>> {
  const ids = [...new Set(soItemIds.filter(Boolean).map(String))];
  if (ids.length === 0) return new Map();
  const { data, error } = await chunkIn<LinkedLine>(ids, (batch, from, to) => sb
    .from('mfg_sales_order_items').select('id, cancelled, qty, item_group, variants, so:mfg_sales_orders!inner(status), dos:delivery_order_items(qty, do:delivery_orders(status))')
    .eq('company_id', companyId)
    .in('id', batch).order('id').range(from, to));
  if (error) throw new Error(`supply holder load failed: ${error.message}`);
  return new Map(data.map((l) => [String(l.id), {
    dead: isDead(l), ordered: Math.max(0, Number(l.qty ?? 0)), stillOwed: stillOwedOf(l), variantKey: computeVariantKey(l.item_group ?? null, (l.variants ?? null) as VariantAttrs | null),
  }]));
}

/** THE "free supply" rule (owner 2026-12-16), the one place that decides it:
 *  an on-hand lot or open PO quantity is free unless a LIVE order holds it. A
 *  link (`so_item_id`) or allocation slice holds supply only when its line is
 *  not dead (isDeadSoLine) and still wants that variant (ownPoVariantMismatch).
 *  An unknown holder (`undefined`) holds. Used by the on-hand pool
 *  (classifyPoBatches), MRP's dedicated links and the incoming stock-PO cover. */
export function holdsSupply(holder: { dead: boolean; variantKey: string | null } | undefined, supplyVariantKey: string | null): boolean {
  if (!holder) return true;
  return !holder.dead && !ownPoVariantMismatch(supplyVariantKey, holder.variantKey);
}

/** Part of THE "free supply" rule: of `qty` units, a holder keeps only what it
 *  still needs (qty less delivered); the rest is free (a qty cut frees it). */
export function heldUnits(holds: boolean, qty: number, stillNeeds: number): number {
  return holds ? Math.max(0, Math.min(qty, stillNeeds)) : 0;
}

/** Owner 2026-12-16: Houzs free ON-HAND stock covers an order only once it
 *  carries a DS number (its batch, or a DS sofa-set batch); `needsDs` comes
 *  from freeStockNeedsDs (company 1 only; 2990 pools any free lot). */
export function freeLotOffered(needsDs: boolean, batch: string | null): boolean {
  return !needsDs || isDsBatch(batch) || isDsSetBatch(batch);
}

/** No variant recorded: empty, or only placeholder values. Pooled goods never
 *  bind on a blank key (docs/bugs/0572). */
export const isBlankVariantKey = (vk: string | null | undefined): boolean => canonicalVariantKey(vk) === '';

/** The units a line keeps ahead of the delivery-date order: its stored
 *  stock_qty_ready while it reads READY or PARTIAL, and only once the delivery
 *  team has contacted the customer (owner 2026-12-04, `contacted-orders.ts`);
 *  otherwise none, and the line competes by date. */
export const heldQtyOf = (status: string | null, qtyReady: number | null, contacted: boolean): number =>
  contacted && (status === 'READY' || status === 'PARTIAL') ? Math.max(0, Number(qtyReady ?? 0)) : 0;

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
 *  numbers: such a batch is pooled only up to `freeCap` (freeCapLeft); any
 *  other lot, un-batched included, is pooled whole. `heldQty` is the line's
 *  stored stock_qty_ready when it reads READY / PARTIAL (else 0): the units it
 *  keeps ahead of FIFO. `poQty` is the units its own live PO lines have still
 *  to deliver: those, plus the own-batch units it binds, are not pooled. */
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
  const poolLeft = new Map<string, number>();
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
    const mig = line.need > 0 ? Math.min(Math.max(0, Number(line.migratedQty) || 0), line.need - got) : 0;
    if (mig > 0) { got += mig; first ??= line.migratedBatch; }
    out.set(line.id, { qtyReady: got, batchNo: first, via: got > 0 ? 'own' : null });
    const blocked = Math.max(0, Number(line.poQty) || 0) + got;
    poolLeft.set(line.id, line.ownPoOnly ? 0 : Math.max(0, line.need - Math.min(blocked, line.need)));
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
      ? Math.min(onHand(b), freeCapLeft(cap, b, line.itemCode, line.variantKey))
      : onHand(b));
    const candidates = [...byBatch.keys()]
      .filter((b) => (only === undefined || b === only) && freeLotOffered(line.freeNeedsDs, b === '' ? null : b) && avail(b) > 0)
      .sort((a, b) => {
        if (a === line.currentBatch) return -1;
        if (b === line.currentBatch) return 1;
        const fullA = avail(a) >= want ? 0 : 1;
        const fullB = avail(b) >= want ? 0 : 1;
        if (fullA !== fullB) return fullA - fullB;
        const dsA = isDsBatch(a) ? 0 : 1;
        const dsB = isDsBatch(b) ? 0 : 1;
        if (dsA !== dsB) return dsA - dsB;
        const ra = receivedAt.get(a) ?? '';
        const rb = receivedAt.get(b) ?? '';
        return ra !== rb ? ra.localeCompare(rb) : a.localeCompare(b, undefined, { numeric: true });
      });
    for (const b of candidates) {
      if (want <= 0) break;
      const used = Math.min(avail(b), want);
      if (used <= 0) continue;
      if (capped(b)) spendFreeCap(cap, b, line.itemCode, line.variantKey, used);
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

  /* CONTACTED HOLD (owner 2026-12-04): a line whose customer was already
     contacted keeps the soft-bound goods it holds; an older order does not
     take them. Found again in the batch it carries (un-batched when none). A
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
  if (bind?.via === 'own' && isDsBatch(bind.batchNo)) return bind.batchNo;
  if (line.currentBatch && !line.ownBatches.includes(line.currentBatch)) return null;
  return undefined;
}

export type HardBoundBatchInputs = {
  lots: BatchLot[];
  freeCap: Map<string, number>;
  poBatches: Set<string>;
  ownBatchesBySoItem: Map<string, string[]>;
  poQtyBySoItem: Map<string, number>;
  poToArriveBySoItem: Map<string, number>;
  poNosBySoItem: Map<string, Set<string>>;
  migratedBySoItem: Map<string, { qty: number; poNumber: string }>;
};

type LinkedLine = {
  id: string; cancelled: boolean | null; qty?: number | null;
  item_group?: string | null; variants?: unknown;
  so: { status: string | null } | Array<{ status: string | null }> | null;
  dos?: Array<{ qty: number | null; do: { status: string | null } | Array<{ status: string | null }> | null }> | null;
};

const isDead = (l: LinkedLine | undefined): boolean => {
  if (!l) return false;
  const so = Array.isArray(l.so) ? l.so[0] : l.so;
  return isDeadSoLine(l.cancelled, so?.status ?? null);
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
 *  shipped cannot leave an owner's unit poolable. Per variant too
 *  (`owedByVariant`, freeVariantKey): never more of one variant than is on
 *  hand of it beyond what its live owners of that variant still need. */
export function capFreeBatches(
  freeReceived: ReadonlyMap<string, number>,
  owed: ReadonlyMap<string, number>,
  lots: readonly BatchLot[],
  owedByVariant: ReadonlyMap<string, number>,
): Map<string, number> {
  const onHand = new Map<string, number>();
  for (const l of lots) {
    if (!l.batchNo || !(l.qty > 0)) continue;
    for (const k of [freeBatchKey(l.batchNo, l.itemCode), freeVariantKey(l.batchNo, l.itemCode, canonicalVariantKey(l.variantKey))]) {
      onHand.set(k, (onHand.get(k) ?? 0) + l.qty);
    }
  }
  const out = new Map<string, number>();
  for (const [k, free] of freeReceived) {
    out.set(k, Math.max(0, Math.min(free, (onHand.get(k) ?? 0) - (owed.get(k) ?? 0))));
  }
  for (const [k, held] of owedByVariant) out.set(k, Math.max(0, (onHand.get(k) ?? 0) - held));
  return out;
}

export type ReceivedPoLine = {
  poItemId: string; poNumber: string; itemCode: string; soItemId: string | null; receivedQty: number; poVariantKey: string;
};
export type BatchOwner = { dead: boolean; ordered: number; stillOwed: number; variantKey: string };

/** Units a live line still waits for from its own POs: what it still owes the
 *  customer (ordered - delivered + returned), capped by what its POs have not
 *  brought yet (ordered + returned - received). A delivered unit already left
 *  `received`, so it is not subtracted twice. */
export const incomingOwed = (o: Pick<BatchOwner, 'ordered' | 'stillOwed'>, received: number, returned: number): number =>
  Math.max(0, Math.min(o.stillOwed + returned, o.ordered + returned - received));

/** PURE. Who holds the received units of company-1 PO batches: the free cap
 *  of each batch and every live line's own batches. Shared by
 *  loadHardBoundBatchInputs and the census, so both classify alike.
 *    · a dead line's (isDeadSoLine) receipt is free;
 *    · a live line holds its receipt up to what it still needs (qty less
 *      delivered); the rest is free (owner 2026-12-02, 2A: a qty cut frees it);
 *    · a live line whose PO line was raised for another variant
 *      (ownPoVariantMismatch) holds none of it, and the batch is not its own;
 *    · a stock PO line (no so_item_id) is held by the live lines its slices
 *      name, in slice order, each up to what it still needs, and is their own
 *      batch; a slice naming a line `owners` lacks holds the rest; the
 *      remainder is free.
 *  `sliceOwners`: stock PO line id -> so_item_ids its slices name. */
export function classifyPoBatches(input: {
  received: readonly ReceivedPoLine[];
  sliceOwners: ReadonlyMap<string, readonly string[]>;
  owners: ReadonlyMap<string, BatchOwner>;
  lots: readonly BatchLot[];
}): { freeCap: Map<string, number>; ownBatchesBySoItem: Map<string, string[]>; freeReceived: Map<string, number>; owed: Map<string, number> } {
  const freeReceived = new Map<string, number>();
  const owed = new Map<string, number>();
  const owedByVariant = new Map<string, number>();
  const ownBatchesBySoItem = new Map<string, string[]>();
  const add = (m: Map<string, number>, k: string, q: number): void => {
    if (q > 0) m.set(k, (m.get(k) ?? 0) + q);
  };
  const hold = (sid: string, owner: BatchOwner, r: ReceivedPoLine, units: number): void => {
    add(owed, freeBatchKey(r.poNumber, r.itemCode), units);
    const cv = canonicalVariantKey(owner.variantKey);
    if (cv !== '') add(owedByVariant, freeVariantKey(r.poNumber, r.itemCode, cv), units);
    const own = ownBatchesBySoItem.get(sid) ?? [];
    if (!own.includes(r.poNumber)) own.push(r.poNumber);
    ownBatchesBySoItem.set(sid, own);
  };
  const holds = (owner: BatchOwner, r: ReceivedPoLine): boolean => holdsSupply(owner, r.poVariantKey);
  for (const r of input.received) {
    const k = freeBatchKey(r.poNumber, r.itemCode);
    const got = Math.max(0, Number(r.receivedQty) || 0);
    if (r.soItemId) {
      const owner = input.owners.get(r.soItemId);
      if (!owner) continue;
      const units = heldUnits(holds(owner, r), got, owner.stillOwed);
      if (holds(owner, r)) hold(r.soItemId, owner, r, units);
      add(freeReceived, k, got - units);
      continue;
    }
    let left = got;
    let unseen = false;
    for (const sid of new Set(input.sliceOwners.get(r.poItemId) ?? [])) {
      const owner = input.owners.get(sid);
      if (!owner) { unseen = true; continue; }
      if (!holds(owner, r)) continue;
      const units = heldUnits(true, left, owner.stillOwed);
      hold(sid, owner, r, units);
      left -= units;
    }
    add(unseen ? owed : freeReceived, k, left);
  }
  return { freeCap: capFreeBatches(freeReceived, owed, input.lots, owedByVariant), ownBatchesBySoItem, freeReceived, owed };
}

/** The DB half, shared by the allocator and MRP. `itemCodes` are the bound
 *  lines' codes (only their lots can matter); `sellingOnly` drops lots in a
 *  non-selling warehouse (lib/non-selling-warehouse.ts); `lineVariantBySoItem`
 *  names the bound lines (id -> their current variant key). Throws on a failed
 *  read: an empty answer would read as "nothing on hand" and un-READY every
 *  bound line. */
export async function loadHardBoundBatchInputs(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  itemCodes: readonly string[],
  sellingOnly: (warehouseId: string) => boolean,
  lineVariantBySoItem: ReadonlyMap<string, string>,
): Promise<HardBoundBatchInputs> {
  const inputs = await loadHardBoundBatchInputsCore(sb, companyId, itemCodes, sellingOnly, lineVariantBySoItem);
  const { hand, damaged } = await loadHandDsAllocations(sb, companyId);
  applyHandDsAllocations(inputs, hand, lineVariantBySoItem);
  for (const d of damaged) inputs.freeCap.set(freeBatchKey(d.dsNo, d.itemCode), 0);
  const out = new Set(damaged.map((d) => d.dsNo));
  inputs.lots = inputs.lots.filter((l) => !l.batchNo || !out.has(l.batchNo));
  return inputs;
}

/** A DS piece staff allocated to one order line by hand (owner 2026-12-15). */
export type HandDsAllocation = { dsNo: string; itemCode: string; soItemId: string };

/** Every ACTIVE hand allocation of one company, and its DAMAGED pieces (never
 *  bound to any order), in one read. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function loadHandDsAllocations(sb: any, companyId: number): Promise<{ hand: HandDsAllocation[]; damaged: Array<{ dsNo: string; itemCode: string }> }> {
  const { data, error } = await paginateAll<{ ds_no: string; item_code: string; so_item_id: string | null; condition: string | null }>((from, to) => sb
    .from('dead_stock_tags').select('ds_no, item_code, so_item_id, condition')
    .eq('company_id', companyId).eq('status', 'ACTIVE')
    .order('ds_no').range(from, to));
  if (error) throw new Error(`hand DS allocation load failed: ${error.message}`);
  const rows = data ?? [];
  return {
    hand: rows.filter((r) => r.so_item_id && r.condition !== 'DAMAGED').map((r) => ({ dsNo: r.ds_no, itemCode: r.item_code, soItemId: r.so_item_id as string })),
    damaged: rows.filter((r) => r.condition === 'DAMAGED').map((r) => ({ dsNo: r.ds_no, itemCode: r.item_code })),
  };
}

/** PURE. A hand-allocated DS piece is its line's own batch (taken first, like
 *  its own PO) and nobody else's pool: it joins poBatches with no free units. */
export function applyHandDsAllocations(inputs: HardBoundBatchInputs, hand: readonly HandDsAllocation[], lineVariantBySoItem: ReadonlyMap<string, string>): void {
  for (const h of hand) {
    inputs.poBatches.add(h.dsNo);
    inputs.freeCap.set(freeBatchKey(h.dsNo, h.itemCode), 0);
    if (!lineVariantBySoItem.has(h.soItemId)) continue;
    const own = inputs.ownBatchesBySoItem.get(h.soItemId) ?? [];
    if (!own.includes(h.dsNo)) inputs.ownBatchesBySoItem.set(h.soItemId, [...own, h.dsNo]);
  }
}

async function loadHardBoundBatchInputsCore(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  itemCodes: readonly string[],
  sellingOnly: (warehouseId: string) => boolean,
  lineVariantBySoItem: ReadonlyMap<string, string>,
): Promise<HardBoundBatchInputs> {
  const lotsRead = chunkIn<{
    warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string | null; qty_remaining: number; received_at: string | null;
  }>([...new Set(itemCodes.filter(Boolean))], (batch, from, to) => sb.from('inventory_lots')
    .select('warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at')
    .eq('company_id', companyId)
    .in('item_code', batch)
    .gt('qty_remaining', 0)
    .order('id')
    .range(from, to));
  const [credits, lotsResult] = await Promise.all([loadAdjustmentPoCredits(sb, companyId), lotsRead]);
  const credit = (poItemId: string): number => credits.byPoItem.get(poItemId) ?? 0;
  const linked = await loadLinkedPoRows(sb, companyId, [...lineVariantBySoItem.keys()], lineVariantBySoItem, credits.byPoItem);
  const { qty: poQtyBySoItem, toArrive: poToArriveBySoItem, poNos: poNosBySoItem } = linked.supply;
  const migratedBySoItem = await loadMigratedReceipts(sb, companyId, linked.receivedDirect, lineVariantBySoItem);
  const { data: lotRows, error: lotErr } = lotsResult;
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
  const poBatches = new Set<string>();
  const none = (): HardBoundBatchInputs => ({ lots, freeCap: new Map(), poBatches, ownBatchesBySoItem: new Map(), poQtyBySoItem, poToArriveBySoItem, poNosBySoItem, migratedBySoItem });
  const batchNos = [...new Set(lots.map((l) => l.batchNo).filter((b): b is string => !!b))];
  if (batchNos.length === 0) return none();

  const { data: poRows, error: poErr } = await chunkIn<{ id: string; po_number: string }>(batchNos, (batch, from, to) => sb
    .from('purchase_orders').select('id, po_number')
    .eq('company_id', companyId)
    .in('po_number', batch).order('id').range(from, to));
  if (poErr) throw new Error(`hard-bound PO load failed: ${poErr.message}`);
  const poNoById = new Map(poRows.map((p) => [String(p.id), String(p.po_number)]));
  for (const po of poNoById.values()) poBatches.add(po);
  if (poNoById.size === 0) return none();

  const { data: poLineRows, error: poLineErr } = await chunkIn<{
    id: string; purchase_order_id: string; item_code: string; item_group: string | null; variants: unknown; so_item_id: string | null; received_qty: number | null;
  }>(
    [...poNoById.keys()], (batch, from, to) => sb
      .from('purchase_order_items').select('id, purchase_order_id, item_code, item_group, variants, so_item_id, received_qty')
      .eq('company_id', companyId)
      .in('purchase_order_id', batch)
      .order('id').range(from, to));
  if (poLineErr) throw new Error(`hard-bound PO line load failed: ${poLineErr.message}`);
  const received = poLineRows.filter((r) => poNoById.has(String(r.purchase_order_id)) && Number(r.received_qty ?? 0) + credit(String(r.id)) > 0);
  const stockLines = received.filter((r) => !r.so_item_id);

  const sliceSoByPoLine = new Map<string, string[]>();
  if (stockLines.length > 0) {
    const { data: sliceRows, error: sliceErr } = await chunkIn<{ purchase_order_item_id: string; so_item_id: string | null }>(
      stockLines.map((r) => String(r.id)), (batch, from, to) => sb
        .from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id')
        .eq('company_id', companyId)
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

  const soIds = [...new Set([...received.filter((r) => r.so_item_id).map((r) => String(r.so_item_id)), ...[...sliceSoByPoLine.values()].flat()])];
  const { data: soRows, error: soErr } = await chunkIn<LinkedLine>(soIds, (batch, from, to) => sb
    .from('mfg_sales_order_items').select('id, cancelled, qty, item_group, variants, so:mfg_sales_orders!inner(status), dos:delivery_order_items(qty, do:delivery_orders(status))')
    .eq('company_id', companyId)
    .in('id', batch).order('id').range(from, to));
  if (soErr) throw new Error(`hard-bound SO line load failed: ${soErr.message}`);
  const owners = new Map<string, BatchOwner>(soRows.map((l) => [String(l.id), {
    dead: isDead(l), ordered: Math.max(0, Number(l.qty ?? 0)), stillOwed: stillOwedOf(l), variantKey: computeVariantKey(l.item_group ?? null, (l.variants ?? null) as VariantAttrs | null),
  }]));
  const { freeCap, ownBatchesBySoItem } = classifyPoBatches({
    received: received.map((r) => ({
      poItemId: String(r.id), poNumber: poNoById.get(String(r.purchase_order_id))!, itemCode: r.item_code,
      soItemId: r.so_item_id ? String(r.so_item_id) : null, receivedQty: Number(r.received_qty ?? 0) + credit(String(r.id)),
      poVariantKey: computeVariantKey(r.item_group ?? null, (r.variants ?? null) as VariantAttrs | null),
    })).concat(credits.excess.filter((e) => poBatches.has(e.poNumber)).map((e, i) => ({
      poItemId: `adjustment-excess-${i}`, poNumber: e.poNumber, itemCode: e.itemCode, soItemId: null, receivedQty: e.qty, poVariantKey: e.variantKey,
    }))),
    sliceOwners: sliceSoByPoLine,
    owners,
    lots,
  });
  return { lots, freeCap, poBatches, ownBatchesBySoItem, poQtyBySoItem, poToArriveBySoItem, poNosBySoItem, migratedBySoItem };
}

export type MigratedReceiptRow = {
  soItemId: string; poNumber: string | null; poStatus: string | null; grnStatus: string | null;
  qtyAccepted: number | null; poVariantKey: string;
};

/** PURE. soItemId -> units its own PO lines received through a POSTED migrated
 *  GRN, on a PO that is not cancelled, raised for the variant the line still
 *  wants (ownPoVariantMismatch), and the first such PO number. */
export function migratedReceiptsOf(rows: readonly MigratedReceiptRow[], lineVariant: ReadonlyMap<string, string>): Map<string, { qty: number; poNumber: string }> {
  const out = new Map<string, { qty: number; poNumber: string }>();
  for (const r of rows) {
    if (String(r.grnStatus ?? '').toUpperCase() !== 'POSTED') continue;
    if (PO_NOT_SUPPLY.has(String(r.poStatus ?? '').toUpperCase())) continue;
    if (!lineVariant.has(r.soItemId) || ownPoVariantMismatch(r.poVariantKey, lineVariant.get(r.soItemId) ?? null)) continue;
    const q = Math.max(0, Number(r.qtyAccepted) || 0);
    if (q <= 0) continue;
    const cur = out.get(r.soItemId);
    out.set(r.soItemId, { qty: (cur?.qty ?? 0) + q, poNumber: cur?.poNumber ?? String(r.poNumber ?? '') });
  }
  return out;
}

async function loadMigratedReceipts(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  receivedDirect: readonly ReceivedDirectPoLine[],
  lineVariant: ReadonlyMap<string, string>,
): Promise<Map<string, { qty: number; poNumber: string }>> {
  if (receivedDirect.length === 0) return new Map();
  const byPoItem = new Map(receivedDirect.map((r) => [r.poItemId, r]));
  const { data, error } = await chunkIn<{ qty_accepted: number | null; purchase_order_item_id: string; grn: { status: string | null; migrated_no_stock: boolean | null } | null }>(
    [...byPoItem.keys()], (batch, from, to) => sb
      .from('grn_items')
      .select('qty_accepted, purchase_order_item_id, grn:grns!inner(status, migrated_no_stock)')
      .eq('company_id', companyId)
      .in('purchase_order_item_id', batch)
      .order('id').range(from, to));
  if (error) throw new Error(`hard-bound migrated GRN load failed: ${error.message}`);
  const rows: MigratedReceiptRow[] = [];
  for (const g of data ?? []) {
    const grn = Array.isArray(g.grn) ? g.grn[0] : g.grn;
    const po = byPoItem.get(String(g.purchase_order_item_id));
    if (!po || grn?.migrated_no_stock !== true) continue;
    rows.push({ soItemId: po.soItemId, poNumber: po.poNumber, poStatus: po.poStatus, grnStatus: grn.status, qtyAccepted: g.qty_accepted, poVariantKey: po.poVariantKey });
  }
  return migratedReceiptsOf(rows, lineVariant);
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
  companyId: number,
  soItemIds: readonly string[],
): Promise<Map<string, number>> {
  return (await loadLinkedPoLinks(sb, companyId, soItemIds, null)).qty;
}

export type LinkedPoRow = {
  soItemId: string; poNumber: string | null; status: string | null; qty: number | null; receivedQty: number | null;
  poVariantKey: string; sliceQty: number | null;
};
export type LinkedPoSupply = { qty: Map<string, number>; toArrive: Map<string, number>; poNos: Map<string, Set<string>> };

/** PURE. Per sales line, over its linked PO lines (`sliceQty` null) and
 *  allocation slices (`sliceQty` set): the units they hold (linkedPoUnits), the
 *  units still to arrive (linkedPoUnitsToArrive; a slice is capped at its own
 *  qty, so several slices of one part-received line may each count the whole
 *  remainder: the conservative side, the line waits), and their PO numbers.
 *  With `lineVariant`, a row raised for a variant its line no longer wants
 *  (ownPoVariantMismatch) is not the line's and counts nowhere. */
export function linkedPoSupply(rows: readonly LinkedPoRow[], lineVariant: ReadonlyMap<string, string> | null): LinkedPoSupply {
  const qty = new Map<string, number>();
  const toArrive = new Map<string, number>();
  const poNos = new Map<string, Set<string>>();
  for (const r of rows) {
    if (lineVariant && ownPoVariantMismatch(r.poVariantKey, lineVariant.get(r.soItemId) ?? null)) continue;
    const cap = r.sliceQty == null ? Infinity : Math.max(0, Number(r.sliceQty) || 0);
    const units = Math.min(cap, linkedPoUnits(r.status, r.qty, r.receivedQty));
    const arrive = Math.min(cap, linkedPoUnitsToArrive(r.status, r.qty, r.receivedQty));
    qty.set(r.soItemId, (qty.get(r.soItemId) ?? 0) + units);
    toArrive.set(r.soItemId, (toArrive.get(r.soItemId) ?? 0) + arrive);
    if (r.poNumber && units > 0) poNos.set(r.soItemId, (poNos.get(r.soItemId) ?? new Set<string>()).add(String(r.poNumber)));
  }
  return { qty, toArrive, poNos };
}

/** loadLinkedPoQty plus the units still to arrive and the PO numbers behind
 *  each line's units. `lineVariant` (id -> current variant key) drops PO lines
 *  raised for a variant the line no longer wants; null keeps every link. */
export async function loadLinkedPoLinks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  soItemIds: readonly string[],
  lineVariant: ReadonlyMap<string, string> | null,
): Promise<LinkedPoSupply> {
  return (await loadLinkedPoRows(sb, companyId, soItemIds, lineVariant, new Map())).supply;
}

type ReceivedDirectPoLine = { poItemId: string; soItemId: string; poNumber: string | null; poStatus: string | null; poVariantKey: string };

async function loadLinkedPoRows(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number,
  soItemIds: readonly string[],
  lineVariant: ReadonlyMap<string, string> | null,
  adjustmentReceived: ReadonlyMap<string, number>,
): Promise<{ supply: LinkedPoSupply; receivedDirect: ReceivedDirectPoLine[] }> {
  const want = new Set(soItemIds.filter(Boolean).map(String));
  if (want.size === 0) return { supply: { qty: new Map(), toArrive: new Map(), poNos: new Map() }, receivedDirect: [] };
  type PoRef = { qty: number | null; received_qty: number | null; item_group?: string | null; variants?: unknown; po: { status: string | null; po_number?: string | null } | null };
  const { data: direct, error } = await paginateAll<PoRef & { id: string; so_item_id: string }>((from, to) => sb
    .from('purchase_order_items').select('id, so_item_id, qty, received_qty, item_group, variants, po:purchase_orders!inner(status, po_number)')
    .eq('company_id', companyId)
    .not('so_item_id', 'is', null)
    .order('id').range(from, to));
  if (error) throw new Error(`hard-bound linked PO load failed: ${error.message}`);
  const { data: slices, error: sliceErr } = await paginateAll<{ qty: number; so_item_id: string | null; purchase_order_item_id: string; poi: PoRef | null }>((from, to) => sb
    .from('purchase_order_item_allocations')
    .select('qty, so_item_id, purchase_order_item_id, poi:purchase_order_items!inner(qty, received_qty, item_group, variants, po:purchase_orders!inner(status, po_number))')
    .eq('company_id', companyId)
    .order('id').range(from, to));
  if (sliceErr) throw new Error(`hard-bound PO slice load failed: ${sliceErr.message}`);
  const sliced = new Set((slices ?? []).map((r) => String(r.purchase_order_item_id)));
  const vkOf = (p: PoRef | null): string => computeVariantKey(p?.item_group ?? null, (p?.variants ?? null) as VariantAttrs | null);
  const rows: LinkedPoRow[] = [];
  const receivedDirect: ReceivedDirectPoLine[] = [];
  for (const r of direct ?? []) {
    if (sliced.has(String(r.id)) || !want.has(String(r.so_item_id))) continue;
    rows.push({ soItemId: String(r.so_item_id), poNumber: r.po?.po_number ?? null, status: r.po?.status ?? null, qty: r.qty, receivedQty: Number(r.received_qty ?? 0) + (adjustmentReceived.get(String(r.id)) ?? 0), poVariantKey: vkOf(r), sliceQty: null });
    if (Number(r.received_qty ?? 0) > 0) {
      receivedDirect.push({ poItemId: String(r.id), soItemId: String(r.so_item_id), poNumber: r.po?.po_number ?? null, poStatus: r.po?.status ?? null, poVariantKey: vkOf(r) });
    }
  }
  for (const r of slices ?? []) {
    if (!r.so_item_id || !want.has(String(r.so_item_id))) continue;
    rows.push({
      soItemId: String(r.so_item_id), poNumber: r.poi?.po?.po_number ?? null, status: r.poi?.po?.status ?? null,
      qty: r.poi?.qty ?? null, receivedQty: Number(r.poi?.received_qty ?? 0) + (adjustmentReceived.get(String(r.purchase_order_item_id)) ?? 0), poVariantKey: vkOf(r.poi), sliceQty: Number(r.qty),
    });
  }
  return { supply: linkedPoSupply(rows, lineVariant), receivedDirect };
}

/** PURE. The units one linked PO line holds for its sales line. */
export function linkedPoUnits(status: string | null, qty: number | null, receivedQty: number | null): number {
  const st = String(status ?? '').toUpperCase();
  if (!st || PO_NOT_SUPPLY.has(st)) return 0;
  const got = Math.max(0, Number(receivedQty ?? 0));
  return PO_FINISHED.has(st) ? got : Math.max(got, Math.max(0, Number(qty ?? 0)));
}

/** PURE. The units one linked PO line has still to deliver: ordered less
 *  received on an open PO, never below 0; nothing on a RECEIVED / CLOSED (not
 *  coming) or CANCELLED / DRAFT one. Owner 2026-12-02 (1A): only these, not
 *  received units, keep a line off free stock. */
export function linkedPoUnitsToArrive(status: string | null, qty: number | null, receivedQty: number | null): number {
  const st = String(status ?? '').toUpperCase();
  if (!st || PO_NOT_SUPPLY.has(st) || PO_FINISHED.has(st)) return 0;
  return Math.max(0, Number(qty ?? 0) - Math.max(0, Number(receivedQty ?? 0)));
}

export type BindingKind = { binding_kind: 'po' | 'stock' | null; binding_ref: string | null };

/** Which tier a READY / PARTIAL line stands on, for display (owner 2026-12-02):
 *  'po' = hard binding, lit by its own PO; 'stock' = soft binding, pooled stock.
 *  Derived from stored fields, the same way bindHardBoundBatches writes them:
 *  a company-1 hard-bound line carrying a batch that is not its own PO is
 *  soft-bound on that batch; with an own received PO it is hard-bound; with
 *  neither it stands on un-batched pooled goods. `hardBound` is
 *  isBoundLineForCompany: a 2990 dining line is read like a company-1 one
 *  (owner decision 2026-12-08), any other 2990 line is always 'stock'.
 *  Company-1 lines outside the hard-bound groups carry no label. */
export function bindingKindOf(line: {
  companyId: number | null;
  hardBound: boolean;
  stockStatus: string | null;
  allocatedBatchNo: string | null;
}, ownReceivedPos: readonly string[]): BindingKind {
  const none: BindingKind = { binding_kind: null, binding_ref: null };
  if (line.stockStatus !== 'READY' && line.stockStatus !== 'PARTIAL') return none;
  if (line.companyId == null) return none;
  if (!line.hardBound) {
    return line.companyId === HARD_BOUND_COMPANY_ID ? none : { binding_kind: 'stock', binding_ref: line.allocatedBatchNo };
  }
  const batch = line.allocatedBatchNo;
  if (batch && !ownReceivedPos.includes(batch)) return { binding_kind: 'stock', binding_ref: batch };
  if (ownReceivedPos.length > 0) return { binding_kind: 'po', binding_ref: batch ?? ownReceivedPos[0]! };
  return { binding_kind: 'stock', binding_ref: null };
}
