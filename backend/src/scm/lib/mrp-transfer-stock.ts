// ----------------------------------------------------------------------------
// mrp-transfer-stock — WHICH stock a transfer source holds (owner 2026-12-07:
// "which PO number and which rack the stock is"). For the MRP transfer panel:
// per source location, its open lots of the row's item grouped by source PO
// (or the no-PO document that brought them in) and rack, plus the orders a
// hard-bound batch is held for.
//
// Racks are display only and best effort: resolveDoLineRacks (the DO / packing
// list rule) answers the racks a PO was received onto in that warehouse, and
// for stock with no PO one suggested rack (`rackGuess`). A failed rack read
// leaves the rack blank; it never blocks the suggestions.
// ----------------------------------------------------------------------------

import { canonicalVariantKey } from '../shared';
import type { MrpResult, MrpStockBind } from '../routes/mrp';
import { docBatchKind, poOfBatch } from './stock-source-doc';
import { resolveDoLineRacks, suggestedRack, type DoLineRacks } from './do-line-racks';
import type { PlannerLot } from './mrp-transfer-plan';
import { adjustmentBatchLabel, adjustmentLabelOf } from './stock-lot-origin';

export type TransferStockRow = {
  label: string;
  poNumber: string | null;
  batchNo: string | null;
  sourceDocType: string | null;
  sourceDocNo: string | null;
  racks: string[];
  rackGuess: boolean;
  onHand: number;
  free: number;
  heldFor: string[];
  via: string[];
};

const NO_PO_KIND: Record<string, string> = {
  AC_CUTOVER: 'AutoCount opening',
  OPENING: 'opening stock',
  ADJUSTMENT: 'stock adjustment',
  STOCK_TAKE: 'stock take',
  STOCK_TRANSFER: 'transfer',
  GRN: 'goods receipt',
  DR: 'delivery return',
  CS_DR: 'delivery return',
  DO_REVERTED: 'reverted delivery',
  PC_RECEIVE: 'consignment receive',
  CONSIGNMENT_NOTE: 'consignment note',
  PURCHASE_RETURN: 'purchase return',
};

/** PURE. What to call a lot's stock: its PO, else the document that first brought it in
 *  (through any stock transfer, when its origin is known), else its own document. */
export function stockLabel(lot: Pick<PlannerLot, 'batchNo' | 'sourceDocType' | 'sourceDocNo' | 'origin'>): string {
  if (lot.origin && lot.origin.via.length > 0) {
    return stockLabel({
      batchNo: lot.origin.batchNo, sourceDocType: lot.origin.docType, sourceDocNo: lot.origin.docNo,
      origin: { ...lot.origin, via: [] },
    });
  }
  const type = (lot.sourceDocType ?? '').toUpperCase();
  const docNo = (lot.sourceDocNo ?? '').trim();
  const saRef = type === 'ADJUSTMENT' ? lot.origin?.docLineRef ?? null : null;
  const typed = adjustmentLabelBatch(lot);
  if (typed) return adjustmentBatchLabel(typed, saRef ?? (docNo || null));
  const po = poOfBatch(lot.batchNo);
  if (po) return po;
  const docKind = docBatchKind(lot.batchNo);
  if (docKind) return `No PO (${NO_PO_KIND[docKind]} ${saRef ?? lot.batchNo!.trim()})`;
  if (type === 'AC_CUTOVER' || docNo.startsWith('AC-BAL')) return 'No PO (AutoCount opening)';
  const kind = NO_PO_KIND[type] ?? (type ? type.toLowerCase().replace(/_/g, ' ') : 'unknown source');
  const shown = saRef ?? docNo;
  return shown ? `No PO (${kind} ${shown})` : `No PO (${kind})`;
}

/** PURE. A lot's typed stock adjustment batch that is a label, not a document (adjustmentLabelOf). */
export function adjustmentLabelBatch(lot: Pick<PlannerLot, 'batchNo' | 'sourceDocType' | 'sourceDocNo' | 'origin'>): string | null {
  return adjustmentLabelOf({ docType: lot.sourceDocType, docNo: lot.sourceDocNo, batchNo: lot.batchNo, batchIsPo: lot.origin?.batchIsPo });
}

const bindKey = (wh: string | null, code: string, vk: string, batch: string): string =>
  `${wh ?? ''}|${code}|${canonicalVariantKey(vk)}#${batch}`;

/** PURE. (warehouse, item, variant, batch) -> the SO numbers whose on-hand units
 *  are bound to that batch there. Read from MRP's own binding results. */
export function heldForByBatch(mrp: Pick<MrpResult, 'skus' | 'sofaSets' | 'stockBinds'>): Map<string, string[]> {
  const binds = new Map<string, MrpStockBind>((mrp.stockBinds ?? []).map((b) => [b.soItemId, b]));
  const out = new Map<string, Set<string>>();
  const add = (soItemId: string, soDocNo: string, wh: string | null, code: string, vk: string): void => {
    const b = binds.get(soItemId);
    if (!b?.batchNo || !(b.qtyReady > 0)) return;
    const k = bindKey(wh, code, vk, b.batchNo);
    (out.get(k) ?? out.set(k, new Set()).get(k)!).add(soDocNo);
  };
  for (const s of mrp.skus) for (const l of s.lines) add(l.soItemId, l.soDocNo, s.warehouseId, s.itemCode, s.variantKey);
  for (const s of mrp.sofaSets) add(s.soItemId, s.soDocNo, s.warehouseId, s.itemCode, s.variantKey);
  return new Map([...out].map(([k, v]) => [k, [...v].sort()]));
}

export type TransferRacks = Pick<DoLineRacks, 'byPo' | 'holding'>;

/** PURE. The racks a lot sits on, and whether that is only a suggestion. */
export function racksOfLot(racks: TransferRacks | null, lot: Pick<PlannerLot, 'warehouseId' | 'itemCode' | 'variantKey' | 'batchNo'>): { racks: string[]; guess: boolean } {
  if (!racks) return { racks: [], guess: false };
  const po = poOfBatch(lot.batchNo);
  const byPo = po ? racks.byPo.get(`${lot.warehouseId}::${lot.itemCode}::${po}`) ?? [] : [];
  if (byPo.length > 0) return { racks: [...byPo], guess: false };
  const one = suggestedRack({ ...racks, byPlacement: new Map(), labelById: new Map() }, lot.warehouseId, lot.itemCode, lot.variantKey);
  return one ? { racks: [one], guess: true } : { racks: [], guess: false };
}

/** PURE. One source location's lots as panel rows, grouped by (stock label,
 *  racks); largest first. `freeOf` gives each lot's free units for this row. */
export function stockRowsOf(
  lots: readonly PlannerLot[],
  racks: TransferRacks | null,
  heldFor: ReadonlyMap<string, string[]>,
  freeOf: (lot: PlannerLot) => number,
): TransferStockRow[] {
  const by = new Map<string, TransferStockRow>();
  for (const l of lots) {
    const label = stockLabel(l);
    const r = racksOfLot(racks, l);
    const k = `${label}|${r.racks.join(',')}|${r.guess}`;
    const held = l.batchNo ? heldFor.get(bindKey(l.warehouseId, l.itemCode, l.variantKey, l.batchNo)) ?? [] : [];
    const row = by.get(k) ?? {
      label, poNumber: adjustmentLabelBatch(l) ? null : poOfBatch(l.batchNo), batchNo: l.batchNo, sourceDocType: l.sourceDocType, sourceDocNo: l.sourceDocNo,
      racks: r.racks, rackGuess: r.guess, onHand: 0, free: 0, heldFor: [], via: [],
    };
    row.via = [...new Set([...row.via, ...(l.origin?.via ?? [])])].sort();
    row.onHand += l.onHand;
    row.free += Math.max(0, freeOf(l));
    row.heldFor = [...new Set([...row.heldFor, ...held])].sort();
    by.set(k, row);
  }
  return [...by.values()].sort((a, b) => b.free - a.free || b.onHand - a.onHand || a.label.localeCompare(b.label));
}

/** The racks for the given lots, in one batched read (warehouses read under
 *  the caller's company predicate; see resolveDoLineRacks). Null when there is
 *  nothing to look up. */
export async function loadTransferRacks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client resolveDoLineRacks takes
  sb: any,
  lots: readonly Pick<PlannerLot, 'warehouseId' | 'itemCode'>[],
): Promise<TransferRacks | null> {
  const lineWh = new Map<string, string | null>();
  const items: Array<{ id: string; item_code: string }> = [];
  for (const l of lots) {
    const id = `${l.warehouseId}::${l.itemCode}`;
    if (lineWh.has(id)) continue;
    lineWh.set(id, l.warehouseId);
    items.push({ id, item_code: l.itemCode });
  }
  if (items.length === 0) return null;
  return resolveDoLineRacks(sb, items, lineWh);
}
