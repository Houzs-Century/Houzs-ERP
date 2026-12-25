/* Which open sales orders a stock-PO receipt serves (owner, 2026-10-18/19).
   A PO raised for stock has no sales-order line, so the lead-time figures had
   no customer date for it (3 of 187 mattress receipts in October). MRP decides
   which order a receipt serves but keeps nothing; this keeps it, with MRP's
   rule: the receipt goes to the open orders of the same item that existed when
   it arrived, earliest delivery date first.

   - recordReceiptAssignments: at goods-receipt time (postGrnAndRollup), writes
     the assignment to scm.po_receipt_so_assignments — exact from then on.
   - allocateReceipts: the same rule, pure, also used to ESTIMATE receipts that
     arrived before the table existed (routes/procurement-overview.ts).

   A receipt serves only an order line of the same spec (owner 2026-12-18:
   HC-PO-2612-060's PC151-14 / divan 10" bed was put against HC-SO-009778's
   PC151-03 / divan 8" line); a side with no spec recorded matches any.

   An order line bought for its own customer (a PO line carries it) is not
   stock demand and is left out; a line already delivered before the receipt,
   or already given to an earlier receipt, is not open. */
import { scopeToCompanyId } from './companyScope';
import { chunkIn, inList, paginateAll } from './paginate-all';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { SO_TERMINAL_STATES, SO_TERMINAL_STATES_PGREST } from '../shared/so-terminal-states';
import { canonicalVariantKey, computeVariantKey, type VariantAttrs } from '../shared';

export interface StockReceipt { key: string; grnId: string; poItemId: string; itemCode: string; variantKey: string; qty: number; receivedAt: string }
export interface DemandLine {
  soItemId: string; soDocNo: string; itemCode: string; variantKey: string; soDate: string; needDate: string | null; qty: number;
  delivered: Array<{ date: string; qty: number }>;
  assigned: number;
}
export interface Assignment { key: string; grnId: string; poItemId: string; soItemId: string; soDocNo: string; itemCode: string; qty: number; needDate: string | null; receivedAt: string }

/** How far ahead a receipt reaches: goods that just came in serve the orders
 *  due within this many days (or already overdue), not one due months away. */
export const RECEIPT_HORIZON_DAYS = 60;

/** The canonical spec key of a line, '' when no spec is recorded. */
export function receiptVariantKey(itemGroup: unknown, variants: unknown): string {
  return canonicalVariantKey(computeVariantKey(itemGroup == null ? null : String(itemGroup), (variants ?? null) as VariantAttrs | null));
}

/** Same spec, or a side with no spec recorded (legacy lines carry none). */
export function sameSpec(a: string, b: string): boolean {
  return a === '' || b === '' || a === b;
}

/** MRP's rule over receipts in date order: each takes the open order lines of
 *  its item and spec that existed on its day and have a delivery date no further than
 *  the horizon, earliest delivery date first. An order with no delivery date
 *  gives no customer date and is not assigned. */
export function allocateReceipts(receipts: StockReceipt[], demand: DemandLine[]): Assignment[] {
  const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const taken = new Map<string, number>(demand.map((d) => [d.soItemId, d.assigned]));
  const byItem = new Map<string, DemandLine[]>();
  for (const d of demand) byItem.set(d.itemCode, [...(byItem.get(d.itemCode) ?? []), d]);
  for (const ds of byItem.values()) ds.sort((a, b) => (a.needDate ?? '9999').localeCompare(b.needDate ?? '9999') || a.soDate.localeCompare(b.soDate));
  const out: Assignment[] = [];
  for (const r of [...receipts].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))) {
    let left = r.qty;
    for (const d of byItem.get(r.itemCode) ?? []) {
      if (left <= 0) break;
      if (!sameSpec(r.variantKey, d.variantKey)) continue;
      if (d.soDate > r.receivedAt || !d.needDate || d.needDate > plus(r.receivedAt, RECEIPT_HORIZON_DAYS)) continue;
      const shipped = d.delivered.filter((x) => x.date < r.receivedAt).reduce((a, x) => a + x.qty, 0);
      const open = d.qty - shipped - (taken.get(d.soItemId) ?? 0);
      if (open <= 0) continue;
      const q = Math.min(open, left);
      left -= q; taken.set(d.soItemId, (taken.get(d.soItemId) ?? 0) + q);
      out.push({ key: r.key, grnId: r.grnId, poItemId: r.poItemId, soItemId: d.soItemId, soDocNo: d.soDocNo, itemCode: r.itemCode, qty: q, needDate: d.needDate, receivedAt: r.receivedAt });
    }
  }
  return out;
}

type Row = Record<string, unknown>;
const day = (v: unknown) => (v == null ? null : String(v).slice(0, 10));
const num = (v: unknown) => Number(v ?? 0) || 0;

/** The open stock demand for these items: order lines not cancelled, on live
 *  orders, not bought for their customer, with what has shipped and what is
 *  already assigned. `asOf` = only orders that existed by then.
 *  `history`: also orders since delivered or closed — for estimating past
 *  receipts, when those orders were still open; never cancelled or draft. */
export async function loadStockDemand(sb: any, companyId: number, itemCodes: string[], asOf: string, history: boolean): Promise<DemandLine[]> {
  if (!itemCodes.length) return [];
  const terminal = history ? inList(['CANCELLED', 'DRAFT']) : SO_TERMINAL_STATES_PGREST;
  const lines = await chunkIn<Row>(itemCodes, (b, f, t) => scopeToCompanyId(sb.from('mfg_sales_order_items')
    .select('id, doc_no, item_code, item_group, variants, qty, so:mfg_sales_orders!inner(status, so_date, customer_delivery_date, amended_delivery_date), dos:delivery_order_items(qty, do:delivery_orders(status, do_date))')
    .filter('item_code', 'in', inList(b)).eq('cancelled', false).not('so.status', 'in', terminal).lte('so.so_date', asOf), companyId).order('id').range(f, t));
  if (lines.error) throw new Error(`order lines: ${lines.error.message}`);
  const soOf = (r: Row) => (Array.isArray(r.so) ? r.so[0] : r.so) as Row | null;
  const live = lines.data.filter((r) => !!soOf(r));
  const ids = live.map((r) => String(r.id));
  const idSet = new Set(ids);
  const byIds = async (table: string, select: string) => {
    if (ids.length <= 2000) return chunkIn<Row>(ids, (b, f, t) => scopeToCompanyId(sb.from(table).select(select).in('so_item_id', b), companyId).order('id').range(f, t));
    const all = await paginateAll<Row>((f, t) => scopeToCompanyId(sb.from(table).select(select).not('so_item_id', 'is', null), companyId).order('id').range(f, t));
    return { error: all.error, data: (all.data ?? []).filter((r) => idSet.has(String(r.so_item_id))) };
  };
  const bought = await byIds('purchase_order_items', 'so_item_id');
  if (bought.error) throw new Error(`PO lines for orders: ${bought.error.message}`);
  const boughtFor = new Set(bought.data.map((r) => String(r.so_item_id)));
  const done = await byIds('po_receipt_so_assignments', 'so_item_id, qty');
  if (done.error) throw new Error(`stored assignments: ${done.error.message}`);
  const deliveredOf = new Map<string, Array<{ date: string; qty: number }>>();
  for (const r of live) {
    for (const l of (r.dos ?? []) as Row[]) {
      const d = (Array.isArray(l.do) ? l.do[0] : l.do) as Row | null;
      if (!d || !doCountsAsDelivered(String(d.status ?? ''))) continue;
      deliveredOf.set(String(r.id), [...(deliveredOf.get(String(r.id)) ?? []), { date: day(d.do_date) ?? '0000', qty: num(l.qty) }]);
    }
  }
  const assignedOf = new Map<string, number>();
  for (const a of done.data) assignedOf.set(String(a.so_item_id), (assignedOf.get(String(a.so_item_id)) ?? 0) + num(a.qty));
  const closed = new Set<string>(SO_TERMINAL_STATES);
  return live.filter((r) => !boughtFor.has(String(r.id))).map((r) => {
    const so = soOf(r) as Row;
    const needDate = day(so.amended_delivery_date) ?? day(so.customer_delivery_date);
    const dos = deliveredOf.get(String(r.id)) ?? [];
    const delivered = dos.length || !closed.has(String(so.status)) ? dos : [{ date: needDate ?? (day(so.so_date) as string), qty: num(r.qty) }];
    return {
      soItemId: String(r.id), soDocNo: String(r.doc_no), itemCode: String(r.item_code), variantKey: receiptVariantKey(r.item_group, r.variants), soDate: day(so.so_date) as string,
      needDate, qty: num(r.qty), delivered, assigned: assignedOf.get(String(r.id)) ?? 0,
    };
  });
}

/** At goods-receipt time: assign this receipt's stock-PO lines and keep it. */
export async function recordReceiptAssignments(sb: any, grnId: string, companyId: number): Promise<number> {
  const { data: grn, error: gErr } = await scopeToCompanyId(sb.from('grns').select('id, received_at').eq('id', grnId), companyId).maybeSingle();
  if (gErr || !grn) throw new Error(`goods receipt: ${gErr?.message ?? 'not found'}`);
  const { data: items, error: iErr } = await scopeToCompanyId(sb.from('grn_items').select('purchase_order_item_id, item_code, item_group, variants, qty_accepted').eq('grn_id', grnId), companyId);
  if (iErr) throw new Error(`goods receipt lines: ${iErr.message}`);
  const poItemIds = [...new Set(((items ?? []) as Row[]).map((r) => r.purchase_order_item_id).filter(Boolean).map(String))];
  if (!poItemIds.length) return 0;
  const { data: poItems, error: pErr } = await scopeToCompanyId(sb.from('purchase_order_items').select('id, so_item_id').in('id', poItemIds), companyId);
  if (pErr) throw new Error(`PO lines: ${pErr.message}`);
  const stockPo = new Set(((poItems ?? []) as Row[]).filter((p) => !p.so_item_id).map((p) => String(p.id)));
  const receivedAt = day(grn.received_at) as string;
  const receipts: StockReceipt[] = ((items ?? []) as Row[])
    .filter((r) => r.purchase_order_item_id && stockPo.has(String(r.purchase_order_item_id)) && r.item_code && num(r.qty_accepted) > 0)
    .map((r) => ({ key: `${grnId}|${String(r.purchase_order_item_id)}`, grnId, poItemId: String(r.purchase_order_item_id), itemCode: String(r.item_code), variantKey: receiptVariantKey(r.item_group, r.variants), qty: num(r.qty_accepted), receivedAt }));
  if (!receipts.length) return 0;
  const demand = await loadStockDemand(sb, companyId, [...new Set(receipts.map((r) => r.itemCode))], receivedAt, false);
  const rows = allocateReceipts(receipts, demand).map((a) => ({
    company_id: companyId, grn_id: a.grnId, purchase_order_item_id: a.poItemId, so_item_id: a.soItemId, so_doc_no: a.soDocNo,
    item_code: a.itemCode, qty: a.qty, need_date: a.needDate, received_at: a.receivedAt,
  }));
  if (!rows.length) return 0;
  const { error } = await sb.from('po_receipt_so_assignments').upsert(rows, { onConflict: 'grn_id,purchase_order_item_id,so_item_id' });
  if (error) throw new Error(`write assignments: ${error.message}`);
  return rows.length;
}
