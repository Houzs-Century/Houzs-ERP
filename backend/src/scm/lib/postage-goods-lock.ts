import type { getSupabaseService } from '../../db/supabase';
import { isServiceLine } from '../shared';
import { DO_SHIPPED_STATES } from '../shared/do-shipped-states';
import { scopeToCompanyId } from './companyScope';
import { loanUnitsLeft, resolveDoLineStock } from './do-line-warehouses';
import { chunkIn, paginateAll } from './paginate-all';
import { soRemainingByItemId } from './so-remaining-by-item';
import { unitsInStock } from './tms-postage-check';

type Sb = ReturnType<typeof getSupabaseService>;

/** Units a delivery is about to take. `lineRef` is any key that is unique in the call. */
export type TakenLine = { lineRef: string; soItemId: string | null; itemCode: string; itemGroup: string | null; qty: number };

/** `doId` is the DO that takes them, null before it exists. */
export type Taking = { doId: string | null; warehouseId: string | null; lines: readonly TakenLine[] };

export type PostageLockRefusal = { status: 409 | 503; body: { error: string; message: string; companyId?: number; item?: string; qty?: number; waitingDos?: { id: string; doNumber: string }[] } };

type WaitingDo = { id: string; do_number: string; warehouse_id: string | null };
type WaitingLine = { id: string; delivery_order_id: string; so_item_id: string | null; item_code: string; item_group: string | null; description: string | null; qty: number };

const MISSING_COLUMN = '42703';

async function waitingDos(sb: Sb, companyId: number): Promise<WaitingDo[]> {
  const read = await paginateAll<WaitingDo & { courier_status: string | null }>((from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, warehouse_id, courier_status'), companyId)
      .eq('delivery_type', 'POSTAGE').eq('status', 'DRAFT').not('courier_order_ref', 'is', null).order('id').range(from, to));
  if ((read.error as { code?: string } | null)?.code === MISSING_COLUMN) return [];
  if (read.error || read.truncated || !read.data) throw new Error('Could not read the postage DOs that wait for the courier');
  return read.data.filter((d) => d.courier_status !== 'CANCELLED');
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

type PlacedLine = { itemCode: string; warehouseId: string | null; qty: number };
type Held = PostageLockRefusal['body'];

const NAMED_DOS = 2;
const NAME_LENGTH = 40;

function refuse(companyId: number, held: readonly WaitingLine[], doOf: ReadonlyMap<string, WaitingDo>): Held {
  const waitingDos = [...new Set(held.map((w) => w.delivery_order_id))].map((id) => ({ id, doNumber: doOf.get(id)!.do_number }));
  const full = held[0]!.description?.trim() || held[0]!.item_code;
  const name = full.length > NAME_LENGTH ? `${full.slice(0, NAME_LENGTH - 3).trimEnd()}...` : full;
  const more = waitingDos.length - NAMED_DOS;
  const numbers = `${waitingDos.slice(0, NAMED_DOS).map((d) => d.doNumber).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  const rest = waitingDos.length === 1
    ? "is waiting for the courier's answer. Try again when that DO is confirmed or cancelled."
    : "are waiting for the courier's answer. Try again when they are confirmed or cancelled.";
  return { error: 'held_for_postage', message: `${sum(held)} ${name} set aside for postage: ${numbers} ${rest}`, companyId, item: full, qty: sum(held), waitingDos };
}

async function judgeAll(sb: Sb, companyId: number, takings: readonly Taking[], place: (taking: Taking) => Promise<PlacedLine[]>): Promise<(Held | null)[]> {
  const { dos, lines } = await readWaiting(sb, companyId);
  const doOf = new Map(dos.map((d) => [d.id, d]));
  const asked = await Promise.all(takings.map(async (taking) => {
    const goods = goodsOf(taking);
    const codes = new Set(goods.map((l) => l.itemCode));
    const soItems = new Set(goods.flatMap((l) => l.soItemId ?? []));
    const waiting = taking.doId !== null && doOf.has(taking.doId) ? []
      : lines.filter((w) => codes.has(w.item_code) || (w.so_item_id !== null && soItems.has(w.so_item_id)));
    return waiting.length === 0 ? null : { goods, waiting, heldSoItems: [...new Set(waiting.flatMap((w) => w.so_item_id ?? []))].filter((id) => soItems.has(id)), legs: await place(taking) };
  }));
  const touched = asked.filter((a) => a !== null);
  if (touched.length === 0) return takings.map(() => null);
  const [remaining, units] = await Promise.all([
    soRemainingByItemId(sb, touched.flatMap((a) => a.heldSoItems)),
    unitsInStock(sb, companyId, dos.flatMap((d) => d.warehouse_id ?? []), touched.flatMap((a) => a.waiting.map((w) => w.item_code))),
  ]);
  return asked.map((a) => {
    if (a === null) return null;
    for (const soItemId of a.heldSoItems) {
      const held = a.waiting.filter((w) => w.so_item_id === soItemId);
      if (sum(a.goods.filter((l) => l.soItemId === soItemId)) > (remaining.get(soItemId) ?? 0) - sum(held)) return refuse(companyId, held, doOf);
    }
    for (const { itemCode, warehouseId } of a.legs) {
      if (warehouseId === null) continue;
      const held = a.waiting.filter((w) => w.item_code === itemCode && doOf.get(w.delivery_order_id)!.warehouse_id === warehouseId);
      const taken = sum(a.legs.filter((leg) => leg.itemCode === itemCode && leg.warehouseId === warehouseId));
      if (held.length > 0 && units(warehouseId, itemCode) - taken < sum(held)) return refuse(companyId, held, doOf);
    }
    return null;
  });
}

async function refusals(sb: Sb, companyId: number, takings: readonly Taking[], place: (taking: Taking) => Promise<PlacedLine[]>): Promise<(PostageLockRefusal | null)[]> {
  if (takings.every((t) => goodsOf(t).length === 0)) return takings.map(() => null);
  try {
    const bodies = await judgeAll(sb, companyId, takings, place);
    return bodies.map((body) => (body === null ? null : { status: 409, body }));
  } catch (e) {
    console.error('[postage-goods-lock] could not check the goods set aside for postage:', e);
    return takings.map(() => ({ status: 503, body: { error: 'stock_check_unavailable', message: 'Could not check the goods set aside for postage. Nothing was changed. Please try again.' } }));
  }
}

/**
 * Goods of a postage DO that waits for the courier's answer are set aside (owner
 * 2026-12-24): no other DO, of the same SO or of another one, takes them until that
 * DO is confirmed or the courier has no order. The TMS marks the wait with
 * `courier_order_ref` on the DRAFT; a draft without it holds nothing, and nor does
 * one whose courier order is cancelled (`courier_status`), which keeps its ref.
 *
 * Null when the delivery leaves those goods alone. There is no "ship anyway". A
 * failed read is a 503, never "nothing is set aside". Two postage DOs that both
 * wait do not stop each other: contract endpoint 9 decides which one gets the goods.
 */
export async function postageLockRefusal(sb: Sb, companyId: number | null | undefined, taking: Taking): Promise<PostageLockRefusal | null> {
  return companyId == null ? null : takeAfter(sb, companyId, taking, []);
}

type SavedLine = { id: string; so_item_id: string | null; qty: number | null };

/** `saved` are the lines this DO already shipped: the units on loan go to them first. */
async function takeAfter(sb: Sb, companyId: number, taking: Taking, saved: readonly SavedLine[]): Promise<PostageLockRefusal | null> {
  const [refusal] = await refusals(sb, companyId, [taking], async (t) => {
    const goods = goodsOf(t);
    const stock = await resolveDoLineStock(sb, [...saved, ...goods.map((l) => ({ id: l.lineRef, so_item_id: l.soItemId, qty: l.qty }))], t.warehouseId, companyId, t.doId);
    if (!stock.ok) throw new Error(stock.reason);
    return goods.flatMap((l) => (stock.legs.get(l.lineRef) ?? []).map((leg) => ({ itemCode: l.itemCode, warehouseId: leg.warehouseId, qty: leg.qty })));
  });
  return refusal ?? null;
}

/**
 * `postageLockRefusal` for many deliveries on one set of reads, each judged on its own,
 * in their order. Every unit must leave from its delivery's `warehouseId`: the caller has
 * checked that (`postageRefusals`, `warehouse_mismatch`).
 */
export async function postageLockRefusals(sb: Sb, companyId: number, takings: readonly Taking[]): Promise<(PostageLockRefusal | null)[]> {
  return refusals(sb, companyId, takings, async (t) => goodsOf(t).map((l) => ({ itemCode: l.itemCode, warehouseId: t.warehouseId, qty: l.qty })));
}

type DoHead = { status: string | null; warehouse_id: string | null; migrated_no_stock: boolean | null };
const movesStock = (d: DoHead): boolean =>
  d.migrated_no_stock !== true && (DO_SHIPPED_STATES as readonly string[]).includes((d.status ?? '').toUpperCase());
const DO_NOT_READ: PostageLockRefusal = { status: 503, body: { error: 'stock_check_unavailable', message: 'Could not read the delivery order. Nothing was changed. Please try again.' } };

const readHead = (sb: Sb, companyId: number, doId: string) =>
  scopeToCompanyId(sb.from('delivery_orders').select('status, warehouse_id, migrated_no_stock').eq('id', doId), companyId).maybeSingle();

/**
 * `postageLockRefusal` for more units on a DO that is saved. Null when the DO moves no
 * stock: it is not shipped yet (its Confirm asks), or it holds migrated goods.
 */
export async function shippedDoLockRefusal(sb: Sb, companyId: number | null | undefined, doId: string, lines: readonly TakenLine[]): Promise<PostageLockRefusal | null> {
  if (companyId == null) return null;
  const { data, error } = await readHead(sb, companyId, doId);
  if (error) return DO_NOT_READ;
  const d = data as DoHead | null;
  if (!d || !movesStock(d)) return null;
  const soItemIds = [...new Set(lines.flatMap((l) => l.soItemId ?? []))];
  // company-scope: the DO above is read under the company, and an old line may carry no company_id of its own (do-confirm-preflight.ts).
  const saved = soItemIds.length === 0 ? { data: [], error: null } : await sb.from('delivery_order_items').select('id, so_item_id, qty').eq('delivery_order_id', doId).in('so_item_id', soItemIds);
  if (saved.error) return DO_NOT_READ;
  return takeAfter(sb, companyId, { doId, warehouseId: d.warehouse_id, lines }, saved.data as SavedLine[]);
}

type LineState = { itemCode: string; itemGroup: string | null; warehouseId: string | null; qty: number };

/**
 * The lock for an SO line edited after its DO: the DO's line follows, so a shipped DO
 * takes from a warehouse what the edit adds there. Units on loan to the customer leave
 * from ON LOAN whatever warehouse the line names, and a line without a warehouse already
 * leaves from the DO's, so neither is taken from a shelf again. The SO line grows with
 * the DO, so nothing is taken from what is left on the SO.
 */
export async function soLineEditLockRefusal(sb: Sb, companyId: number, doId: string, soItemId: string, before: LineState, after: LineState): Promise<PostageLockRefusal | null> {
  if (before.itemCode === after.itemCode && before.warehouseId === after.warehouseId && after.qty <= before.qty) return null;
  const { data, error } = await readHead(sb, companyId, doId);
  if (error) return DO_NOT_READ;
  const d = data as DoHead | null;
  if (!d || !movesStock(d)) return null;
  const taking: Taking = { doId, warehouseId: d.warehouse_id, lines: [{ lineRef: 'edit', soItemId: null, itemCode: after.itemCode, itemGroup: after.itemGroup, qty: after.qty }] };
  const [refusal] = await refusals(sb, companyId, [taking], async () => {
    const sameItem = before.itemCode === after.itemCode;
    const [stock, loan] = await Promise.all([
      resolveDoLineStock(sb, [{ id: 'home', so_item_id: null, qty: 1 }], d.warehouse_id, companyId, doId),
      loanUnitsLeft(sb, soItemId, after.itemCode, doId),
    ]);
    if (!stock.ok) throw new Error(stock.reason);
    if (!loan.ok) throw new Error(loan.reason);
    const home = stock.primary.get('home') ?? null;
    const warehouseId = after.warehouseId ?? home;
    const alreadyOut = sameItem && (before.warehouseId ?? home) === warehouseId ? Math.max(0, before.qty - loan.units) : 0;
    const qty = Math.max(0, after.qty - loan.units) - alreadyOut;
    return qty > 0 ? [{ itemCode: after.itemCode, warehouseId, qty }] : [];
  });
  return refusal ?? null;
}

/** `postageLockRefusal` for a DO that is saved: a DO of migrated goods moves no stock and takes nothing. */
export async function savedDoLockRefusal(sb: Sb, companyId: number, doId: string): Promise<PostageLockRefusal | null> {
  const [head, lines] = await Promise.all([
    readHead(sb, companyId, doId),
    // company-scope: the DO above is read under the company, and an old line may carry no company_id of its own (do-confirm-preflight.ts).
    sb.from('delivery_order_items').select('id, so_item_id, item_code, item_group, qty').eq('delivery_order_id', doId),
  ]);
  if (head.error || lines.error) return DO_NOT_READ;
  const d = head.data as DoHead | null;
  if (!d || d.migrated_no_stock === true) return null;
  const own = lines.data as { id: string; so_item_id: string | null; item_code: string | null; item_group: string | null; qty: number | null }[];
  return postageLockRefusal(sb, companyId, {
    doId, warehouseId: d.warehouse_id,
    lines: own.map((l) => ({ lineRef: l.id, soItemId: l.so_item_id, itemCode: l.item_code ?? '', itemGroup: l.item_group, qty: Number(l.qty ?? 0) })),
  });
}
