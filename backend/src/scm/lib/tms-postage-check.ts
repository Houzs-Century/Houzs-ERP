import type { getSupabaseService } from '../../db/supabase';
import { isServiceLine } from '../shared';
import { DO_SHIPPED_STATES, doCountsAsDelivered } from '../shared/do-shipped-states';
import { soCanRaiseDo } from '../shared/so-deliverable-states';
import { scopeToCompanyId } from './companyScope';
import { findOverDeliveredUnlinkedItems } from './do-over-delivery';
import { attributeUnlinkedDoLines, type UnlinkedDoLine } from './do-unlinked-coverage';
import { itemCodeKey } from './do-unlinked-so-lines';
import { isDocumentHeld } from './document-hold';
import { ReadFailedError } from './failed-read-refusal';
import { loadLoanExits, loadLoanTakenByOtherDos, splitDoLineLegs, type DoLineLeg } from './loan-warehouse';
import { chunkIn } from './paginate-all';

type Sb = ReturnType<typeof getSupabaseService>;

/** The contract's `Refusal`: why one DO may not go to a courier, in words for staff. */
export type PostageRefusal = { error: string; message: string };

/** A DRAFT postage DO to check, with every SO it belongs to. */
export type CheckedDo = { id: string; do_number: string; on_hold: boolean; warehouse_id: string | null; soNumbers: readonly string[] };

/** One line of a checked DO. */
export type CheckedLine = {
  id: string;
  delivery_order_id: string;
  so_item_id: string | null;
  item_code: string;
  item_group: string | null;
  description: string | null;
  qty: number;
};

type SoLine = { id: string; doc_no: string; item_code: string; qty: number; warehouse_id: string | null; left: number };
type DoStatus = { id: string; status: string | null };

/** Why a cancelled DO may not go to a courier. */
export const cancelledRefusal = (doNumber: string): PostageRefusal => ({ error: 'wrong_status', message: `${doNumber} is cancelled.` });

const nameOf = (l: Pick<CheckedLine, 'description' | 'item_code'>): string => l.description?.trim() || l.item_code;

const add = (sums: Map<string, number>, key: string, qty: number): void => { sums.set(key, (sums.get(key) ?? 0) + qty); };

async function rows<T>(what: string, read: ReturnType<typeof chunkIn<T>>): Promise<T[]> {
  const r = await read;
  if (r.error) throw new ReadFailedError(what, r.error);
  if (r.truncated) throw new ReadFailedError(what, { message: 'too many rows' });
  return r.data;
}

const statusesOf = async (sb: Sb, table: 'delivery_orders' | 'delivery_returns', ids: readonly string[]) =>
  new Map((await rows<DoStatus>(table, chunkIn([...new Set(ids)], (batch, from, to) => sb.from(table).select('id, status').in('id', batch).order('id').range(from, to)))).map((r) => [r.id, r.status]));

async function deliveredElsewhere(sb: Sb, soLines: readonly Omit<SoLine, 'left'>[]): Promise<{ bySoItem: Map<string, number>; soItemOf: Map<string, string> }> {
  type Linked = { id: string; delivery_order_id: string; so_item_id: string; qty: number };
  type Header = DoStatus & { so_doc_no: string };
  type Unlinked = { id: string; delivery_order_id: string; item_code: string | null; qty: number };
  const [linked, headers] = await Promise.all([
    rows<Linked>('the DO lines', chunkIn(soLines.map((l) => l.id), (batch, from, to) =>
      sb.from('delivery_order_items').select('id, delivery_order_id, so_item_id, qty').in('so_item_id', batch).order('id').range(from, to))),
    rows<Header>('the DOs', chunkIn([...new Set(soLines.map((l) => l.doc_no))], (batch, from, to) =>
      sb.from('delivery_orders').select('id, so_doc_no, status').in('so_doc_no', batch).order('id').range(from, to))),
  ]);
  const liveHeader = new Map(headers.filter((h) => doCountsAsDelivered(h.status)).map((h) => [h.id, h.so_doc_no]));
  const [statuses, loose] = await Promise.all([
    statusesOf(sb, 'delivery_orders', linked.map((l) => l.delivery_order_id)),
    rows<Unlinked>('the DO lines', chunkIn([...liveHeader.keys()], (batch, from, to) =>
      sb.from('delivery_order_items').select('id, delivery_order_id, item_code, qty').is('so_item_id', null).in('delivery_order_id', batch).order('id').range(from, to))),
  ]);
  const bySoItem = new Map<string, number>();
  const soItemOf = new Map<string, string>();
  for (const l of linked) {
    if (!doCountsAsDelivered(statuses.get(l.delivery_order_id))) continue;
    soItemOf.set(l.id, l.so_item_id);
    add(bySoItem, l.so_item_id, Number(l.qty));
  }
  const unlinked = loose.map((l): UnlinkedDoLine => ({ id: l.id, docNo: liveHeader.get(l.delivery_order_id)!, itemCode: l.item_code, qty: Number(l.qty) }));
  const coverage = soLines.map((l) => ({ id: l.id, docNo: l.doc_no, itemCode: l.item_code, qty: Number(l.qty) }));
  for (const a of attributeUnlinkedDoLines(coverage, bySoItem, unlinked)) {
    soItemOf.set(a.doLineId, a.soItemId);
    add(bySoItem, a.soItemId, a.qty);
  }
  return { bySoItem, soItemOf };
}

async function leftOnSos(sb: Sb, companyId: number, soNumbers: readonly string[]): Promise<Map<string, SoLine>> {
  const soLines = await rows<Omit<SoLine, 'left'>>('the SO lines', chunkIn([...new Set(soNumbers)], (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no, item_code, qty, warehouse_id'), companyId).in('doc_no', batch).eq('cancelled', false).order('id').range(from, to)));
  const { bySoItem, soItemOf } = await deliveredElsewhere(sb, soLines);
  type Returned = { id: string; do_item_id: string; delivery_return_id: string; qty_returned: number };
  const returned = await rows<Returned>('the returns', chunkIn([...soItemOf.keys()], (batch, from, to) =>
    sb.from('delivery_return_items').select('id, do_item_id, delivery_return_id, qty_returned').in('do_item_id', batch).order('id').range(from, to)));
  const returns = await statusesOf(sb, 'delivery_returns', returned.map((r) => r.delivery_return_id));
  for (const r of returned) {
    if ((returns.get(r.delivery_return_id) ?? '').toUpperCase() !== 'CANCELLED') add(bySoItem, soItemOf.get(r.do_item_id)!, -Number(r.qty_returned));
  }
  return new Map(soLines.map((l) => [l.id, { ...l, left: Number(l.qty) - (bySoItem.get(l.id) ?? 0) }]));
}

/** The SOs among these that may not be delivered now, each with the reason. Throws when the read fails. */
export async function blockedSos(sb: Sb, companyId: number, soNumbers: readonly string[]): Promise<Map<string, string>> {
  const sos = await rows<{ doc_no: string; status: string | null; on_hold: boolean }>('the SOs', chunkIn([...new Set(soNumbers)], (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, status, on_hold'), companyId).in('doc_no', batch).order('doc_no').range(from, to)));
  const why = (s: (typeof sos)[number]) => (isDocumentHeld(s) ? 'on hold' : s.status?.toUpperCase() === 'DRAFT' ? 'still a draft' : String(s.status).toLowerCase());
  return new Map(sos.filter((s) => !soCanRaiseDo(s.status, s.on_hold)).map((s) => [s.doc_no, why(s)]));
}

type LegsOf = (d: CheckedDo, goods: readonly CheckedLine[], soLines: ReadonlyMap<string, SoLine>) => Map<string, DoLineLeg[]>;

async function shipLegs(sb: Sb, goods: readonly CheckedLine[]): Promise<LegsOf> {
  const loan = await loadLoanExits(sb, goods.flatMap((l) => l.so_item_id ?? []), DO_SHIPPED_STATES, new Map());
  if (!loan.ok) throw new Error(loan.reason);
  const loanWarehouses = [...new Set([...loan.exits.values()].map((e) => e.warehouseId))];
  const taken = await loadLoanTakenByOtherDos(sb, [...loan.exits.keys()], loanWarehouses, null);
  if (!taken.ok) throw new Error(taken.reason);
  return (d, own, soLines) => splitDoLineLegs(own.map((l) => ({
    id: l.id, soItemId: l.so_item_id, qty: l.qty, ownWarehouseId: (l.so_item_id && soLines.get(l.so_item_id)?.warehouse_id) || d.warehouse_id,
  })), loan.exits, taken.taken);
}

const stockKey = (warehouseId: string, itemCode: string): string => `${warehouseId}|${itemCode}`;

/** Units in stock per `warehouse|item`, over every spec of the item. Throws when the read fails. */
export async function unitsInStock(sb: Sb, companyId: number, warehouseIds: readonly string[], itemCodes: readonly string[]): Promise<(warehouseId: string, itemCode: string) => number> {
  const warehouses = [...new Set(warehouseIds)];
  const balances = warehouses.length === 0 ? [] : await rows<{ warehouse_id: string; item_code: string; qty: number }>('the stock', chunkIn([...new Set(itemCodes)], (batch, from, to) =>
    scopeToCompanyId(sb.from('inventory_balances').select('warehouse_id, item_code, qty'), companyId)
      .in('warehouse_id', warehouses).in('item_code', batch).order('item_code').order('warehouse_id').order('variant_key').range(from, to)));
  const units = new Map<string, number>();
  for (const b of balances) add(units, stockKey(b.warehouse_id, b.item_code), Number(b.qty));
  return (warehouseId, itemCode) => units.get(stockKey(warehouseId, itemCode)) ?? 0;
}

function goodsRefusal(own: readonly CheckedLine[], d: CheckedDo, soLines: ReadonlyMap<string, SoLine>): PostageRefusal | null {
  const asked = new Map<string, number>();
  const loose = new Map<string, number>();
  for (const l of own) {
    if (l.so_item_id) add(asked, l.so_item_id, l.qty);
    else add(loose, l.item_code, l.qty);
  }
  for (const [soItemId, qty] of asked) {
    const line = own.find((l) => l.so_item_id === soItemId)!;
    const so = soLines.get(soItemId);
    if (!so) return { error: 'so_line_missing', message: `${nameOf(line)} on ${d.do_number} is no longer on its SO.` };
    if (qty <= so.left) continue;
    const rest = so.left > 0 ? `${so.left} ${nameOf(line)} left to deliver, and ${d.do_number} has ${qty}.` : `no ${nameOf(line)} left to deliver.`;
    return { error: 'over_remaining', message: `${so.doc_no} has ${rest}` };
  }
  const open = new Map<string, number>();
  for (const so of soLines.values()) {
    const key = itemCodeKey(so.item_code);
    if (key && d.soNumbers.includes(so.doc_no)) add(open, key, so.left - (asked.get(so.id) ?? 0));
  }
  const over = findOverDeliveredUnlinkedItems(loose, open).at(0);
  if (over === undefined) return null;
  return { error: 'over_remaining', message: `${d.soNumbers.join(', ')} has no ${nameOf(own.find((l) => l.item_code === over)!)} left to deliver.` };
}

/**
 * Why each of these DRAFT postage DOs may not go to a courier now, by DO id; a DO
 * that may go is not in the answer. Contract endpoints 1 (`cannotShip`) and 9 both
 * ask this. Each DO is judged on its own: what other DOs already took from the SO
 * (drafts take nothing) and what its warehouse holds. The courier collects at the
 * DO's warehouse, so goods that now leave from another one are refused, as in
 * endpoint 4. So is a DO on hold, or one with goods of an SO that endpoint 4 would
 * not draft from (on hold, closed, cancelled). The TMS cancels the courier order on a refusal, so a failed read
 * throws and is never a refusal.
 */
export async function postageRefusals(sb: Sb, companyId: number, dos: readonly CheckedDo[], lines: readonly CheckedLine[]): Promise<Map<string, PostageRefusal>> {
  const refusals = new Map<string, PostageRefusal>();
  if (dos.length === 0) return refusals;
  const ownOf = new Map(dos.map((d) => [d.id, lines.filter((l) => l.delivery_order_id === d.id && l.qty > 0)]));
  const goods = [...ownOf.values()].flat().filter((l) => !isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code }));
  const soNumbers = dos.flatMap((d) => d.soNumbers);
  const [soLines, blocked, legsOf, inStock] = await Promise.all([
    leftOnSos(sb, companyId, soNumbers),
    blockedSos(sb, companyId, soNumbers),
    shipLegs(sb, goods),
    unitsInStock(sb, companyId, dos.flatMap((d) => d.warehouse_id ?? []), goods.map((l) => l.item_code)),
  ]);
  const judge = (d: CheckedDo): PostageRefusal | null => {
    const own = ownOf.get(d.id)!;
    if (own.length === 0) return { error: 'no_goods', message: `${d.do_number} has no goods on it.` };
    if (!d.warehouse_id) return { error: 'no_warehouse', message: `${d.do_number} has no sending warehouse.` };
    if (d.on_hold) return { error: 'do_on_hold', message: `${d.do_number} is on hold.` };
    const stopped = d.soNumbers.find((n) => blocked.has(n));
    if (stopped) return { error: 'so_not_deliverable', message: `${stopped} is ${blocked.get(stopped)}, and ${d.do_number} has goods of it.` };
    const taken = goodsRefusal(own, d, soLines);
    if (taken) return taken;
    const ownGoods = goods.filter((l) => l.delivery_order_id === d.id);
    const legs = legsOf(d, ownGoods, soLines);
    const elsewhere = ownGoods.find((l) => (legs.get(l.id) ?? []).some((leg) => leg.warehouseId !== d.warehouse_id));
    if (elsewhere) return { error: 'warehouse_mismatch', message: `${nameOf(elsewhere)} on ${d.do_number} now leaves from another warehouse than the one the courier collects from.` };
    const needed = new Map<string, number>();
    for (const l of ownGoods) add(needed, l.item_code, l.qty);
    for (const [itemCode, qty] of needed) {
      const units = Math.max(0, inStock(d.warehouse_id, itemCode));
      if (units < qty) return { error: 'short_stock', message: `${d.do_number} needs ${qty} ${nameOf(ownGoods.find((l) => l.item_code === itemCode)!)}, and its warehouse has ${units}.` };
    }
    return null;
  };
  for (const d of dos) {
    const refusal = judge(d);
    if (refusal) refusals.set(d.id, refusal);
  }
  return refusals;
}
