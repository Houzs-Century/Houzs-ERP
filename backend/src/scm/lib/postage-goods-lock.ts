import type { getSupabaseService } from '../../db/supabase';
import { isServiceLine } from '../shared';
import { scopeToCompanyId } from './companyScope';
import { resolveDoLineStock } from './do-line-warehouses';
import { chunkIn, paginateAll } from './paginate-all';
import { soRemainingByItemId } from './so-remaining-by-item';
import { unitsInStock } from './tms-postage-check';

type Sb = ReturnType<typeof getSupabaseService>;

/** Units a delivery is about to take. `lineRef` is any key that is unique in the call. */
export type TakenLine = { lineRef: string; soItemId: string | null; itemCode: string; itemGroup: string | null; qty: number };

/** `doId` is the DO that takes them, null before it exists. */
export type Taking = { doId: string | null; warehouseId: string | null; lines: readonly TakenLine[] };

export type PostageLockRefusal = { status: 409 | 503; body: { error: string; message: string } };

type WaitingDo = { id: string; do_number: string; warehouse_id: string | null };
type WaitingLine = { id: string; delivery_order_id: string; so_item_id: string | null; item_code: string; item_group: string | null; description: string | null; qty: number };

const MISSING_COLUMN = '42703';

async function waitingDos(sb: Sb, companyId: number): Promise<WaitingDo[]> {
  const read = await paginateAll<WaitingDo>((from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, warehouse_id'), companyId)
      .eq('delivery_type', 'POSTAGE').eq('status', 'DRAFT').not('courier_order_ref', 'is', null).order('id').range(from, to));
  if ((read.error as { code?: string } | null)?.code === MISSING_COLUMN) return [];
  if (read.error || read.truncated || !read.data) throw new Error('Could not read the postage DOs that wait for the courier');
  return read.data;
}

const sum = (lines: readonly { qty: number }[]): number => lines.reduce((n, l) => n + Number(l.qty), 0);

type Waiting = { dos: WaitingDo[]; lines: WaitingLine[] };

async function readWaiting(sb: Sb, companyId: number): Promise<Waiting> {
  const dos = await waitingDos(sb, companyId);
  const read = await chunkIn<WaitingLine>(dos.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('id, delivery_order_id, so_item_id, item_code, item_group, description, qty'), companyId)
      .in('delivery_order_id', batch).order('id').range(from, to));
  if (read.error || read.truncated) throw new Error('Could not read the goods that wait for the courier');
  return { dos, lines: read.data.filter((w) => Number(w.qty) > 0 && !isServiceLine({ itemGroup: w.item_group, itemCode: w.item_code })) };
}

const goodsOf = (taking: Taking) => taking.lines.filter((l) => l.qty > 0 && !isServiceLine({ itemGroup: l.itemGroup, itemCode: l.itemCode }));

async function judge(sb: Sb, companyId: number, { dos, lines }: Waiting, taking: Taking): Promise<string | null> {
  if (dos.some((d) => d.id === taking.doId)) return null;
  const goods = goodsOf(taking);
  const doOf = new Map(dos.map((d) => [d.id, d]));
  const codes = new Set(goods.map((l) => l.itemCode));
  const soItems = new Set(goods.flatMap((l) => l.soItemId ?? []));
  const waiting = lines.filter((w) => codes.has(w.item_code) || (w.so_item_id !== null && soItems.has(w.so_item_id)));
  if (waiting.length === 0) return null;

  const refuse = (held: readonly WaitingLine[]) => {
    const names = [...new Set(held.map((w) => doOf.get(w.delivery_order_id)!.do_number))].join(', ');
    return `${sum(held)} ${held[0]!.description?.trim() || held[0]!.item_code} set aside for postage: ${names} is waiting for the courier's answer. Try again when that DO is confirmed or cancelled.`;
  };

  const heldSoItems = [...new Set(waiting.flatMap((w) => w.so_item_id ?? []))].filter((id) => soItems.has(id));
  const remaining = await soRemainingByItemId(sb, heldSoItems);
  for (const soItemId of heldSoItems) {
    const held = waiting.filter((w) => w.so_item_id === soItemId);
    if (sum(goods.filter((l) => l.soItemId === soItemId)) > (remaining.get(soItemId) ?? 0) - sum(held)) return refuse(held);
  }

  const stock = await resolveDoLineStock(sb, goods.map((l) => ({ id: l.lineRef, so_item_id: l.soItemId, qty: l.qty })), taking.warehouseId, companyId, taking.doId);
  if (!stock.ok) throw new Error(stock.reason);
  const legs = goods.flatMap((l) => (stock.legs.get(l.lineRef) ?? []).map((leg) => ({ itemCode: l.itemCode, warehouseId: leg.warehouseId, qty: leg.qty })));
  const units = await unitsInStock(sb, companyId, dos.flatMap((d) => d.warehouse_id ?? []), [...new Set(waiting.map((w) => w.item_code))]);
  for (const { itemCode, warehouseId } of legs) {
    const held = waiting.filter((w) => w.item_code === itemCode && doOf.get(w.delivery_order_id)!.warehouse_id === warehouseId);
    if (held.length === 0) continue;
    const taken = sum(legs.filter((leg) => leg.itemCode === itemCode && leg.warehouseId === warehouseId));
    if (units(warehouseId, itemCode) - taken < sum(held)) return refuse(held);
  }
  return null;
}

/**
 * Goods of a postage DO that waits for the courier's answer are set aside (owner
 * 2026-12-24): no other DO, of the same SO or of another one, takes them until that
 * DO is confirmed or the courier has no order. The TMS marks the wait with
 * `courier_order_ref` on the DRAFT; a draft without it holds nothing.
 *
 * Null when the delivery leaves those goods alone. There is no "ship anyway". A
 * failed read is a 503, never "nothing is set aside". Two postage DOs that both
 * wait do not stop each other: contract endpoint 9 decides which one gets the goods.
 */
export async function postageLockRefusal(sb: Sb, companyId: number | null | undefined, taking: Taking): Promise<PostageLockRefusal | null> {
  if (companyId == null) return null;
  const [refusal] = await postageLockRefusals(sb, companyId, [taking]);
  return refusal ?? null;
}

/** `postageLockRefusal` for several deliveries, each judged on its own, in their order. */
export async function postageLockRefusals(sb: Sb, companyId: number, takings: readonly Taking[]): Promise<(PostageLockRefusal | null)[]> {
  if (takings.every((t) => goodsOf(t).length === 0)) return takings.map(() => null);
  try {
    const waiting = await readWaiting(sb, companyId);
    const messages = await Promise.all(takings.map((t) => judge(sb, companyId, waiting, t)));
    return messages.map((message) => (message === null ? null : { status: 409, body: { error: 'held_for_postage', message } }));
  } catch (e) {
    console.error('[postage-goods-lock] could not check the goods set aside for postage:', e);
    return takings.map(() => ({ status: 503, body: { error: 'stock_check_unavailable', message: 'Could not check the goods set aside for postage. Nothing was changed. Please try again.' } }));
  }
}

/** `postageLockRefusal` for a DO that is saved: a DO of migrated goods moves no stock and takes nothing. */
export async function savedDoLockRefusal(sb: Sb, companyId: number, doId: string): Promise<PostageLockRefusal | null> {
  const [head, lines] = await Promise.all([
    scopeToCompanyId(sb.from('delivery_orders').select('warehouse_id, migrated_no_stock').eq('id', doId), companyId).maybeSingle(),
    // company-scope: the DO above is read under the company, and an old line may carry no company_id of its own (do-confirm-preflight.ts).
    sb.from('delivery_order_items').select('id, so_item_id, item_code, item_group, qty').eq('delivery_order_id', doId),
  ]);
  if (head.error || lines.error) return { status: 503, body: { error: 'stock_check_unavailable', message: 'Could not read the delivery order. Nothing was changed. Please try again.' } };
  const d = head.data as { warehouse_id: string | null; migrated_no_stock: boolean | null } | null;
  if (!d || d.migrated_no_stock === true) return null;
  const own = lines.data as { id: string; so_item_id: string | null; item_code: string | null; item_group: string | null; qty: number | null }[];
  return postageLockRefusal(sb, companyId, {
    doId, warehouseId: d.warehouse_id,
    lines: own.map((l) => ({ lineRef: l.id, soItemId: l.so_item_id, itemCode: l.item_code ?? '', itemGroup: l.item_group, qty: Number(l.qty ?? 0) })),
  });
}
