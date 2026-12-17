import { loadLotOrigins, type LotOrigin } from './stock-lot-origin';
import { loadShippedButOpenUnits, withoutShippedUnits } from './shipped-open-lots';
import { canonicalVariantKey } from '../shared';
import { computeMrp, mrpStockAssignment, type MrpResult, type MrpStockBind } from '../routes/mrp';
import { sofaSetKey } from '../shared/sofa-set-identity';
import { isHardBoundLine, isOwnPoOnlyLine } from './so-stock-allocation';
import { HARD_BOUND_COMPANY_ID } from './binding-mode';
import { distributeAssignedToLots } from './inventory-movements';
import { fillStockAgainstDemand, locationKindOf } from './procurement-period';
import { loadOpenDemand } from './open-demand';
import { freeCapLeft, loadHardBoundBatchInputs, spendFreeCap } from './hard-bound-batch-binding';
import { scopeToCompanyId } from './companyScope';
import { chunkIn, paginateAll } from './paginate-all';
import { pgrestInList } from './pgrest-in-list';
import type { LeadBuffers } from './lead-time';
import type { PlannerLot, ShortLine, SkuShortage, SofaSetShortage, SourceKind } from './mrp-transfer-plan';

export type TransferWarehouse = { id: string; code: string | null; name: string | null; type: string | null; kind: SourceKind | null };

export type SkuRowInfo = { description: string | null; variantLabel: string | null; category: string | null };

export type TransferContext = {
  mrp: MrpResult;
  warehouses: Map<string, TransferWarehouse>;
  skuShortages: SkuShortage[];
  sofaSets: SofaSetShortage[];
  rowInfo: Map<string, SkuRowInfo>;
  lots: PlannerLot[];
};

/** Transfer suggestions: both companies (owner 2026-12-03 for Houzs, 2026-12-17
 *  for 2990). An unresolved company sees none. */
export const transferSuggestionsEnabled = (companyId: number | null | undefined): boolean =>
  companyId != null;

export const skuShortageId = (warehouseId: string, itemCode: string, variantKey: string): string =>
  `sku|${warehouseId}|${itemCode}|${variantKey}`;
export const sofaShortageId = (warehouseId: string, soDocNo: string, itemCode: string): string =>
  `sofa|${warehouseId}|${sofaSetKey(soDocNo, itemCode)}`;

const hardBoundCategory = (category: string | null, itemCode: string): boolean =>
  isHardBoundLine((category ?? '').toLowerCase(), itemCode);

const sourceKindOf = (type: string | null): SourceKind | null => {
  const k = locationKindOf(type);
  return k === 'warehouse' ? 'warehouse' : k === 'display' ? 'display' : null;
};

/** The short rows of one MRP run. `includeUndated` follows the page: an
 *  undated line is not ordered yet, so it is not moved either. */
export function shortagesFromMrp(mrp: MrpResult, includeUndated: boolean): { skus: SkuShortage[]; sofa: SofaSetShortage[]; rowInfo: Map<string, SkuRowInfo> } {
  const keep = (date: string | null): boolean => includeUndated || date !== null;
  const skus: SkuShortage[] = [];
  const rowInfo = new Map<string, SkuRowInfo>();
  for (const s of mrp.skus) {
    if (!s.warehouseId || (s.category ?? '').toUpperCase() === 'SOFA' || s.shortage <= 0) continue;
    /* Dining is never moved in either company: a Houzs or new 2990 dining line
       is own-PO only, and an older 2990 dining order never had transfers. */
    if (isOwnPoOnlyLine(HARD_BOUND_COMPANY_ID, s.category)) continue;
    const lines: ShortLine[] = s.lines
      .filter((l) => l.shortageQty > 0 && keep(l.deliveryDate))
      .map((l) => ({ soItemId: l.soItemId, soDocNo: l.soDocNo, deliveryDate: l.deliveryDate, shortageQty: l.shortageQty }));
    if (lines.length === 0) continue;
    const id = skuShortageId(s.warehouseId, s.itemCode, s.variantKey);
    skus.push({ id, warehouseId: s.warehouseId, itemCode: s.itemCode, variantKey: s.variantKey, hardBound: hardBoundCategory(s.category, s.itemCode), lines });
    rowInfo.set(id, { description: s.description, variantLabel: s.variantLabel, category: s.category });
  }
  const sets = new Map<string, MrpResult['sofaSets']>();
  for (const s of mrp.sofaSets) {
    if (!s.warehouseId) continue;
    const id = sofaShortageId(s.warehouseId, s.soDocNo, s.itemCode);
    sets.set(id, [...(sets.get(id) ?? []), s]);
  }
  const sofa: SofaSetShortage[] = [];
  for (const [id, lines] of sets) {
    const first = lines[0]!;
    if (!lines.some((l) => l.shortageQty > 0) || !keep(first.deliveryDate)) continue;
    const anchor = lines.find((l) => l.batchNo && (l.stockQty > 0 || l.poNumber))?.batchNo ?? null;
    sofa.push({
      id, warehouseId: first.warehouseId!, soDocNo: first.soDocNo, deliveryDate: first.deliveryDate, anchorBatch: anchor,
      modules: lines.filter((l) => l.shortageQty > 0).map((l) => ({ soItemId: l.soItemId, itemCode: l.itemCode, variantKey: l.variantKey, shortageQty: l.shortageQty })),
    });
    rowInfo.set(id, { description: first.description, variantLabel: first.variantLabel, category: 'SOFA' });
  }
  return { skus, sofa, rowInfo };
}

type LotRow = {
  id: string; warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string | null; qty_remaining: number | null; received_at: string | null;
  source_doc_type?: string | null; source_doc_no?: string | null;
};

/** Everything the planner needs, for the active company. Throws on a failed read: a
 *  silent empty read would suggest nothing, or worse, suggest stock that is
 *  spoken for. */
export async function loadTransferContext(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client computeMrp takes
  sb: any,
  companyId: number,
  leadBuffers: LeadBuffers,
  includeUndated: boolean,
): Promise<TransferContext> {
  const scoped = <Q>(q: Q): Q => scopeToCompanyId(q, companyId);
  const mrp = await computeMrp(sb, { catFilter: null, whFilter: null, includeUndated: true, companyId, leadBuffers, withStockBinds: true });
  const { skus, sofa, rowInfo } = shortagesFromMrp(mrp, includeUndated);

  const { data: whRows, error: whErr } = await paginateAll<{ id: string; code: string | null; name: string | null; type: string | null; is_active: boolean | null }>(
    (from, to) => scoped(sb.from('warehouses').select('id, code, name, type, is_active')).order('id').range(from, to));
  if (whErr) throw new Error(`transfer warehouses read failed: ${whErr.message}`);
  const warehouses = new Map<string, TransferWarehouse>();
  for (const w of whRows ?? []) {
    warehouses.set(String(w.id), { id: String(w.id), code: w.code, name: w.name, type: w.type, kind: w.is_active === false ? null : sourceKindOf(w.type) });
  }

  const codes = [...new Set([...skus.map((s) => s.itemCode), ...sofa.flatMap((s) => s.modules.map((m) => m.itemCode))])];
  if (codes.length === 0) return { mrp, warehouses, skuShortages: skus, sofaSets: sofa, rowInfo, lots: [] };

  const { data: openLotRows, error: lotErr } = await chunkIn<LotRow>(codes, (batch, from, to) => scoped(sb
    .from('v_inventory_lots_open')
    .select('id, warehouse_id, item_code, variant_key, batch_no, qty_remaining, received_at, source_doc_type, source_doc_no')
    .gt('qty_remaining', 0))
    .filter('item_code', 'in', pgrestInList(batch))
    .order('id')
    .range(from, to));
  if (lotErr) throw new Error(`transfer lots read failed: ${lotErr.message}`);
  const gone = await loadShippedButOpenUnits(sb, scoped, companyId, openLotRows.map((l) => ({
    id: l.id, warehouse_id: l.warehouse_id, item_code: l.item_code, batch_no: l.batch_no, qty_remaining: Number(l.qty_remaining ?? 0), received_at: l.received_at,
  })));
  const lotRows = withoutShippedUnits(openLotRows, gone);

  const hardCodes = new Set<string>([
    ...skus.filter((s) => s.hardBound).map((s) => s.itemCode),
    ...sofa.flatMap((s) => s.modules.map((m) => m.itemCode)),
  ]);
  const od = await loadOpenDemand(sb, companyId, scoped, (code) => codes.includes(code));
  if (!od.ok) throw new Error(`transfer open demand read failed (${od.what}): ${od.error.message}`);
  const hb = hardCodes.size > 0 ? await loadHardBoundBatchInputs(sb, companyId, [...hardCodes], () => true, new Map()) : null;
  const origins = await loadLotOrigins(sb, companyId, lotRows.map((l) => ({
    id: l.id, item_code: l.item_code, variant_key: l.variant_key, batch_no: l.batch_no,
    source_doc_type: l.source_doc_type ?? null, source_doc_id: null, source_doc_no: l.source_doc_no ?? null,
  })));

  return { mrp, warehouses, skuShortages: skus, sofaSets: sofa, rowInfo, lots: buildPlannerLots({
    mrp, lots: lotRows, warehouses, hardCodes, demand: od.demand, stockBinds: stockBindsByLine(mrp), freeCap: hb?.freeCap ?? new Map(), poBatches: hb?.poBatches ?? new Set(),
    nowMs: Date.now(), origins,
  }) };
}

/** PURE. Each open lot's spare units: on hand less MRP's local claim, dead /
 *  buffer split by the dead-stock rule, PO batches capped by their free cap.
 *  Only lots in a source location are returned. */
export function buildPlannerLots(input: {
  mrp: Pick<MrpResult, 'skus' | 'sofaSets'>;
  lots: readonly LotRow[];
  warehouses: ReadonlyMap<string, TransferWarehouse>;
  hardCodes: ReadonlySet<string>;
  demand: Parameters<typeof fillStockAgainstDemand>[1];
  freeCap: ReadonlyMap<string, number>;
  poBatches: ReadonlySet<string>;
  stockBinds: ReadonlyMap<string, MrpStockBind>;
  nowMs: number;
  origins?: ReadonlyMap<string, LotOrigin>;
}): PlannerLot[] {
  const { hardCodes, warehouses } = input;
  const keyOf = (wh: string | null, code: string, vk: string): string =>
    `${wh ?? ''}|${code}|${hardCodes.has(code) ? canonicalVariantKey(vk) : vk}`;
  const assigned = new Map<string, number>();
  for (const a of mrpStockAssignment(input.mrp as MrpResult).values()) {
    const k = keyOf(a.warehouseId, a.itemCode, a.variantKey);
    assigned.set(k, (assigned.get(k) ?? 0) + a.assigned);
  }
  const sorted = [...input.lots].sort((a, b) => String(a.received_at ?? '').localeCompare(String(b.received_at ?? '')) || a.id.localeCompare(b.id));
  const byBucket = new Map<string, LotRow[]>();
  for (const l of sorted) {
    const k = keyOf(l.warehouse_id, l.item_code, l.variant_key ?? '');
    byBucket.set(k, [...(byBucket.get(k) ?? []), l]);
  }
  const boundByBatch = boundUnitsByBatch(input.mrp, input.stockBinds, hardCodes, keyOf);
  const claim = new Map<string, number>();
  for (const [k, bucketLots] of byBucket) {
    let reserved = 0;
    for (const l of bucketLots) {
      if (!l.batch_no) continue;
      const bk = `${k}#${l.batch_no}`;
      const want = boundByBatch.get(bk) ?? 0;
      const take = Math.min(want, Number(l.qty_remaining ?? 0));
      if (take <= 0) continue;
      claim.set(l.id, take);
      boundByBatch.set(bk, want - take);
      reserved += take;
    }
    const rest = Math.max(0, (assigned.get(k) ?? 0) - reserved);
    const splits = distributeAssignedToLots(bucketLots.map((l) => Number(l.qty_remaining ?? 0) - (claim.get(l.id) ?? 0)), rest, []);
    bucketLots.forEach((l, i) => claim.set(l.id, (claim.get(l.id) ?? 0) + (splits[i]?.assignedQty ?? 0)));
  }
  const olderBatchedLot = unbatchedBehindBatched(sorted);
  const rows = sorted.map((l) => ({
    lot: l, itemCode: l.item_code, variantKey: l.variant_key ?? '', qty: Number(l.qty_remaining ?? 0),
    kind: locationKindOf(warehouses.get(l.warehouse_id)?.type ?? null),
    receivedMs: l.received_at ? Date.parse(String(l.received_at)) : NaN,
  }));
  const fill = fillStockAgainstDemand(rows, input.demand, (x) => (Number.isFinite(x.receivedMs) ? Math.round((input.nowMs - x.receivedMs) / 86400000) : null));
  const cap = new Map(input.freeCap);
  const out: PlannerLot[] = [];
  for (const r of rows) {
    const l = r.lot;
    const wh = warehouses.get(l.warehouse_id);
    const kind = wh?.kind ?? null;
    const neededThere = claim.get(l.id) ?? 0;
    let free = Math.max(0, r.qty - neededThere);
    if (hardCodes.has(l.item_code) && !l.batch_no && olderBatchedLot.has(l.id)) free = 0;
    if (hardCodes.has(l.item_code) && l.batch_no && input.poBatches.has(l.batch_no)) {
      free = Math.min(free, freeCapLeft(cap, l.batch_no, l.item_code, r.variantKey));
      if (free > 0) spendFreeCap(cap, l.batch_no, l.item_code, r.variantKey, free);
    }
    if (kind === null) continue;
    const f = fill.get(r) ?? { needed: 0, buffer: 0, dead: 0 };
    out.push({
      lotId: l.id, warehouseId: l.warehouse_id, kind, itemCode: l.item_code, variantKey: r.variantKey,
      batchNo: l.batch_no || null, sourceDocType: l.source_doc_type ?? null, sourceDocNo: l.source_doc_no ?? null, origin: input.origins?.get(l.id) ?? null, onHand: r.qty, neededThere, free,
      deadFree: Math.min(f.dead, free), bufferFree: Math.min(f.buffer, Math.max(0, free - Math.min(f.dead, free))),
      receivedAt: String(l.received_at ?? ''),
    });
  }
  return out;
}

/** The SO lines' own binding results, by SO line id. */
export function stockBindsByLine(mrp: Pick<MrpResult, 'stockBinds'>): Map<string, MrpStockBind> {
  return new Map((mrp.stockBinds ?? []).map((b) => [b.soItemId, b]));
}

/** PURE. For hard-bound codes: the on-hand units each location's own lines are
 *  bound to, per (bucket, batch). A source keeps those exact batches; only the
 *  rest of its claim is spread oldest first. */
export function boundUnitsByBatch(
  mrp: Pick<MrpResult, 'skus' | 'sofaSets'>,
  binds: ReadonlyMap<string, MrpStockBind>,
  hardCodes: ReadonlySet<string>,
  keyOf: (wh: string | null, code: string, vk: string) => string,
): Map<string, number> {
  const out = new Map<string, number>();
  const add = (soItemId: string, wh: string | null, code: string, vk: string): void => {
    if (!hardCodes.has(code)) return;
    const b = binds.get(soItemId);
    if (!b?.batchNo || !(b.qtyReady > 0)) return;
    const k = `${keyOf(wh, code, vk)}#${b.batchNo}`;
    out.set(k, (out.get(k) ?? 0) + b.qtyReady);
  };
  for (const sku of mrp.skus) for (const l of sku.lines) add(l.soItemId, sku.warehouseId, sku.itemCode, sku.variantKey);
  for (const s of mrp.sofaSets) add(s.soItemId, s.warehouseId, s.itemCode, s.variantKey);
  return out;
}

/** PURE. Unbatched lots with an older batched lot in the same exact stock
 *  bucket: an unbatched transfer OUT drains FIFO, so it would reach the batched
 *  lot first. */
export function unbatchedBehindBatched(sortedOldestFirst: readonly LotRow[]): Set<string> {
  const seenBatched = new Set<string>();
  const out = new Set<string>();
  for (const l of sortedOldestFirst) {
    const k = `${l.warehouse_id}|${l.item_code}|${l.variant_key ?? ''}`;
    if (l.batch_no) seenBatched.add(k);
    else if (seenBatched.has(k)) out.add(l.id);
  }
  return out;
}
