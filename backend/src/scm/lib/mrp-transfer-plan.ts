// ----------------------------------------------------------------------------
// mrp-transfer-plan — MRP suggests a stock transfer instead of a PO (owner
// 2026-12-03, company 1 = Houzs only). PURE: the loader
// (lib/mrp-transfer-load.ts) hands it the short rows and the open lots with
// what each lot can spare; this decides which lots move where.
//
// Rules (owner decisions 2026-12-03):
//   · same item code and the SAME variant only. A pooled row matches the lot's
//     variant key exactly (MRP's company-1 bucket key is the exact string, so a
//     respelled key would land in a bucket the row never reads). A hard-bound
//     row (bedframe, sofa, Sofa Accessory, dining, (SP) mattress) matches the
//     binder's way: canonical key equal and non-blank. A different special
//     request is a different key either way.
//   · a lot can spare its free units only: on hand less what MRP already gave
//     that location's own orders (the loader computes `free`).
//   · preference: warehouse dead stock (oldest first), then warehouse buffer,
//     then other free warehouse stock, then display / showroom pieces
//     (suggested, labelled "check condition").
//   · a sofa set comes from ONE batch. A set already standing on a batch
//     (stock at the destination or a PO) is completed only from that batch;
//     otherwise the whole set moves from one batch. Never a partial set and
//     never mixed batches; un-batched lots and adjustment / stock-take numbers
//     (provesNoDyeLot) never cover a set.
// Shortages are served earliest delivery first; each draws down the lots it
// takes, so two rows never get the same units.
// ----------------------------------------------------------------------------

import type { LotOrigin } from './stock-lot-origin';
import { canonicalVariantKey } from '../shared';
import { isBlankVariantKey } from './hard-bound-batch-binding';
import { provesNoDyeLot } from './houzs-sofa-set-binding';

export type SourceKind = 'warehouse' | 'display';
export type LotStatus = 'dead' | 'buffer' | 'free';

/** One open lot in a location that may send stock. `free` and its dead /
 *  buffer parts are what it can spare; the planner draws them down. */
export type PlannerLot = {
  lotId: string;
  warehouseId: string;
  kind: SourceKind;
  itemCode: string;
  variantKey: string;
  batchNo: string | null;
  sourceDocType: string | null;
  sourceDocNo: string | null;
  origin?: LotOrigin | null;
  onHand: number;
  neededThere: number;
  free: number;
  deadFree: number;
  bufferFree: number;
  receivedAt: string;
};

export type ShortLine = { soItemId: string; soDocNo: string; deliveryDate: string | null; shortageQty: number };

export type SkuShortage = {
  id: string;
  warehouseId: string;
  itemCode: string;
  variantKey: string;
  hardBound: boolean;
  lines: ShortLine[];
};

export type SofaModuleShortage = { soItemId: string; itemCode: string; variantKey: string; shortageQty: number };

export type SofaSetShortage = {
  id: string;
  warehouseId: string;
  soDocNo: string;
  deliveryDate: string | null;
  anchorBatch: string | null;
  modules: SofaModuleShortage[];
};

export type LotTake = { lotId: string; warehouseId: string; itemCode: string; variantKey: string; batchNo: string | null; status: LotStatus; qty: number };

export type SourceSummary = {
  warehouseId: string;
  kind: SourceKind;
  onHand: number;
  neededThere: number;
  free: number;
  dead: number;
  buffer: number;
  suggestedQty: number;
};

/** `freeBefore`: each candidate lot's free units when this row was planned
 *  (earlier rows may have drawn some down). */
export type SkuPlan = { shortage: SkuShortage; shortageQty: number; sources: SourceSummary[]; takes: LotTake[]; suggestedQty: number; freeBefore: Map<string, number> };

export type SofaPlanResult =
  | { ok: true; set: SofaSetShortage; batchNo: string; takes: LotTake[]; takesByModule: Map<string, LotTake[]> }
  | { ok: false; set: SofaSetShortage; reason: string };

const STATUS_RANK: Record<LotStatus, number> = { dead: 0, buffer: 1, free: 2 };

export const shortageOf = (lines: readonly ShortLine[]): number =>
  lines.reduce((s, l) => s + Math.max(0, Math.floor(l.shortageQty)), 0);

/** Same goods as the row asks for (see header). */
export function variantMatches(rowKey: string, lotKey: string, hardBound: boolean): boolean {
  if (!hardBound) return rowKey === lotKey;
  if (isBlankVariantKey(rowKey) || isBlankVariantKey(lotKey)) return false;
  return canonicalVariantKey(rowKey) === canonicalVariantKey(lotKey);
}

type Slice = { lot: PlannerLot; status: LotStatus; qty: number };

function slicesOf(lot: PlannerLot): Slice[] {
  const dead = Math.min(lot.deadFree, lot.free);
  const buffer = Math.min(lot.bufferFree, lot.free - dead);
  const rest = lot.free - dead - buffer;
  return [
    { lot, status: 'dead' as const, qty: dead },
    { lot, status: 'buffer' as const, qty: buffer },
    { lot, status: 'free' as const, qty: rest },
  ].filter((s) => s.qty > 0);
}

/** Preference order: warehouse before display, then dead, buffer, free, then
 *  oldest received, then lot id (stable). */
export function compareSlices(a: Pick<Slice, 'lot' | 'status'>, b: Pick<Slice, 'lot' | 'status'>): number {
  const ka = a.lot.kind === 'warehouse' ? 0 : 1;
  const kb = b.lot.kind === 'warehouse' ? 0 : 1;
  if (ka !== kb) return ka - kb;
  if (a.status !== b.status) return STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (a.lot.receivedAt !== b.lot.receivedAt) return a.lot.receivedAt < b.lot.receivedAt ? -1 : 1;
  return a.lot.lotId.localeCompare(b.lot.lotId);
}

/** Draw `qty` from `lots` in preference order; mutates the lots. */
export function takeFromLots(lots: readonly PlannerLot[], qty: number): LotTake[] {
  const slices = lots.flatMap(slicesOf).sort(compareSlices);
  const takes: LotTake[] = [];
  let left = Math.max(0, Math.floor(qty));
  for (const s of slices) {
    if (left <= 0) break;
    const n = Math.min(left, s.qty);
    if (n <= 0) continue;
    const lot = s.lot;
    lot.free -= n;
    if (s.status === 'dead') lot.deadFree -= n;
    if (s.status === 'buffer') lot.bufferFree -= n;
    left -= n;
    const prev = takes.find((t) => t.lotId === lot.lotId && t.status === s.status);
    if (prev) prev.qty += n;
    else takes.push({ lotId: lot.lotId, warehouseId: lot.warehouseId, itemCode: lot.itemCode, variantKey: lot.variantKey, batchNo: lot.batchNo, status: s.status, qty: n });
  }
  return takes;
}

const freeOf = (lots: readonly PlannerLot[]): number => lots.reduce((s, l) => s + Math.max(0, l.free), 0);

/** The lots that can feed a row, in other locations. */
export function lotsForRow(lots: readonly PlannerLot[], row: Pick<SkuShortage, 'warehouseId' | 'itemCode' | 'variantKey' | 'hardBound'>): PlannerLot[] {
  return lots.filter((l) => l.warehouseId !== row.warehouseId && l.itemCode === row.itemCode
    && variantMatches(row.variantKey, l.variantKey, row.hardBound));
}

function summarise(lots: readonly PlannerLot[], takes: readonly LotTake[]): SourceSummary[] {
  const by = new Map<string, SourceSummary>();
  for (const l of lots) {
    const s = by.get(l.warehouseId) ?? { warehouseId: l.warehouseId, kind: l.kind, onHand: 0, neededThere: 0, free: 0, dead: 0, buffer: 0, suggestedQty: 0 };
    s.onHand += l.onHand;
    s.neededThere += l.neededThere;
    by.set(l.warehouseId, s);
  }
  for (const t of takes) {
    const s = by.get(t.warehouseId);
    if (s) s.suggestedQty += t.qty;
  }
  return [...by.values()];
}

function spareByWarehouse(lots: readonly PlannerLot[]): Map<string, { free: number; dead: number; buffer: number }> {
  const out = new Map<string, { free: number; dead: number; buffer: number }>();
  for (const l of lots) {
    const s = out.get(l.warehouseId) ?? { free: 0, dead: 0, buffer: 0 };
    const dead = Math.min(l.deadFree, l.free);
    s.free += l.free;
    s.dead += dead;
    s.buffer += Math.min(l.bufferFree, l.free - dead);
    out.set(l.warehouseId, s);
  }
  return out;
}

/** Suggest moves for the pooled / hard-bound non-sofa rows. Mutates `lots`. */
export function planSkuTransfers(shortages: readonly SkuShortage[], lots: PlannerLot[]): SkuPlan[] {
  const order = [...shortages].sort((a, b) => {
    const da = earliest(a.lines);
    const db = earliest(b.lines);
    if (da !== db) return da === null ? 1 : db === null ? -1 : da < db ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
  const out: SkuPlan[] = [];
  for (const row of order) {
    const need = shortageOf(row.lines);
    if (need <= 0) continue;
    const cand = lotsForRow(lots, row);
    if (cand.length === 0) continue;
    const spare = spareByWarehouse(cand);
    const freeBefore = new Map(cand.map((l) => [l.lotId, l.free]));
    const takes = takeFromLots(cand, Math.min(need, freeOf(cand)));
    const sources = summarise(cand, takes).map((s) => ({ ...s, ...(spare.get(s.warehouseId) ?? { free: 0, dead: 0, buffer: 0 }) }));
    out.push({ shortage: row, shortageQty: need, sources, takes, suggestedQty: takes.reduce((s, t) => s + t.qty, 0), freeBefore });
  }
  return out;
}

const earliest = (lines: readonly ShortLine[]): string | null =>
  lines.reduce<string | null>((m, l) => (l.deliveryDate !== null && (m === null || l.deliveryDate < m) ? l.deliveryDate : m), null);

function batchCovers(set: SofaSetShortage, lots: readonly PlannerLot[], batch: string): Map<string, PlannerLot[]> | null {
  const out = new Map<string, PlannerLot[]>();
  const used = new Map<string, number>();
  for (const m of set.modules) {
    const cand = lots.filter((l) => l.batchNo === batch && l.warehouseId !== set.warehouseId && l.itemCode === m.itemCode
      && variantMatches(m.variantKey, l.variantKey, true));
    const k = `${m.itemCode}|${canonicalVariantKey(m.variantKey)}`;
    const avail = freeOf(cand) - (used.get(k) ?? 0);
    if (avail < m.shortageQty) return null;
    used.set(k, (used.get(k) ?? 0) + m.shortageQty);
    out.set(m.soItemId, cand);
  }
  return out;
}

function batchRank(set: SofaSetShortage, perModule: Map<string, PlannerLot[]>): { tier: number; oldest: string; sources: number } {
  let tier = 0;
  let oldest = '9999';
  const whs = new Set<string>();
  for (const m of set.modules) {
    const lots = perModule.get(m.soItemId) ?? [];
    const slices = lots.flatMap(slicesOf).sort(compareSlices);
    let left = m.shortageQty;
    for (const s of slices) {
      if (left <= 0) break;
      left -= s.qty;
      tier = Math.max(tier, (s.lot.kind === 'warehouse' ? 0 : 3) + STATUS_RANK[s.status]);
      whs.add(s.lot.warehouseId);
      if (s.lot.receivedAt < oldest) oldest = s.lot.receivedAt;
    }
  }
  return { tier, oldest, sources: whs.size };
}

/** One sofa set: the single batch that completes it, or why none does.
 *  Mutates `lots` only when it finds one. */
export function planSofaSet(set: SofaSetShortage, lots: PlannerLot[], requiredBatch: string | null = null): SofaPlanResult {
  const modules = set.modules.filter((m) => m.shortageQty > 0);
  if (modules.length === 0) return { ok: false, set, reason: 'Nothing short' };
  const s = { ...set, modules };
  if (set.anchorBatch !== null && provesNoDyeLot(set.anchorBatch)) {
    return { ok: false, set, reason: `The set stands on ${set.anchorBatch}, which proves no dye lot` };
  }
  const want = set.anchorBatch ?? requiredBatch;
  if (set.anchorBatch !== null && requiredBatch !== null && requiredBatch !== set.anchorBatch) {
    return { ok: false, set, reason: `The set stands on batch ${set.anchorBatch}, not ${requiredBatch}` };
  }
  const codes = new Set(modules.map((m) => m.itemCode));
  const batches = want !== null
    ? [want]
    : [...new Set(lots.filter((l) => codes.has(l.itemCode) && l.batchNo !== null && l.free > 0).map((l) => l.batchNo as string))]
      .filter((b) => !provesNoDyeLot(b));
  const fits = batches
    .map((b) => ({ b, per: batchCovers(s, lots, b) }))
    .filter((x): x is { b: string; per: Map<string, PlannerLot[]> } => x.per !== null)
    .map((x) => ({ ...x, rank: batchRank(s, x.per) }))
    .sort((x, y) => x.rank.tier - y.rank.tier || x.rank.sources - y.rank.sources
      || (x.rank.oldest < y.rank.oldest ? -1 : x.rank.oldest > y.rank.oldest ? 1 : x.b.localeCompare(y.b)));
  const best = fits.at(0);
  if (!best) {
    return {
      ok: false, set,
      reason: want !== null ? `Batch ${want} elsewhere cannot complete the set` : 'No single batch elsewhere holds the whole set',
    };
  }
  const takesByModule = new Map(modules.map((m) => [m.soItemId, takeFromLots(best.per.get(m.soItemId) ?? [], m.shortageQty)]));
  return { ok: true, set, batchNo: best.b, takes: [...takesByModule.values()].flat(), takesByModule };
}

/** Every short sofa set, earliest delivery first. Mutates `lots`. */
export function planSofaTransfers(sets: readonly SofaSetShortage[], lots: PlannerLot[]): SofaPlanResult[] {
  return [...sets]
    .sort((a, b) => (a.deliveryDate === b.deliveryDate ? a.id.localeCompare(b.id)
      : a.deliveryDate === null ? 1 : b.deliveryDate === null ? -1 : a.deliveryDate < b.deliveryDate ? -1 : 1))
    .map((set) => planSofaSet(set, lots));
}

/** A transfer line: one item, variant and batch on one route. */
export type TransferLine = { fromWarehouseId: string; toWarehouseId: string; itemCode: string; variantKey: string; batchNo: string | null; qty: number };

/** Merge takes into transfer lines, one per (route, item, variant, batch). */
export function linesFromTakes(toWarehouseId: string, takes: readonly LotTake[]): TransferLine[] {
  const by = new Map<string, TransferLine>();
  for (const t of takes) {
    const k = `${t.warehouseId}|${t.itemCode}|${t.variantKey}|${t.batchNo ?? ''}`;
    const cur = by.get(k);
    if (cur) cur.qty += t.qty;
    else by.set(k, { fromWarehouseId: t.warehouseId, toWarehouseId, itemCode: t.itemCode, variantKey: t.variantKey, batchNo: t.batchNo, qty: t.qty });
  }
  return [...by.values()];
}

export const cloneLots = (lots: readonly PlannerLot[]): PlannerLot[] => lots.map((l) => ({ ...l }));
