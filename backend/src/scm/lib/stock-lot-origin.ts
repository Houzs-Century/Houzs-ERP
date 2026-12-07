import { chunkIn } from './paginate-all';
import { scopeToCompanyId } from './companyScope';
import { docBatchKind } from './stock-source-doc';

export type OriginLot = {
  id: string;
  item_code: string;
  variant_key: string | null;
  batch_no: string | null;
  source_doc_type: string | null;
  source_doc_id: string | null;
  source_doc_no: string | null;
};

export type OriginConsumption = {
  lot_id: string;
  qty_consumed: number;
  source_doc_id: string | null;
  item_code: string;
  variant_key: string | null;
};

/** Where a lot's units first entered stock. `via` lists the stock transfers they passed through, oldest first. */
export type LotOrigin = {
  docType: string | null;
  docNo: string | null;
  batchNo: string | null;
  via: string[];
  /** The batch is the number of a purchase order of the lot's company. */
  batchIsPo?: boolean;
  /** A stock adjustment origin's line: `<adjustment no>-<line no, 3 digits>`. */
  docLineRef?: string;
};

export type AdjustmentLineRow = { adjustment_no: string; line_no: number; item_code: string; variant_key: string | null; batch_no: string | null; qty: number };

/** `HC-SA-2612-269` line 1 -> `HC-SA-2612-269-001`. */
export function adjustmentLineRef(adjustmentNo: string, lineNo: number): string {
  return `${adjustmentNo}-${String(lineNo).padStart(3, '0')}`;
}

/**
 * PURE. The stock adjustment line a lot came in on: an increase line of that
 * adjustment with the lot's item, variant and batch (a blank batch on either
 * side reads as the adjustment number, the batch it was stamped with); else the item and batch;
 * else the item's only increase line. Several equal matches take the lowest
 * line number. Null when nothing matches.
 */
export function matchAdjustmentLine(
  lines: readonly AdjustmentLineRow[],
  lot: { item_code: string; variant_key: string | null; batch_no: string | null },
): AdjustmentLineRow | null {
  const ups = lines.filter((l) => l.qty > 0 && l.item_code === lot.item_code).sort((a, b) => a.line_no - b.line_no);
  const batchOrDoc = (batch: string | null, docNo: string): string => (batch ?? '').trim() || docNo;
  const sameBatch = ups.filter((l) => batchOrDoc(l.batch_no, l.adjustment_no) === batchOrDoc(lot.batch_no, l.adjustment_no));
  return sameBatch.find((l) => vk(l.variant_key) === vk(lot.variant_key)) ?? sameBatch.at(0) ?? (ups.length === 1 ? ups.at(0) ?? null : null);
}

/** PURE. Stamp each ADJUSTMENT origin with its line ref (in place). `startLots` give each lot's item and variant (a transfer keeps both). */
export function markAdjustmentLines(
  origins: Map<string, LotOrigin>,
  startLots: readonly Pick<OriginLot, 'id' | 'item_code' | 'variant_key'>[],
  linesByDoc: ReadonlyMap<string, readonly AdjustmentLineRow[]>,
): Map<string, LotOrigin> {
  for (const l of startLots) {
    const o = origins.get(l.id);
    if (!o || (o.docType ?? '').toUpperCase() !== 'ADJUSTMENT' || !o.docNo) continue;
    const hit = matchAdjustmentLine(linesByDoc.get(o.docNo) ?? [], { item_code: l.item_code, variant_key: l.variant_key, batch_no: o.batchNo });
    if (hit) origins.set(l.id, { ...o, docLineRef: adjustmentLineRef(o.docNo, hit.line_no) });
  }
  return origins;
}

/** The lines of the stock adjustments named by ADJUSTMENT origins, by adjustment no. A failed read answers none. */
async function loadAdjustmentLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes
  sb: any,
  companyId: number,
  origins: ReadonlyMap<string, LotOrigin>,
): Promise<Map<string, AdjustmentLineRow[]>> {
  const out = new Map<string, AdjustmentLineRow[]>();
  const docNos = [...new Set([...origins.values()].filter((o) => (o.docType ?? '').toUpperCase() === 'ADJUSTMENT' && o.docNo).map((o) => o.docNo as string))];
  if (docNos.length === 0) return out;
  try {
    const heads = await chunkIn<{ id: string; adjustment_no: string }>(docNos, (batch, from, to) =>
      scopeToCompanyId(sb.from('stock_adjustments').select('id, adjustment_no'), companyId).in('adjustment_no', batch).order('id').range(from, to));
    if (heads.error || heads.data.length === 0) return out;
    const noById = new Map(heads.data.map((h) => [String(h.id), String(h.adjustment_no)]));
    const rows = await chunkIn<{ stock_adjustment_id: string; line_no: number; item_code: string; variant_key: string | null; batch_no: string | null; qty: number }>(
      [...noById.keys()], (batch, from, to) =>
        scopeToCompanyId(sb.from('stock_adjustment_lines').select('stock_adjustment_id, line_no, item_code, variant_key, batch_no, qty'), companyId)
          .in('stock_adjustment_id', batch).order('id').range(from, to));
    if (rows.error) return out;
    for (const r of rows.data) {
      const no = noById.get(String(r.stock_adjustment_id));
      if (!no) continue;
      out.set(no, [...(out.get(no) ?? []), { adjustment_no: no, line_no: Number(r.line_no), item_code: r.item_code, variant_key: r.variant_key, batch_no: r.batch_no, qty: Number(r.qty) }]);
    }
  } catch {
    return out;
  }
  return out;
}

/** Add what a lot list prints for an origin: the PO behind a typed batch and the adjustment line. */
async function enrichOrigins(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes
  sb: any,
  companyId: number,
  startLots: readonly OriginLot[],
  origins: Map<string, LotOrigin>,
): Promise<Map<string, LotOrigin>> {
  markPoBatches(origins, await knownPoNumbers(sb, companyId, origins));
  return markAdjustmentLines(origins, startLots, await loadAdjustmentLines(sb, companyId, origins));
}

const MAX_DEPTH = 8;
const vk = (v: string | null | undefined): string => (v ?? '').trim();
const batchOf = (l: OriginLot): string | null => (l.batch_no ?? '').trim() || null;

/** A stock transfer's own lot: a STOCK_TRANSFER source that is not a PC Receive top-up (those keep the PCR number). */
export function isTransferLot(l: Pick<OriginLot, 'source_doc_type' | 'source_doc_no'>): boolean {
  return (l.source_doc_type ?? '').toUpperCase() === 'STOCK_TRANSFER' && !/(?:^|-)PCR-/i.test(l.source_doc_no ?? '');
}

/** A batch that names a purchasing document (PO, PC Order, PC Receive, GRN), the only batch an adjustment may claim as its origin. */
export function batchNamesPurchaseDoc(batch: string | null | undefined): boolean {
  return /(?:^|-)(?:PO|PCO|PCR|GRN)-(?:\d{4}-)?\d+$/i.test((batch ?? '').trim());
}

/** PURE. A stock adjustment's batch that the user typed: not blank, not the
 *  adjustment's own number (the stamped default) and not a system document batch. */
export function typedAdjustmentBatch(o: { docType: string | null; docNo: string | null }, batchNo: string | null): string | null {
  const b = (batchNo ?? '').trim();
  if ((o.docType ?? '').toUpperCase() !== 'ADJUSTMENT' || !b || b === (o.docNo ?? '').trim() || docBatchKind(b)) return null;
  return b;
}

/** PURE. An origin's typed adjustment batch that is not a known document (a PO of
 *  the company, or a PC Order / PC Receive / GRN number): a label, shown with the
 *  adjustment line, never as a PO. */
export function adjustmentLabelOf(o: Pick<LotOrigin, 'docType' | 'docNo' | 'batchNo' | 'batchIsPo'>): string | null {
  const b = typedAdjustmentBatch(o, o.batchNo);
  if (!b || o.batchIsPo) return null;
  return batchNamesPurchaseDoc(b) && !/(?:^|-)PO-/i.test(b) ? null : b;
}

/** PURE. Mark the origins whose typed adjustment batch is a known PO number (in place). */
export function markPoBatches(origins: Map<string, LotOrigin>, knownPos: ReadonlySet<string>): Map<string, LotOrigin> {
  for (const [id, o] of origins) {
    const b = typedAdjustmentBatch(o, o.batchNo);
    if (b && knownPos.has(b)) origins.set(id, { ...o, batchIsPo: true });
  }
  return origins;
}

/** The typed adjustment batches among `origins` that are PO numbers of `companyId`. A failed read answers none. */
async function knownPoNumbers(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes
  sb: any,
  companyId: number,
  origins: ReadonlyMap<string, LotOrigin>,
): Promise<Set<string>> {
  const batches = [...new Set([...origins.values()].map((o) => typedAdjustmentBatch(o, o.batchNo)).filter((b): b is string => !!b))];
  if (batches.length === 0) return new Set();
  try {
    const r = await chunkIn<{ po_number: string }>(batches, (batch, from, to) =>
      scopeToCompanyId(sb.from('purchase_orders').select('po_number'), companyId).in('po_number', batch).order('po_number').range(from, to));
    return r.error ? new Set() : new Set(r.data.map((p) => String(p.po_number)));
  } catch {
    return new Set();
  }
}

/**
 * PURE. The origin of each lot. A transfer's lot takes the origin of the lot its
 * OUT drew (same transfer, item, variant and batch; the largest draw when there
 * are several), through any number of transfers. Anything else is its own
 * origin. When the source lot cannot be found the transfer itself is the
 * answer: an origin is never guessed.
 */
export function resolveLotOrigins(
  lots: readonly OriginLot[],
  consumptionsByTransfer: ReadonlyMap<string, readonly OriginConsumption[]>,
  lotById: ReadonlyMap<string, OriginLot>,
): Map<string, LotOrigin> {
  const memo = new Map<string, LotOrigin>();
  const self = (l: OriginLot): LotOrigin => ({ docType: l.source_doc_type, docNo: l.source_doc_no, batchNo: batchOf(l), via: [] });
  const walk = (l: OriginLot, seen: Set<string>, depth: number): LotOrigin => {
    const hit = memo.get(l.id);
    if (hit) return hit;
    let out = self(l);
    if (isTransferLot(l) && l.source_doc_id && depth < MAX_DEPTH && !seen.has(l.id)) {
      const parents = (consumptionsByTransfer.get(l.source_doc_id) ?? [])
        .filter((c) => c.lot_id !== l.id && c.item_code === l.item_code && vk(c.variant_key) === vk(l.variant_key))
        .map((c) => ({ c, p: lotById.get(c.lot_id) }))
        .filter((x): x is { c: OriginConsumption; p: OriginLot } => !!x.p && batchOf(x.p) === batchOf(l))
        .sort((a, b) => b.c.qty_consumed - a.c.qty_consumed || a.p.id.localeCompare(b.p.id));
      const top = parents.at(0);
      if (top) {
        const up = walk(top.p, new Set(seen).add(l.id), depth + 1);
        out = { ...up, via: [...up.via, ...(l.source_doc_no ? [l.source_doc_no] : [])] };
      }
    }
    memo.set(l.id, out);
    return out;
  };
  const res = new Map<string, LotOrigin>();
  for (const l of lots) res.set(l.id, walk(l, new Set(), 0));
  return res;
}

const LOT_COLS = 'id, item_code, variant_key, batch_no, source_doc_type, source_doc_id, source_doc_no';

/**
 * Read what resolveLotOrigins needs for `lots` (one company) and resolve. A failed
 * read returns each lot as its own origin rather than failing the screen.
 */
export async function loadLotOrigins(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes
  sb: any,
  companyId: number,
  lots: readonly OriginLot[],
): Promise<Map<string, LotOrigin>> {
  const lotById = new Map<string, OriginLot>(lots.map((l) => [l.id, l]));
  const consumptionsByTransfer = new Map<string, OriginConsumption[]>();
  const askedTransfers = new Set<string>();
  try {
    const needId = lots.filter((l) => isTransferLot(l) && !l.source_doc_id).map((l) => l.id);
    if (needId.length > 0) {
      const ids = await chunkIn<{ id: string; source_doc_id: string | null }>(needId, (batch, from, to) =>
        scopeToCompanyId(sb.from('inventory_lots').select('id, source_doc_id'), companyId).in('id', batch).order('id').range(from, to));
      if (!ids.error) for (const r of ids.data) { const l = lotById.get(r.id); if (l) lotById.set(r.id, { ...l, source_doc_id: r.source_doc_id }); }
    }
  } catch {
    return enrichOrigins(sb, companyId, lots, resolveLotOrigins(lots, new Map(), lotById));
  }
  const start = lots.map((l) => lotById.get(l.id) ?? l);
  let frontier = start.filter((l) => isTransferLot(l) && l.source_doc_id);
  try {
    for (let round = 0; round < MAX_DEPTH && frontier.length > 0; round++) {
      const transferIds = [...new Set(frontier.map((l) => l.source_doc_id as string))].filter((id) => !askedTransfers.has(id));
      if (transferIds.length === 0) break;
      transferIds.forEach((id) => askedTransfers.add(id));
      const cons = await chunkIn<OriginConsumption>(transferIds, (batch, from, to) =>
        scopeToCompanyId(sb.from('inventory_lot_consumptions').select('lot_id, qty_consumed, source_doc_id, item_code, variant_key'), companyId)
          .eq('source_doc_type', 'STOCK_TRANSFER').in('source_doc_id', batch).order('id').range(from, to));
      if (cons.error) break;
      for (const c of cons.data) {
        if (!c.source_doc_id) continue;
        const list = consumptionsByTransfer.get(c.source_doc_id) ?? [];
        list.push({ ...c, qty_consumed: Number(c.qty_consumed) });
        consumptionsByTransfer.set(c.source_doc_id, list);
      }
      const missing = [...new Set(cons.data.map((c) => c.lot_id))].filter((id) => !lotById.has(id));
      if (missing.length === 0) break;
      const parents = await chunkIn<OriginLot>(missing, (batch, from, to) =>
        scopeToCompanyId(sb.from('inventory_lots').select(LOT_COLS), companyId).in('id', batch).order('id').range(from, to));
      if (parents.error) break;
      for (const p of parents.data) lotById.set(p.id, p);
      frontier = parents.data.filter((p) => isTransferLot(p) && p.source_doc_id);
    }
  } catch {
    return enrichOrigins(sb, companyId, start, resolveLotOrigins(start, new Map(), lotById));
  }
  return enrichOrigins(sb, companyId, start, resolveLotOrigins(start, consumptionsByTransfer, lotById));
}

const BATCH_DOC_TYPE: ReadonlyArray<[RegExp, string]> = [
  [/(?:^|-)PCO-/i, 'PC_ORDER'],
  [/(?:^|-)PCR-/i, 'PC_RECEIVE'],
  [/(?:^|-)GRN-/i, 'GRN'],
  [/(?:^|-)PO-/i, 'PO'],
];

export type ShownLotOrigin = { type: string | null; no: string | null; via: string[]; poNo: string | null; label: string | null };

/** "PO-SAD-001 · Stock Adjustment HC-SA-2612-004": a typed batch that is not a known document, with the adjustment. */
export function adjustmentBatchLabel(batch: string, adjustmentNo: string | null): string {
  return adjustmentNo ? `${batch} · Stock Adjustment ${adjustmentNo}` : batch;
}

/** PURE. Whether a typed adjustment batch is shown as a document: a PO of the lot's company, or a PC Order / PC Receive / GRN number. */
function batchIsDocument(batch: string, batchIsPo: boolean): boolean {
  if (batchIsPo) return true;
  const type = BATCH_DOC_TYPE.find(([re]) => re.test(batch))?.[1];
  return batchNamesPurchaseDoc(batch) && type !== undefined && type !== 'PO';
}

/**
 * PURE. What a lot list shows as a lot's source. A GRN names its PO. A stock
 * adjustment whose typed batch is a PO of its company (or names a PC Order,
 * PC Receive or GRN) shows that document, with the adjustment as a step it
 * came through; any other typed batch is shown as a label next to the
 * adjustment; an adjustment with no typed batch stays itself.
 */
export function presentLotOrigin(
  origin: { type: string | null; no: string | null; via: string[]; batchIsPo?: boolean; docLineRef?: string },
  batchNo: string | null,
  grnToPoNo: ReadonlyMap<string, string>,
): ShownLotOrigin {
  const t = (origin.type ?? '').toUpperCase();
  const ref = t === 'ADJUSTMENT' ? origin.docLineRef ?? origin.no : origin.no;
  const base = { type: origin.type, no: ref, via: origin.via };
  if (t === 'GRN') return { ...base, poNo: origin.no ? grnToPoNo.get(origin.no) ?? null : null, label: null };
  const batch = typedAdjustmentBatch({ docType: origin.type, docNo: origin.no }, batchNo);
  if (batch && batchIsDocument(batch, origin.batchIsPo === true)) {
    const type = origin.batchIsPo ? 'PO' : BATCH_DOC_TYPE.find(([re]) => re.test(batch))?.[1] ?? null;
    const poNo = type === 'GRN' ? grnToPoNo.get(batch) ?? null : null;
    return { type, no: batch, via: [...(ref ? [ref] : []), ...origin.via], poNo, label: null };
  }
  if (batch) return { ...base, poNo: null, label: adjustmentBatchLabel(batch, ref) };
  return { ...base, poNo: null, label: null };
}
