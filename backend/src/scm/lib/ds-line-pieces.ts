import { chunkIn } from './paginate-all';
import { scopeToCompanyId } from './companyScope';
import { isLiveReadyClaimStatus } from './ready-batch-claims';
import { compareBindPriority } from './hard-bound-batch-binding';
import { isDsBatch } from './dead-stock-tags';
import { canonicalVariantKey, computeVariantKey, effectiveSoDelivery } from '../shared';
import { loadSoWarehouseMastersOrThrow, resolveLineWarehouseId, type SoWarehouseMasters } from './so-warehouse';

/** A READY / PARTIAL order line of one bucket (company, warehouse, item, variant). */
export type DsPieceLine = { id: string; docNo: string; deliveryDate: string | null; need: number; pinned: string | null; hand: readonly string[] };
/** An open lot of the same bucket; `dsNo` null for a lot that is no DS number (a PO batch, un-batched stock). */
export type DsPieceLot = { dsNo: string | null; qty: number };
export type DsPiece = { dsNo: string; qty: number };

const byDsNo = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true });

/**
 * PURE. Which DS numbers each READY line of one bucket stands on (owner 2026-12-16).
 * allocated_batch_no carries only the first batch a line draws, so a qty-N line on
 * N one-piece DS lots names one of them. Every piece held by hand (`handHeld`: live
 * tag qty per DS number, whatever the state of its line) leaves the pool first and
 * only its own line may stand on it; then each line keeps the DS number it carries;
 * then, in binder priority (delivery date, order, line), lines take the remaining DS
 * pieces by DS number, but only as many as the bucket's other stock cannot cover, so
 * a line that may stand on PO stock is never given an invented DS number.
 */
export function dsPiecesOfLines(lines: readonly DsPieceLine[], lots: readonly DsPieceLot[], handHeld: ReadonlyMap<string, number>): Map<string, DsPiece[]> {
  const left = new Map<string, number>();
  const reserved = new Map<string, number>();
  let otherStock = 0;
  for (const l of lots) {
    const q = Math.max(0, Number(l.qty) || 0);
    if (l.dsNo && isDsBatch(l.dsNo)) left.set(l.dsNo, (left.get(l.dsNo) ?? 0) + q);
    else otherStock += q;
  }
  for (const [ds, have] of left) {
    const held = Math.min(have, Math.max(0, Number(handHeld.get(ds) ?? 0)));
    if (held > 0) { reserved.set(ds, held); left.set(ds, have - held); }
  }
  const out = new Map<string, DsPiece[]>();
  const got = new Map<string, number>();
  const give = (line: DsPieceLine, dsNo: string, max: number, from: Map<string, number> = left): number => {
    const have = from.get(dsNo) ?? 0;
    const take = Math.min(have, max, line.need - (got.get(line.id) ?? 0));
    if (take <= 0) return 0;
    from.set(dsNo, have - take);
    got.set(line.id, (got.get(line.id) ?? 0) + take);
    const mine = out.get(line.id) ?? [];
    const prev = mine.find((p) => p.dsNo === dsNo);
    if (prev) prev.qty += take; else mine.push({ dsNo, qty: take });
    out.set(line.id, mine);
    return take;
  };
  const ordered = [...lines].filter((l) => l.need > 0).sort((a, b) => compareBindPriority(a, b));
  for (const l of ordered) for (const ds of l.hand) give(l, ds, Infinity, reserved);
  for (const l of ordered) if (l.pinned && isDsBatch(l.pinned)) give(l, l.pinned, Infinity);
  const stillNeeded = ordered.reduce((n, l) => n + Math.max(0, l.need - (got.get(l.id) ?? 0)), 0);
  let dsBudget = Math.max(0, stillNeeded - otherStock);
  const free = [...left.keys()].sort(byDsNo);
  for (const l of ordered) {
    for (const ds of free) {
      if (dsBudget <= 0) break;
      dsBudget -= give(l, ds, dsBudget);
    }
  }
  for (const pieces of out.values()) pieces.sort((a, b) => byDsNo(a.dsNo, b.dsNo));
  return out;
}

/** Every DS number a line stands on, and the reverse: who stands on each DS number + item. */
export type DsLinePieces = {
  byLine: Map<string, DsPiece[]>;
  byDs: Map<string, Array<{ soItemId: string; soDocNo: string; qty: number }>>;
};
export const dsItemKey = (dsNo: string, itemCode: string): string => `${dsNo}\u0000${itemCode}`;

type LotRow = { batch_no: string | null; item_code: string; variant_key: string | null; warehouse_id: string; qty_remaining: number };
type LineRow = {
  id: string; doc_no: string; item_code: string | null; item_group: string | null; variants: Record<string, unknown> | null;
  stock_qty_ready: number | null; allocated_batch_no: string | null; warehouse_id: string | null;
  line_delivery_date: string | null; line_delivery_date_overridden: boolean | null;
};
type HeadRow = {
  doc_no: string; status: string | null; customer_delivery_date: string | null; amended_delivery_date: string | null;
  sales_location: string | null; customer_state: string | null;
};

/**
 * dsPiecesOfLines over every bucket of `itemCodes` that holds a DS lot, read
 * company-scoped. Throws on a failed read, so "unknown" is never read as "free".
 */
export async function loadDsLinePieces(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  companyId: number,
  itemCodes: readonly string[],
): Promise<DsLinePieces> {
  const empty: DsLinePieces = { byLine: new Map(), byDs: new Map() };
  const codes = [...new Set(itemCodes.filter(Boolean))];
  if (!codes.length) return empty;
  const lots = await chunkIn<LotRow>(codes, (b, f, t) => scopeToCompanyId(sb.from('v_inventory_lots_open')
    .select('batch_no, item_code, variant_key, warehouse_id, qty_remaining'), companyId).in('item_code', b).gt('qty_remaining', 0).order('item_code').order('id').range(f, t));
  if (lots.error) throw new Error(`DS piece lots read failed: ${lots.error.message}`);
  const bucketOf = (wh: string, code: string, vk: string): string => `${wh}\u0000${code}\u0000${canonicalVariantKey(vk)}`;
  const lotsBy = new Map<string, DsPieceLot[]>();
  const dsBuckets = new Set<string>();
  for (const l of lots.data) {
    const k = bucketOf(l.warehouse_id, l.item_code, l.variant_key ?? '');
    (lotsBy.get(k) ?? lotsBy.set(k, []).get(k)!).push({ dsNo: l.batch_no, qty: Number(l.qty_remaining) });
    if (l.batch_no && isDsBatch(l.batch_no)) dsBuckets.add(k);
  }
  if (!dsBuckets.size) return empty;
  const dsCodes = [...new Set([...dsBuckets].map((k) => k.split('\u0000')[1]!))];
  const lines = await chunkIn<LineRow>(dsCodes, (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_order_items')
    .select('id, doc_no, item_code, item_group, variants, stock_qty_ready, allocated_batch_no, warehouse_id, line_delivery_date, line_delivery_date_overridden'), companyId)
    .in('item_code', b).eq('cancelled', false).in('stock_status', ['READY', 'PARTIAL']).order('id').range(f, t));
  if (lines.error) throw new Error(`DS piece order lines read failed: ${lines.error.message}`);
  const heads = await chunkIn<HeadRow>([...new Set(lines.data.map((l) => l.doc_no))], (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_orders')
    .select('doc_no, status, customer_delivery_date, amended_delivery_date, sales_location, customer_state'), companyId).in('doc_no', b).order('doc_no').range(f, t));
  if (heads.error) throw new Error(`DS piece orders read failed: ${heads.error.message}`);
  const headBy = new Map(heads.data.filter((h) => isLiveReadyClaimStatus(h.status)).map((h) => [h.doc_no, h]));
  const hands = await chunkIn<{ ds_no: string; item_code: string; so_item_id: string | null; qty: number | null }>(dsCodes, (b, f, t) => scopeToCompanyId(sb.from('dead_stock_tags')
    .select('ds_no, item_code, so_item_id, qty'), companyId).in('item_code', b).eq('status', 'ACTIVE').not('so_item_id', 'is', null).order('ds_no').order('id').range(f, t));
  if (hands.error) throw new Error(`DS hand allocations read failed: ${hands.error.message}`);
  const handBy = new Map<string, string[]>();
  const handQty = new Map<string, number>();
  for (const h of hands.data) {
    if (!h.so_item_id) continue;
    (handBy.get(h.so_item_id) ?? handBy.set(h.so_item_id, []).get(h.so_item_id)!).push(h.ds_no);
    const hk = dsItemKey(h.ds_no, h.item_code);
    handQty.set(hk, (handQty.get(hk) ?? 0) + Math.max(0, Number(h.qty ?? 1)));
  }
  const masters: SoWarehouseMasters | null = lines.data.some((l) => !l.warehouse_id && headBy.has(l.doc_no))
    ? await loadSoWarehouseMastersOrThrow(sb, (q) => scopeToCompanyId(q, companyId))
    : null;

  const linesBy = new Map<string, DsPieceLine[]>();
  const docOf = new Map<string, string>();
  const codeOf = new Map<string, string>();
  for (const l of lines.data) {
    const head = headBy.get(l.doc_no);
    if (!head || !l.item_code) continue;
    const wh = l.warehouse_id ?? (masters ? resolveLineWarehouseId(null, head, masters) : null);
    if (!wh) continue;
    const vk = computeVariantKey(l.item_group ?? null, (l.variants ?? null) as Parameters<typeof computeVariantKey>[1]);
    const k = bucketOf(wh, l.item_code, vk);
    if (!dsBuckets.has(k)) continue;
    docOf.set(l.id, l.doc_no);
    codeOf.set(l.id, l.item_code);
    (linesBy.get(k) ?? linesBy.set(k, []).get(k)!).push({
      id: l.id, docNo: l.doc_no, need: Math.max(0, Number(l.stock_qty_ready ?? 0)), pinned: l.allocated_batch_no, hand: handBy.get(l.id) ?? [],
      deliveryDate: effectiveSoDelivery({ ...l, customer_delivery_date: head.customer_delivery_date, amended_delivery_date: head.amended_delivery_date }),
    });
  }
  const out: DsLinePieces = { byLine: new Map(), byDs: new Map() };
  for (const [k, ls] of linesBy) {
    const code = k.split('\u0000')[1]!;
    const bucketLots = lotsBy.get(k) ?? [];
    const handHeld = new Map(bucketLots.filter((l) => l.dsNo).map((l) => [l.dsNo!, handQty.get(dsItemKey(l.dsNo!, code)) ?? 0]));
    for (const [lineId, pieces] of dsPiecesOfLines(ls, bucketLots, handHeld)) {
      out.byLine.set(lineId, [...(out.byLine.get(lineId) ?? []), ...pieces]);
      for (const p of pieces) {
        const dk = dsItemKey(p.dsNo, codeOf.get(lineId)!);
        (out.byDs.get(dk) ?? out.byDs.set(dk, []).get(dk)!).push({ soItemId: lineId, soDocNo: docOf.get(lineId)!, qty: p.qty });
      }
    }
  }
  return out;
}

type ChipLike = { po: string | null; qty: number; kind: string; doc?: string | null; label?: string | null; placed?: unknown };

const dsOfChip = (ch: ChipLike): string | null => {
  if (ch.po && isDsBatch(ch.po)) return ch.po;
  if (ch.kind === 'adjustment' && ch.doc && isDsBatch(ch.doc)) return ch.doc;
  return null;
};

/**
 * PURE. A line's ready chips with its DS chips named from dsPiecesOfLines instead
 * of the FIFO guess. Only when both count the same DS units, so no qty is invented
 * or lost; any other chip (PO batch, un-batched stock) stays as it is. A chip keeps
 * the trail (placed) of the FIFO chip of the same DS number, and none otherwise.
 */
export function withDsPieces<C extends ChipLike>(chips: readonly C[], pieces: readonly DsPiece[]): C[] {
  if (!pieces.length) return [...chips];
  const dsChips = chips.filter((ch) => dsOfChip(ch) !== null);
  const fifoQty = dsChips.reduce((n, ch) => n + ch.qty, 0);
  const ownQty = pieces.reduce((n, p) => n + p.qty, 0);
  if (fifoQty !== ownQty || !dsChips.length) return [...chips];
  const named = pieces.map((p) => {
    const same = dsChips.find((ch) => dsOfChip(ch) === p.dsNo);
    if (same) return { ...same, qty: p.qty };
    const { placed: _drop, ...proto } = dsChips[0]!;
    return (proto.po && isDsBatch(proto.po) ? { ...proto, po: p.dsNo, qty: p.qty } : { ...proto, doc: p.dsNo, qty: p.qty }) as unknown as C;
  });
  return [...named, ...chips.filter((ch) => dsOfChip(ch) === null)];
}

type OrderLine = { id: string; item_code?: string | null; allocated_batch_no?: string | null; warehouse_id?: string | null };

/**
 * The item codes of one order worth a DS piece read: a line that carries a DS batch,
 * or one with an open DS lot of its item in its own warehouse (any warehouse when the
 * line inherits the order's). One read of DS lots only; an empty answer skips the rest.
 */
export async function orderDsItemCodes(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  companyId: number,
  items: readonly OrderLine[],
): Promise<string[]> {
  const codes = [...new Set(items.map((it) => it.item_code ?? '').filter(Boolean))];
  if (!codes.length) return [];
  const pinned = new Set(items.filter((it) => it.item_code && isDsBatch(it.allocated_batch_no)).map((it) => it.item_code!));
  const rest = codes.filter((c) => !pinned.has(c));
  if (!rest.length) return [...pinned];
  const { data, error } = await scopeToCompanyId(sb.from('v_inventory_lots_open')
    .select('batch_no, item_code, warehouse_id'), companyId).in('item_code', rest).gt('qty_remaining', 0).ilike('batch_no', '%DS%').limit(1000);
  if (error) throw new Error(`DS lot check failed: ${error.message}`);
  const found = new Set(pinned);
  for (const lot of (data ?? []) as Array<{ batch_no: string | null; item_code: string; warehouse_id: string }>) {
    if (!isDsBatch(lot.batch_no)) continue;
    if (items.some((it) => it.item_code === lot.item_code && (!it.warehouse_id || it.warehouse_id === lot.warehouse_id))) found.add(lot.item_code);
  }
  return [...found];
}

/** The DS pieces of one order's lines, for the detail and list payloads. Empty, with no further read, when no line can stand on a DS number. */
export async function loadOrderDsPieces(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  companyId: number | null,
  items: readonly OrderLine[],
): Promise<Map<string, DsPiece[]>> {
  if (companyId == null) return new Map();
  try {
    const codes = await orderDsItemCodes(sb, companyId, items);
    if (!codes.length) return new Map();
    const pieces = await loadDsLinePieces(sb, companyId, codes);
    const own = new Map<string, DsPiece[]>();
    for (const it of items) { const p = pieces.byLine.get(it.id); if (p?.length) own.set(it.id, p); }
    return own;
  } catch {
    return new Map();
  }
}

/** Names a line's DS chips by its own DS pieces (withDsPieces), in place. */
export function applyDsPieces<C extends ChipLike>(readyPos: Map<string, C[]>, byLine: ReadonlyMap<string, DsPiece[]>): void {
  for (const [id, own] of byLine) if (own.length) readyPos.set(id, withDsPieces(readyPos.get(id) ?? [], own));
}
