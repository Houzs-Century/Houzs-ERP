
/* eslint-disable @typescript-eslint/no-explicit-any */
import { pgrestIn } from './pgrest-in-list';
import { chunkIn } from './paginate-all';
import { canonicalVariantKey } from '../shared';
import { RACK_REASONS } from './doc-rack-sync';

const DOC_PLACED_NOTES = new Set<string>([
  RACK_REASONS.adjustment.placed, RACK_REASONS.transferIn.placed, RACK_REASONS.deliveryReturn.placed,
  RACK_REASONS.transferOut.back, RACK_REASONS.adjustmentOut.back,
]);

/** A rack row holding goods that came in without a GRN. `placedOn` then `id`
 *  order placements oldest first. */
export type HeldPlacement = { id: string; rack: string; variantKey: string; byDocument: boolean; placedOn: string };

export type DoLineRacks = {
  byPo: Map<string, string[]>;
  byPlacement: Map<string, string[]>;
  labelById: Map<string, string>;
  holding: Map<string, HeldPlacement[]>;
};

const placementKey = (warehouseId: string, itemCode: string, doc: { docNo: string | null; docId: string | null }): string =>
  doc.docId ? `${warehouseId}::${itemCode}::id:${doc.docId}` : `${warehouseId}::${itemCode}::no:${doc.docNo ?? ''}`;

async function readIn<T>(
  sb: any, table: string, cols: string, column: string, values: string[],
): Promise<T[]> {
  const { data, error, truncated } = await chunkIn<T>(values, (part, from, to) =>
    pgrestIn(sb.from(table).select(cols), column, part).order('id').range(from, to));
  if (error) throw error;
  if (truncated) throw new Error(`${table}: too many rows to read in full`);
  return data;
}

export async function resolveDoLineRacks(
  sb: any,
  rawItems: Array<{ id: string } & Record<string, unknown>>,
  lineWh: Map<string, string | null>,
): Promise<DoLineRacks> {
  const byPo = new Map<string, string[]>();
  const byPlacement = new Map<string, string[]>();
  const labelById = new Map<string, string>();
  const holding = new Map<string, HeldPlacement[]>();
  try {
    const whIds = new Set<string>();
    const codes = new Set<string>();
    for (const it of rawItems) {
      const wid = lineWh.get(it.id) ?? null;
      const code = (it.item_code as string | null) ?? null;
      if (!wid || !code) continue;
      whIds.add(wid);
      codes.add(code);
    }
    if (whIds.size === 0) return { byPo, byPlacement, labelById, holding };

    const racks = await readIn<{ id: string; rack: string | null; warehouse_id: string | null }>(
      sb, 'warehouse_racks', 'id, rack, warehouse_id', 'warehouse_id', [...whIds]);
    const whByRack = new Map<string, string>();
    for (const r of racks) {
      if (!r.rack || !r.warehouse_id) continue;
      labelById.set(r.id, r.rack);
      whByRack.set(r.id, r.warehouse_id);
    }
    if (labelById.size === 0 || codes.size === 0) return { byPo, byPlacement, labelById, holding };

    const onRacks = (await readIn<{ id: string | null; rack_id: string; item_code: string; variant_key: string | null; source_grn_id: string | null; source_doc_no: string | null; notes: string | null; stocked_in_date: string | null }>(
      sb, 'warehouse_rack_items', 'id, rack_id, item_code, variant_key, source_grn_id, source_doc_no, notes, stocked_in_date', 'item_code', [...codes],
    )).filter((p) => whByRack.has(p.rack_id));
    const placedSets = new Map<string, Set<string>>();
    for (const p of onRacks) {
      const keys = [p.source_doc_no ? placementKey(whByRack.get(p.rack_id) as string, p.item_code, { docNo: p.source_doc_no, docId: null }) : null,
        p.source_grn_id ? placementKey(whByRack.get(p.rack_id) as string, p.item_code, { docNo: null, docId: p.source_grn_id }) : null];
      for (const k of keys) if (k) (placedSets.get(k) ?? placedSets.set(k, new Set()).get(k)!).add(labelById.get(p.rack_id) as string);
    }
    for (const [k, set] of placedSets) byPlacement.set(k, [...set].sort());
    for (const p of onRacks.filter((x) => !x.source_grn_id)) {
      const k = `${whByRack.get(p.rack_id)}::${p.item_code}`;
      (holding.get(k) ?? holding.set(k, []).get(k)!).push({
        id: String(p.id ?? ''), rack: labelById.get(p.rack_id) as string, variantKey: canonicalVariantKey(p.variant_key),
        byDocument: DOC_PLACED_NOTES.has(p.notes ?? ''), placedOn: String(p.stocked_in_date ?? ''),
      });
    }
    const placements = onRacks.filter((p) => p.source_grn_id);
    if (placements.length === 0) return { byPo, byPlacement, labelById, holding };

    const grnIds = [...new Set(placements.map((p) => p.source_grn_id as string))];
    const [grnLines, grnHeads] = await Promise.all([
      readIn<{ grn_id: string; item_code: string | null; rack_id: string | null; purchase_order_item_id: string | null }>(
        sb, 'grn_items', 'grn_id, item_code, rack_id, purchase_order_item_id', 'grn_id', grnIds),
      readIn<{ id: string; purchase_order_id: string | null }>(sb, 'grns', 'id, purchase_order_id', 'id', grnIds),
    ]);
    const poItemIds = [...new Set(grnLines.map((g) => g.purchase_order_item_id).filter((x): x is string => !!x))];
    const poItems = poItemIds.length > 0
      ? await readIn<{ id: string; purchase_order_id: string | null }>(
        sb, 'purchase_order_items', 'id, purchase_order_id', 'id', poItemIds)
      : [];
    const poIdByPoItem = new Map(poItems.map((p) => [p.id, p.purchase_order_id]));
    const headPoByGrn = new Map(grnHeads.map((g) => [g.id, g.purchase_order_id]));

    const poIdsByPlacement = new Map<string, Set<string>>();
    for (const g of grnLines) {
      const poId = (g.purchase_order_item_id ? poIdByPoItem.get(g.purchase_order_item_id) : null)
        ?? headPoByGrn.get(g.grn_id) ?? null;
      if (!poId || !g.rack_id || !g.item_code) continue;
      const k = `${g.grn_id}::${g.item_code}::${g.rack_id}`;
      const set = poIdsByPlacement.get(k) ?? new Set<string>();
      set.add(poId);
      poIdsByPlacement.set(k, set);
    }
    const allPoIds = [...new Set([...poIdsByPlacement.values()].flatMap((s) => [...s]))];
    const pos = allPoIds.length > 0
      ? await readIn<{ id: string; po_number: string | null }>(sb, 'purchase_orders', 'id, po_number', 'id', allPoIds)
      : [];
    const poNoById = new Map(pos.map((p) => [p.id, p.po_number]));

    const sets = new Map<string, Set<string>>();
    for (const p of placements) {
      const poIds = poIdsByPlacement.get(`${p.source_grn_id}::${p.item_code}::${p.rack_id}`);
      if (!poIds) continue;
      for (const poId of poIds) {
        const poNo = poNoById.get(poId);
        if (!poNo) continue;
        const k = `${whByRack.get(p.rack_id)}::${p.item_code}::${poNo}`;
        const set = sets.get(k) ?? new Set<string>();
        set.add(labelById.get(p.rack_id) as string);
        sets.set(k, set);
      }
    }
    for (const [k, set] of sets) byPo.set(k, [...set].sort());
  } catch { }
  return { byPo, byPlacement, labelById, holding };
}

/** Item code -> the rack labels THIS DO took the goods off when it stocked them out
 *  (warehouse_rack_movements STOCK_OUT, source_doc_no = the DO number). PURE. */
export function shippedFromRacks(rows: ReadonlyArray<{ item_code: string | null; rack_label: string | null }>): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.item_code || !r.rack_label) continue;
    (out.get(r.item_code) ?? out.set(r.item_code, new Set()).get(r.item_code)!).add(r.rack_label);
  }
  return new Map([...out].map(([k, v]) => [k, [...v].sort()]));
}

/** DO number -> the racks that DO stocked its goods out of (load / dispatch), for many DOs in
 *  one chunked read of `warehouse_rack_movements`. `scopedSelect` builds the caller's
 *  company-scoped `select('source_doc_no, item_code, rack_label')`. Best-effort like the
 *  receipt walk: a failed read answers null and every line falls back to the receipt walk. */
export async function loadShippedFromRacksByDo(
  scopedSelect: () => any,
  doNumbers: ReadonlyArray<string | null>,
): Promise<Map<string, Map<string, string[]>> | null> {
  const nos = [...new Set(doNumbers.filter((n): n is string => !!n))];
  const out = new Map<string, Map<string, string[]>>();
  if (nos.length === 0) return out;
  const { data, error, truncated } = await chunkIn<{ source_doc_no: string | null; item_code: string | null; rack_label: string | null }>(
    nos, (part, from, to) => pgrestIn(scopedSelect(), 'source_doc_no', part).eq('movement_type', 'STOCK_OUT').order('id').range(from, to));
  if (error || truncated) return null;
  const byDo = new Map<string, Array<{ item_code: string | null; rack_label: string | null }>>();
  for (const r of data) {
    if (!r.source_doc_no) continue;
    (byDo.get(r.source_doc_no) ?? byDo.set(r.source_doc_no, []).get(r.source_doc_no)!).push(r);
  }
  for (const [no, rows] of byDo) out.set(no, shippedFromRacks(rows));
  return out;
}

/** The ONE rack to suggest for a DO line with no PO trace: the oldest still-present
 *  placement in the warehouse of goods of `itemCode` that came in without a GRN
 *  (adjustment, transfer, delivery return, manual stock-in) with the SAME variant
 *  (canonical compare). A row with no variant counts only when one of those
 *  documents placed it. Never every rack holding the code (BUG-102): a stale or
 *  mixed rack ledger then names at most one rack, and readers mark it suggested. PURE. */
export function suggestedRack(r: DoLineRacks, warehouseId: string, itemCode: string, variantKey: string | null): string | null {
  const all = r.holding.get(`${warehouseId}::${itemCode}`) ?? [];
  const want = canonicalVariantKey(variantKey);
  const same = all.filter((h) => h.variantKey === want && (want !== '' || h.byDocument));
  same.sort((a, b) => a.placedOn.localeCompare(b.placedOn) || a.id.localeCompare(b.id));
  return same[0]?.rack ?? null;
}

export type DoLineRackInput = {
  warehouseId: string | null;
  itemCode: string | null;
  variantKey?: string | null;
  rackId: string | null;
  sourcePos: readonly string[];
  /** The documents that put the goods the line WOULD take into its warehouse
   *  (do-line-source.ts chainPlacement); null when the line has no would-take source. */
  placements: ReadonlyArray<{ docNo: string | null; docId: string | null }> | null;
};

/** A DO line's rack(s), and whether they were only inferred (`suggested`): the
 *  operator's pick, else the rack this DO took the goods off, else (not stocked out
 *  yet) the racks holding the goods it would take, placed by `placements`, or none, else the racks the
 *  line's source PO(s) were received onto in its ship-from warehouse, else one
 *  suggested rack (suggestedRack). PURE. */
export function doLineRackAnswer(
  r: DoLineRacks,
  line: DoLineRackInput,
  shippedFrom: ReadonlyMap<string, readonly string[]> | null,
): { racks: string[]; suggested: boolean } {
  const picked = line.rackId ? r.labelById.get(line.rackId) : undefined;
  if (picked) return { racks: [picked], suggested: false };
  /* Once the DO has taken the goods off their racks the placement rows are gone, so
     the receipt walk below finds nothing and the column went blank (owner 2026-11-10,
     2990-DO-2611-016: CODY-(K) left Rack L8.2 at 10:28, the DO showed a dash). The
     rack the goods actually left is the answer then. */
  const left = line.itemCode ? shippedFrom?.get(line.itemCode) : undefined;
  if (left && left.length > 0) return { racks: [...left], suggested: false };
  if (!line.warehouseId || !line.itemCode) return { racks: [], suggested: false };
  if (line.placements) {
    const placed = new Set<string>();
    for (const doc of line.placements) {
      for (const k of [doc.docId ? placementKey(line.warehouseId, line.itemCode, { docNo: null, docId: doc.docId }) : null,
        doc.docNo ? placementKey(line.warehouseId, line.itemCode, { docNo: doc.docNo, docId: null }) : null]) {
        for (const rack of (k ? r.byPlacement.get(k) : undefined) ?? []) placed.add(rack);
      }
    }
    for (const po of line.sourcePos) {
      for (const rack of r.byPo.get(`${line.warehouseId}::${line.itemCode}::${po}`) ?? []) placed.add(rack);
    }
    return { racks: [...placed].sort(), suggested: false };
  }
  const out = new Set<string>();
  for (const po of line.sourcePos) {
    for (const rack of r.byPo.get(`${line.warehouseId}::${line.itemCode}::${po}`) ?? []) out.add(rack);
  }
  if (out.size > 0) return { racks: [...out].sort(), suggested: false };
  /* No PO trace (stock that came in by adjustment, transfer or return, or a GRN
     whose PO link is gone): one suggested rack, never a list (owner 2026-12-02). */
  const guess = suggestedRack(r, line.warehouseId, line.itemCode, line.variantKey ?? null);
  return guess ? { racks: [guess], suggested: true } : { racks: [], suggested: false };
}

/** The rack labels of doLineRackAnswer, without the suggested flag. PURE. */
export function racksForDoLine(
  r: DoLineRacks,
  line: DoLineRackInput,
  shippedFrom: ReadonlyMap<string, readonly string[]> | null,
): string[] {
  return doLineRackAnswer(r, line, shippedFrom).racks;
}
