// hard-bound-cost-batch — a company-1 hard-bound DO line is costed from its own PO.
//
// OWNER DECISION A (2026-11-10): for Houzs Century a hard-bound sales line's cost
// of goods comes from the receipt of the PO bound to it (GRN price, later the PI
// price), not from plain FIFO over the warehouse + item + spec bucket. Readiness
// already follows the binding (isHardBoundLine / HARD_BOUND_COMPANY_ID in
// so-stock-allocation.ts). Cost did not: only a sofa line with a locked dye lot
// carried batch_no on its OUT, so every other bound line took the oldest open lot
// of any PO (PR #5614: 47 of 1,221 bound OUTs costed from another PO, 52 from a
// lot naming no PO).
//
// The mechanism is the one sofa already uses. The OUT carries batch_no = the
// bound PO number; the FIFO trigger (fn_inventory_movement_fifo) then consumes
// that PO's lot first (fn_consume_fifo_batch) and falls back to plain FIFO for
// any residual (migration 0195). recostFromGrn / recostForPi reprice the lot and
// push the change through the consumption to this DO, so the PI price lands on
// the right DO.
//
// DECIDED ONCE, AT SHIP. The first ship decides; every later seam (the resync
// after a line edit, the restamp after a PI) reads the batch the DO's own OUT was
// stamped with, the same "stored answer" rule committed_po_batch_no follows. A PO
// cancelled or received after the ship therefore never moves a bucket.
//
// NEVER BLOCKS A SHIPMENT. When the bound PO has no open lot in that warehouse
// under that item + spec, or two lines would collide in one OUT row, the line
// ships exactly as before (no batch, plain FIFO) and the reason is written on the
// OUT movement's notes, prefixed HARD_BOUND_COST_NOTE, for the backfill to find.
//
// Company 2 (2990) binds its dining lines the same way (owner decision
// 2026-12-08, option A); every other 2990 line pools, so for a line that
// isBoundLineForCompany rejects this module returns an empty answer.

import { isBoundLineForCompany } from './so-stock-allocation';
import { c2OrderBoundCandidate, loadC2OrderBoundIds } from './c2-order-bound';
import { receivedBoundPosBySoItem } from './source-po-trace';
import { chunkIn } from './paginate-all';
import { canonicalVariantKey } from '../shared/variant-key';

export const HARD_BOUND_COST_NOTE = 'Hard-bound cost:';

export type CostBatchLine = {
  soItemId: string | null;
  itemCode: string;
  itemGroup: string | null;
  variantKey: string;
  warehouseId: string | null;
  qty: number;
};

export type CostBatchReason =
  | 'no-received-bound-po'
  | 'own-po-lot-not-here'
  | 'own-po-lot-short'
  | 'shared-bucket';

export type CostBatchNote = {
  soItemId: string;
  itemCode: string;
  variantKey: string;
  warehouseId: string;
  reason: CostBatchReason;
  poNumbers: string[];
};

export type CostBatchMode = 'ship' | 'resync' | 'restamp';

const bucketOf = (wh: string, code: string, vk: string): string => `${wh}::${code}::${vk}`;

const canonKey = (k: string): string => {
  const [wh = '', code = '', vk = '', ...rest] = k.split('::');
  return [wh, code, canonicalVariantKey(vk), ...rest].join('::');
};
function canonFirst<T>(m: ReadonlyMap<string, T>): Map<string, T> {
  const out = new Map<string, T>();
  for (const [k, v] of m) { const c = canonKey(k); if (!out.has(c)) out.set(c, v); }
  return out;
}
function canonSum(m: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of m) { const c = canonKey(k); out.set(c, (out.get(c) ?? 0) + v); }
  return out;
}

/** The pure decision. `stamped` is null on the first ship (no OUT yet); otherwise
 *  it maps `${wh}::${item}::${vk}` to the batch_no this DO's first-ship OUT row
 *  carries (null = shipped un-batched). `openQty` maps `${wh}::${item}::${vk}::${po}`
 *  to the open qty of that PO's lots. */
export function pickHardBoundCostBatches(input: {
  companyId: number | null;
  lines: ReadonlyArray<CostBatchLine>;
  already: ReadonlyMap<string, string>;
  stamped: ReadonlyMap<string, string | null> | null;
  boundPos: ReadonlyMap<string, ReadonlyArray<{ itemCode: string; poNumber: string }>>;
  openQty: ReadonlyMap<string, number>;
  allowDecide: boolean;
  c2OrderBound: ReadonlySet<string>;
}): { batchBySoItem: Map<string, string>; notes: CostBatchNote[] } {
  const batchBySoItem = new Map<string, string>();
  const notes: CostBatchNote[] = [];

  const decided = new Map<string, { po: string; line: CostBatchLine & { warehouseId: string } }>();
  const stampedC = input.stamped ? canonFirst(input.stamped) : null;
  const openC = canonSum(input.openQty);
  for (const line of input.lines) {
    const sid = line.soItemId;
    const wh = line.warehouseId;
    if (!sid || !wh || !(line.qty > 0)) continue;
    if (!isBoundLineForCompany(input.companyId, line.itemGroup, line.itemCode, input.c2OrderBound.has(sid))) continue;
    if (input.already.has(sid) || batchBySoItem.has(sid) || decided.has(sid)) continue;
    const bk = bucketOf(wh, line.itemCode, line.variantKey);
    if (input.stamped && stampedC && (input.stamped.has(bk) || stampedC.has(canonKey(bk)))) {
      const b = (input.stamped.has(bk) ? input.stamped.get(bk) : stampedC.get(canonKey(bk))) ?? null;
      if (b) batchBySoItem.set(sid, b);
      continue;
    }
    if (!input.allowDecide) continue;
    const base = { soItemId: sid, itemCode: line.itemCode, variantKey: line.variantKey, warehouseId: wh };
    const candidates = [...new Set((input.boundPos.get(sid) ?? [])
      .filter((b) => b.itemCode === line.itemCode)
      .map((b) => b.poNumber))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (candidates.length === 0) {
      notes.push({ ...base, reason: 'no-received-bound-po', poNumbers: [] });
      continue;
    }
    const open = candidates.map((po) => ({ po, qty: input.openQty.get(`${bk}::${po}`) ?? openC.get(canonKey(`${bk}::${po}`)) ?? 0 })).filter((c) => c.qty > 0);
    if (open.length === 0) {
      notes.push({ ...base, reason: 'own-po-lot-not-here', poNumbers: candidates });
      continue;
    }
    const full = open.find((c) => c.qty >= line.qty);
    const pick = full ?? open.reduce((a, b) => (b.qty > a.qty ? b : a));
    if (!full) notes.push({ ...base, reason: 'own-po-lot-short', poNumbers: [pick.po] });
    decided.set(sid, { po: pick.po, line: { ...line, warehouseId: wh } });
  }

  if (input.stamped === null && decided.size > 0) {
    const finalByPair = new Map<string, Set<string>>();
    for (const line of input.lines) {
      if (!line.warehouseId || !(line.qty > 0)) continue;
      const sid = line.soItemId;
      const b = sid ? (input.already.get(sid) ?? decided.get(sid)?.po ?? '') : '';
      const pair = `${line.itemCode}::${canonicalVariantKey(line.variantKey)}`;
      const set = finalByPair.get(pair) ?? new Set<string>();
      set.add(b);
      finalByPair.set(pair, set);
    }
    for (const [sid, d] of [...decided]) {
      const pair = `${d.line.itemCode}::${canonicalVariantKey(d.line.variantKey)}`;
      if ((finalByPair.get(pair)?.size ?? 0) > 1) {
        decided.delete(sid);
        for (let i = notes.length - 1; i >= 0; i--) if (notes[i]!.soItemId === sid) notes.splice(i, 1);
        notes.push({ soItemId: sid, itemCode: d.line.itemCode, variantKey: d.line.variantKey, warehouseId: d.line.warehouseId, reason: 'shared-bucket', poNumbers: [d.po] });
      }
    }
  }
  for (const [sid, d] of decided) batchBySoItem.set(sid, d.po);
  return { batchBySoItem, notes };
}

export type StampRow = {
  movement_type: string; warehouse_id: string; item_code: string; variant_key: string | null;
  batch_no: string | null; qty: number | null; correction_seq: number | null;
};

/** Per `${wh}::${item}::${vk}` bucket of one DO, the batch its units are out
 *  under: the one batch whose OUT minus IN is still positive. A DO re-costed by
 *  backfill-hard-bound-cost.mjs returned its un-batched units and took them again
 *  under the bound PO, so its positive batch is no longer the first-ship row's.
 *  With no single positive batch (nothing out, or two batches out) the
 *  first-ship row's batch stands, as before. */
export function stampedBatchByBucket(rows: ReadonlyArray<StampRow>): Map<string, string | null> {
  const net = new Map<string, Map<string, number>>();
  const firstShip = new Map<string, string | null>();
  for (const m of rows) {
    const bk = bucketOf(m.warehouse_id, m.item_code, m.variant_key ?? '');
    const b = m.batch_no ?? '';
    const sign = m.movement_type === 'OUT' ? 1 : m.movement_type === 'IN' ? -1 : 0;
    if (sign === 0) continue;
    const byBatch = net.get(bk) ?? new Map<string, number>();
    byBatch.set(b, (byBatch.get(b) ?? 0) + sign * Math.abs(Number(m.qty ?? 0)));
    net.set(bk, byBatch);
    if (m.movement_type === 'OUT' && (m.correction_seq ?? 0) === 0) firstShip.set(bk, m.batch_no ?? null);
    else if (m.movement_type === 'OUT' && !firstShip.has(bk)) firstShip.set(bk, m.batch_no ?? null);
  }
  const out = new Map<string, string | null>();
  for (const [bk, byBatch] of net) {
    const positive = [...byBatch].filter(([, q]) => q > 0);
    if (positive.length === 1) out.set(bk, positive[0]![0] || null);
    else if (firstShip.has(bk)) out.set(bk, firstShip.get(bk) ?? null);
  }
  return out;
}

/** The movement note for one OUT bucket, or null when nothing fell back. */
export function costBatchNoteText(notes: ReadonlyArray<CostBatchNote>): string | null {
  if (notes.length === 0) return null;
  const parts = [...new Set(notes.map((n) => `${n.reason}${n.poNumbers.length ? ` (${n.poNumbers.join(', ')})` : ''}`))];
  return `${HARD_BOUND_COST_NOTE} ${parts.join('; ')}`;
}

/** The DB half. Ship: decides from the bound POs and their open lots. Resync:
 *  reads the stamped batch of every bucket already shipped and decides only for
 *  a bucket with no OUT yet (a line added after the ship). Restamp: reads only.
 *
 *  A failed read on the ship path falls back to the old behaviour (no batch);
 *  costing never blocks a shipment. On resync / restamp a failed read of the
 *  DO's own OUT rows THROWS: keying a bucket without its stamped batch would
 *  return the units of one bucket and take them again in another. */
export async function resolveHardBoundCostBatches(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST shim has no honest type for the SCM tables
  sb: any,
  args: {
    companyId: number | null;
    deliveryOrderId: string;
    lines: ReadonlyArray<CostBatchLine>;
    already: ReadonlyMap<string, string>;
    mode: CostBatchMode;
  },
): Promise<{ batchBySoItem: Map<string, string>; notes: CostBatchNote[] }> {
  const empty = { batchBySoItem: new Map<string, string>(), notes: [] as CostBatchNote[] };
  const companyId = args.companyId;
  if (companyId == null) return empty;
  let c2OrderBound: Set<string>;
  try {
    c2OrderBound = await loadC2OrderBoundIds(sb, companyId, args.lines.filter((l) => c2OrderBoundCandidate(l.itemGroup)).map((l) => l.soItemId));
  } catch (e) {
    if (args.mode !== 'ship') throw e;
    // eslint-disable-next-line no-console -- a failed 2990 bound-flag read must reach the Worker log
    console.warn('[hard-bound-cost] c2_order_bound read failed, shipping on plain FIFO:', args.deliveryOrderId, e instanceof Error ? e.message : e);
    return empty;
  }
  const eligible = args.lines.filter((l) => l.soItemId && l.warehouseId && l.qty > 0
    && isBoundLineForCompany(companyId, l.itemGroup, l.itemCode, c2OrderBound.has(l.soItemId)) && !args.already.has(l.soItemId));
  if (eligible.length === 0) return empty;

  let stamped: Map<string, string | null> | null = null;
  if (args.mode !== 'ship') {
    const { data, error } = await sb.from('inventory_movements')
      .select('movement_type, warehouse_id, item_code, variant_key, batch_no, qty, correction_seq')
      .eq('source_doc_type', 'DO')
      .eq('source_doc_id', args.deliveryOrderId)
      .in('movement_type', ['OUT', 'IN']);
    if (error) throw new Error(`hard-bound cost: the DO's stock movements could not be read: ${error.message}`);
    stamped = stampedBatchByBucket((data ?? []) as StampRow[]);
  }
  const allowDecide = args.mode !== 'restamp';
  const stampedC = stamped ? canonFirst(stamped) : null;
  const toDecide = eligible.filter((l) => {
    if (!stamped || !stampedC) return true;
    const bk = bucketOf(l.warehouseId!, l.itemCode, l.variantKey);
    return !stamped.has(bk) && !stampedC.has(canonKey(bk));
  });

  let boundPos = new Map<string, Array<{ itemCode: string; poNumber: string }>>();
  const openQty = new Map<string, number>();
  let readFailed = false;
  if (allowDecide && toDecide.length > 0) {
    try {
      boundPos = await receivedBoundPosBySoItem(sb, toDecide.map((l) => l.soItemId));
      const poNos = [...new Set([...boundPos.values()].flat().map((b) => b.poNumber))];
      const codes = new Set(toDecide.map((l) => l.itemCode));
      if (poNos.length > 0) {
        const { data, error } = await chunkIn<{ warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string; qty_remaining: number }>(
          poNos, (batch, from, to) => sb.from('inventory_lots')
            .select('warehouse_id, item_code, variant_key, batch_no, qty_remaining')
            .eq('company_id', companyId)
            .in('batch_no', batch)
            .gt('qty_remaining', 0)
            .order('id')
            .range(from, to));
        if (error) throw new Error(error.message);
        for (const r of data) {
          if (!codes.has(r.item_code)) continue;
          const k = `${bucketOf(r.warehouse_id, r.item_code, r.variant_key ?? '')}::${r.batch_no}`;
          openQty.set(k, (openQty.get(k) ?? 0) + Number(r.qty_remaining));
        }
      }
    } catch (e) {
      // eslint-disable-next-line no-console -- a failed 2990 bound-flag read must reach the Worker log
      console.warn('[hard-bound-cost] bound PO / lot read failed, shipping on plain FIFO:', args.deliveryOrderId, e instanceof Error ? e.message : e);
      readFailed = true;
    }
  }
  return pickHardBoundCostBatches({
    companyId: args.companyId, lines: args.lines, already: args.already,
    stamped, boundPos, openQty, allowDecide: allowDecide && !readFailed, c2OrderBound,
  });
}
