import { chunkIn } from './paginate-all';
import { scopeToCompanyId, type CompanyScopeCtx } from './companyScope';
import { isBoundLineForCompany } from './so-stock-allocation';
import { HARD_BOUND_COMPANY_ID } from './binding-mode';
import { isLiveReadyClaimStatus, readyBatchClaims } from './ready-batch-claims';
import { heldUnits, holdsSupply, linkedPoUnits, loadSupplyHolders } from './hard-bound-batch-binding';
import { computeVariantKey, type VariantAttrs } from '../shared';
import { isDsBatch } from './dead-stock-tags';
import { loadDsLinePieces } from './ds-line-pieces';
import { isDsSetBatch } from './ds-sofa-sets';
import type { HouzsUnits } from './procurement-period';

/** One live order line standing on units of a batch of an item. */
export type HeldClaim = { soItemId: string; soDocNo: string; batchNo: string; itemCode: string; qty: number };

export type HeldGoods = Map<string, { qty: number; soDocNo: string }>;

export const heldKey = (batchNo: string, itemCode: string): string => `${batchNo}\u0000${itemCode}`;

/** PURE. Units of each batch + item that live order lines stand on (owner
 *  2026-12-16: hard-bound goods are untouchable, so they are never dead stock
 *  and never get a DS number). A line seen both as READY-pinned and as its own
 *  PO's goods counts once, at the larger qty. */
export function heldByBatch(claims: readonly HeldClaim[]): HeldGoods {
  const perLine = new Map<string, HeldClaim>();
  for (const cl of claims) {
    const k = `${cl.soItemId}\u0000${heldKey(cl.batchNo, cl.itemCode)}`;
    const prev = perLine.get(k);
    if (!prev || cl.qty > prev.qty) perLine.set(k, cl);
  }
  const out: HeldGoods = new Map();
  for (const cl of perLine.values()) {
    if (cl.qty <= 0) continue;
    const k = heldKey(cl.batchNo, cl.itemCode);
    const g = out.get(k) ?? { qty: 0, soDocNo: cl.soDocNo };
    g.qty += cl.qty;
    out.set(k, g);
  }
  return out;
}

type PoRow = { id: string; po_number: string; status: string | null };
type PoItemRow = { id: string; purchase_order_id: string; item_code: string | null; item_group: string | null; variants: unknown; qty: number | null; received_qty: number | null; so_item_id: string | null };
type SliceRow = { purchase_order_item_id: string; so_item_id: string | null; qty: number | null };
type SoLineRow = { id: string; doc_no: string; item_group: string | null; item_code: string | null; qty: number | null; cancelled: boolean | null; c2_order_bound: boolean | null };

/** Live company-bound order lines (isBoundLineForCompany) whose own PO is one
 *  of `batchNos`: each holds what its PO line brought in, capped at the line's
 *  qty. Allocation slices replace a PO line's own so_item_id. Throws on a
 *  failed read, so "unknown" is never read as "free". */
export async function boundPoClaims(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  companyId: number,
  batchNos: readonly (string | null)[],
): Promise<HeldClaim[]> {
  const wanted = [...new Set(batchNos.filter((b): b is string => !!b && !isDsBatch(b)))];
  if (!wanted.length) return [];
  const pos = await chunkIn<PoRow>(wanted, (b, f, t) => scopeToCompanyId(sb.from('purchase_orders').select('id, po_number, status'), companyId).in('po_number', b).order('id').range(f, t));
  if (pos.error) throw new Error(`bound PO read failed: ${pos.error.message}`);
  const poById = new Map(pos.data.map((p) => [p.id, p]));
  if (!poById.size) return [];
  const items = await chunkIn<PoItemRow>([...poById.keys()], (b, f, t) => scopeToCompanyId(sb.from('purchase_order_items').select('id, purchase_order_id, item_code, item_group, variants, qty, received_qty, so_item_id'), companyId).in('purchase_order_id', b).order('id').range(f, t));
  if (items.error) throw new Error(`bound PO line read failed: ${items.error.message}`);
  const slices = await chunkIn<SliceRow>(items.data.map((i) => i.id), (b, f, t) => scopeToCompanyId(sb.from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id, qty'), companyId).in('purchase_order_item_id', b).order('id').range(f, t));
  if (slices.error) throw new Error(`bound PO slice read failed: ${slices.error.message}`);
  const links: Array<{ item: PoItemRow; soItemId: string; cap: number }> = [];
  for (const it of items.data) {
    const own = slices.data.filter((s) => s.purchase_order_item_id === it.id);
    if (own.length) { for (const s of own) if (s.so_item_id) links.push({ item: it, soItemId: s.so_item_id, cap: Math.max(0, Number(s.qty ?? 0)) }); }
    else if (it.so_item_id) links.push({ item: it, soItemId: it.so_item_id, cap: Infinity });
  }
  if (!links.length) return [];
  const lineIds = [...new Set(links.map((l) => l.soItemId))];
  const lines = await chunkIn<SoLineRow>(lineIds, (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no, item_group, item_code, qty, cancelled, c2_order_bound'), companyId).in('id', b).order('id').range(f, t));
  if (lines.error) throw new Error(`bound order line read failed: ${lines.error.message}`);
  const houzs = companyId === HARD_BOUND_COMPANY_ID;
  const holders = houzs ? await loadSupplyHolders(sb, companyId, lineIds) : new Map();
  let live: Set<string> | null = null;
  if (!houzs) {
    const heads = await chunkIn<{ doc_no: string; status: string | null }>([...new Set(lines.data.map((l) => l.doc_no))], (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, status'), companyId).in('doc_no', b).order('doc_no').range(f, t));
    if (heads.error) throw new Error(`bound order read failed: ${heads.error.message}`);
    live = new Set(heads.data.filter((h) => isLiveReadyClaimStatus(h.status)).map((h) => h.doc_no));
  }
  const lineById = new Map(lines.data.map((l) => [l.id, l]));
  const owedLeft = new Map<string, number>();
  const out: HeldClaim[] = [];
  for (const l of links) {
    const line = lineById.get(l.soItemId);
    const po = poById.get(l.item.purchase_order_id);
    if (!line || !po) continue;
    if (!isBoundLineForCompany(companyId, line.item_group, line.item_code, line.c2_order_bound)) continue;
    if ((line.item_code ?? '').trim() !== (l.item.item_code ?? '').trim()) continue;
    if (live) {
      if (line.cancelled || !live.has(line.doc_no)) continue;
      const qty = Math.min(l.cap, Number(l.item.received_qty ?? 0), linkedPoUnits(po.status, l.item.qty, l.item.received_qty), Math.max(0, Number(line.qty ?? 0)));
      if (qty > 0) out.push({ soItemId: line.id, soDocNo: line.doc_no, batchNo: po.po_number, itemCode: line.item_code!.trim(), qty });
      continue;
    }
    const holder = holders.get(line.id);
    const poVk = computeVariantKey(l.item.item_group, (l.item.variants ?? null) as VariantAttrs | null);
    const owed = owedLeft.get(line.id) ?? holder?.stillOwed ?? Math.max(0, Number(line.qty ?? 0));
    const qty = heldUnits(holdsSupply(holder, poVk), Math.min(l.cap, Number(l.item.received_qty ?? 0), linkedPoUnits(po.status, l.item.qty, l.item.received_qty)), owed);
    owedLeft.set(line.id, owed - qty);
    if (qty > 0) out.push({ soItemId: line.id, soDocNo: line.doc_no, batchNo: po.po_number, itemCode: line.item_code!.trim(), qty });
  }
  return out;
}

/** READY pins (DS lots included) plus own-PO bindings on `batchNos`, folded by heldByBatch. */
export async function heldGoods(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  c: CompanyScopeCtx,
  companyId: number,
  batchNos: readonly (string | null)[],
): Promise<HeldGoods> {
  const batches = [...new Set(batchNos.filter((b): b is string => !!b))];
  const [ready, bound, ds] = await Promise.all([readyBatchClaims(sb, c, batches), boundPoClaims(sb, companyId, batches), dsLineClaims(sb, companyId, batches)]);
  const readyClaims = ready.filter((r) => !isDsBatch(r.batchNo)).map((r) => ({ soItemId: r.soItemId, soDocNo: r.soDocNo, batchNo: r.batchNo, itemCode: r.itemCode, qty: r.qty }));
  return heldByBatch([...readyClaims, ...bound, ...ds]);
}

/** The DS lots among `batchNos` that READY lines stand on, as dsPiecesOfLines counts them (one line may stand on several one-piece DS lots). */
export async function dsLineClaims(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  companyId: number,
  batchNos: readonly string[],
): Promise<HeldClaim[]> {
  const dsNos = [...new Set(batchNos.filter((b) => isDsBatch(b)))];
  if (!dsNos.length) return [];
  const lots = await chunkIn<{ item_code: string }>(dsNos, (b, f, t) => scopeToCompanyId(sb.from('v_inventory_lots_open').select('item_code'), companyId).in('batch_no', b).gt('qty_remaining', 0).order('item_code').order('id').range(f, t));
  if (lots.error) throw new Error(`DS lot read failed: ${lots.error.message}`);
  const pieces = await loadDsLinePieces(sb, companyId, lots.data.map((l) => l.item_code));
  const wanted = new Set(dsNos);
  const out: HeldClaim[] = [];
  for (const [k, standing] of pieces.byDs) {
    const [dsNo, itemCode] = k.split('\u0000') as [string, string];
    if (!wanted.has(dsNo)) continue;
    for (const st of standing) out.push({ soItemId: st.soItemId, soDocNo: st.soDocNo, batchNo: dsNo, itemCode, qty: st.qty });
  }
  return out;
}

/** PURE. The order a refused DS request names: the first held batch of the
 *  item among `batches`, or null when none of them is held. */
export function heldOrderOf(held: HeldGoods, itemCode: string, batches: readonly (string | null)[]): { batchNo: string; soDocNo: string } | null {
  for (const b of batches) {
    if (!b) continue;
    const h = held.get(heldKey(b, itemCode));
    if (h) return { batchNo: b, soDocNo: h.soDocNo };
  }
  return null;
}

/** One open lot, its warehouse given as the key the stock rows use. */
export type UnitLot = { warehouse: string; itemCode: string; variantKey: string; batchNo: string | null; qty: number; damaged: boolean };

/** PURE. Per `warehouse|item|variant`, the units live orders hold and the free
 *  units with a DS number (a DS lot or a DS sofa-set lot). Held units of a batch
 *  are taken from its lots in the order given. A DAMAGED DS piece is never
 *  supply, so it counts as neither. */
export function houzsUnitsByRow(lots: readonly UnitLot[], held: HeldGoods): Map<string, HouzsUnits> {
  const left = new Map([...held].map(([k, v]) => [k, v.qty]));
  const out = new Map<string, HouzsUnits>();
  for (const l of lots) {
    if (l.qty <= 0) continue;
    const k = `${l.warehouse}|${l.itemCode}|${l.variantKey}`;
    const g = out.get(k) ?? { held: 0, ds: 0 };
    const hk = l.batchNo ? heldKey(l.batchNo, l.itemCode) : null;
    const onOrder = hk ? Math.min(left.get(hk) ?? 0, l.qty) : 0;
    if (hk && onOrder > 0) left.set(hk, (left.get(hk) ?? 0) - onOrder);
    g.held += onOrder;
    if (!l.damaged && (isDsBatch(l.batchNo) || isDsSetBatch(l.batchNo))) g.ds += l.qty - onOrder;
    out.set(k, g);
  }
  return out;
}
