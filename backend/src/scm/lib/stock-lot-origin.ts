import { chunkIn } from './paginate-all';
import { scopeToCompanyId } from './companyScope';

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
};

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
    return resolveLotOrigins(lots, new Map(), lotById);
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
    return resolveLotOrigins(start, new Map(), lotById);
  }
  return resolveLotOrigins(start, consumptionsByTransfer, lotById);
}

const BATCH_DOC_TYPE: ReadonlyArray<[RegExp, string]> = [
  [/(?:^|-)PCO-/i, 'PC_ORDER'],
  [/(?:^|-)PCR-/i, 'PC_RECEIVE'],
  [/(?:^|-)GRN-/i, 'GRN'],
  [/(?:^|-)PO-/i, 'PO'],
];

export type ShownLotOrigin = { type: string | null; no: string | null; via: string[]; poNo: string | null };

/**
 * PURE. What a lot list shows as a lot's source. A GRN names its PO. A stock
 * adjustment whose batch names a purchasing document shows that document, with
 * the adjustment as a step it came through; any other adjustment stays itself.
 */
export function presentLotOrigin(
  origin: { type: string | null; no: string | null; via: string[] },
  batchNo: string | null,
  grnToPoNo: ReadonlyMap<string, string>,
): ShownLotOrigin {
  const t = (origin.type ?? '').toUpperCase();
  const batch = (batchNo ?? '').trim();
  if (t === 'GRN') return { ...origin, poNo: origin.no ? grnToPoNo.get(origin.no) ?? null : null };
  if (t === 'ADJUSTMENT' && batchNamesPurchaseDoc(batch) && batch !== origin.no) {
    const type = BATCH_DOC_TYPE.find(([re]) => re.test(batch))?.[1] ?? null;
    const poNo = type === 'GRN' ? grnToPoNo.get(batch) ?? null : null;
    return { type, no: batch, via: [...(origin.no ? [origin.no] : []), ...origin.via], poNo };
  }
  return { ...origin, poNo: null };
}
