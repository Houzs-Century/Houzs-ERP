import { chunkIn } from './paginate-all';
import { readCompanyLotConsumptions } from './company-lot-consumptions';
import { DO_STOCK_OUT_STATES } from '../shared/do-shipped-states';

export type OpenLot = { id: string; warehouse_id: string; item_code: string; batch_no: string | null; qty_remaining: number; received_at?: string | null };
export type DoOut = { movementId: string; doId: string; warehouseId: string | null; itemCode: string; qty: number; consumed: number };
export type DoStamp = { doId: string; itemCode: string; pos: readonly string[] };

/**
 * PURE. Units of open lots that a delivery already took away (HC-DO-2611-122).
 * A DO stock-out whose units no lot consumption covers, on a DO line whose
 * shipped_from names a PO, left that PO's lot open at the warehouse it shipped
 * from: those units are gone, though the lot still reads them on hand. Each
 * uncovered unit takes one unit from an open lot of a named PO, same item, same
 * warehouse, oldest lot first.
 */
export function shippedButOpenUnits(lots: readonly OpenLot[], outs: readonly DoOut[], stamps: readonly DoStamp[]): Map<string, number> {
  const posOf = new Map<string, Set<string>>();
  for (const s of stamps) {
    const k = `${s.doId}|${s.itemCode}`;
    const set = posOf.get(k) ?? new Set<string>();
    for (const p of s.pos) if (p) set.add(p);
    posOf.set(k, set);
  }
  const sorted = [...lots].sort((a, b) => String(a.received_at ?? '').localeCompare(String(b.received_at ?? '')) || a.id.localeCompare(b.id));
  const taken = new Map<string, number>();
  const ordered = [...outs].sort((a, b) => a.movementId.localeCompare(b.movementId));
  for (const o of ordered) {
    let need = Math.abs(o.qty) - o.consumed;
    const pos = posOf.get(`${o.doId}|${o.itemCode}`);
    if (need <= 0 || !pos || pos.size === 0 || !o.warehouseId) continue;
    for (const l of sorted) {
      if (need <= 0) break;
      if (l.item_code !== o.itemCode || l.warehouse_id !== o.warehouseId || !l.batch_no || !pos.has(l.batch_no)) continue;
      const left = l.qty_remaining - (taken.get(l.id) ?? 0);
      if (left <= 0) continue;
      const t = Math.min(left, need);
      taken.set(l.id, (taken.get(l.id) ?? 0) + t);
      need -= t;
    }
  }
  return taken;
}

/** PURE. The lots with the shipped units taken off; a lot left with none is dropped. */
export function withoutShippedUnits<L extends { id: string; qty_remaining: number | string | null }>(lots: readonly L[], gone: ReadonlyMap<string, number>): L[] {
  const out: L[] = [];
  for (const l of lots) {
    const left = Number(l.qty_remaining ?? 0) - (gone.get(l.id) ?? 0);
    if (left > 0) out.push(gone.has(l.id) ? { ...l, qty_remaining: left } : l);
  }
  return out;
}

type StampRow = { delivery_order_id: string; item_code: string; shipped_from: { pos?: Array<{ po?: string | null }> } | null };

/**
 * Read what shippedButOpenUnits needs for these open lots (one company) and
 * return the units already shipped, per lot id. Throws on a failed read.
 */
export async function loadShippedButOpenUnits(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm loader takes
  sb: any,
  scoped: <Q>(q: Q) => Q,
  companyId: number,
  lots: readonly OpenLot[],
): Promise<Map<string, number>> {
  const batched = lots.filter((l) => l.batch_no && l.qty_remaining > 0);
  if (batched.length === 0) return new Map();
  const batches = new Set(batched.map((l) => l.batch_no as string));
  const codes = [...new Set(batched.map((l) => l.item_code))];

  const lines = await chunkIn<StampRow>(codes, (part, from, to) => scoped(sb.from('delivery_order_items')
    .select('delivery_order_id, item_code, shipped_from')
    .in('item_code', part)
    .not('shipped_from', 'is', null))
    .order('id')
    .range(from, to));
  if (lines.error) throw new Error(`shipped lots: delivery_order_items read failed: ${lines.error.message}`);
  const stamps: DoStamp[] = [];
  for (const r of lines.data) {
    const pos = (r.shipped_from?.pos ?? []).map((p) => String(p.po ?? '')).filter((p) => batches.has(p));
    if (pos.length > 0) stamps.push({ doId: r.delivery_order_id, itemCode: r.item_code, pos });
  }
  if (stamps.length === 0) return new Map();

  const doIds = [...new Set(stamps.map((s) => s.doId))];
  const dos = await chunkIn<{ id: string }>(doIds, (part, from, to) => scoped(sb.from('delivery_orders')
    .select('id')
    .in('id', part)
    .in('status', [...DO_STOCK_OUT_STATES])
    .or('is_dropship.is.null,is_dropship.eq.false'))
    .order('id')
    .range(from, to));
  if (dos.error) throw new Error(`shipped lots: delivery_orders read failed: ${dos.error.message}`);
  const shipped = dos.data.map((d) => d.id);
  if (shipped.length === 0) return new Map();

  type MovRow = { id: string; source_doc_id: string; warehouse_id: string | null; item_code: string; qty: number };
  const movs = await chunkIn<MovRow>(shipped, (part, from, to) => scoped(sb.from('inventory_movements')
    .select('id, source_doc_id, warehouse_id, item_code, qty')
    .eq('source_doc_type', 'DO')
    .eq('movement_type', 'OUT')
    .in('source_doc_id', part))
    .order('id')
    .range(from, to));
  if (movs.error) throw new Error(`shipped lots: inventory_movements read failed: ${movs.error.message}`);
  const wanted = movs.data.filter((m) => codes.includes(m.item_code));
  if (wanted.length === 0) return new Map();

  const cons = await readCompanyLotConsumptions<{ lot_id: string; movement_id: string | null; source_doc_id: string | null; item_code: string; qty_consumed: number }>(
    sb, companyId, 'lot_id, movement_id, source_doc_id, item_code, qty_consumed', 'source_doc_id', shipped, (q) => q.eq('source_doc_type', 'DO'));
  return shippedButOpenUnits(lots, doOutsOf(wanted, cons), stamps);
}

/** PURE. Each DO stock-out with the units lot consumptions cover; a consumption with no movement id covers its DO's same-item outs in order. */
export function doOutsOf(
  movs: ReadonlyArray<{ id: string; source_doc_id: string; warehouse_id: string | null; item_code: string; qty: number }>,
  cons: ReadonlyArray<{ movement_id: string | null; source_doc_id: string | null; item_code: string; qty_consumed: number }>,
): DoOut[] {
  const byMovement = new Map<string, number>();
  const loose = new Map<string, number>();
  for (const c of cons) {
    const q = Number(c.qty_consumed);
    if (c.movement_id) byMovement.set(c.movement_id, (byMovement.get(c.movement_id) ?? 0) + q);
    else { const k = `${c.source_doc_id}|${c.item_code}`; loose.set(k, (loose.get(k) ?? 0) + q); }
  }
  return [...movs].sort((a, b) => a.id.localeCompare(b.id)).map((m) => {
    const qty = Math.abs(Number(m.qty));
    let consumed = Math.min(qty, byMovement.get(m.id) ?? 0);
    const k = `${m.source_doc_id}|${m.item_code}`;
    const pool = loose.get(k) ?? 0;
    const extra = Math.min(pool, qty - consumed);
    if (extra > 0) { consumed += extra; loose.set(k, pool - extra); }
    return { movementId: m.id, doId: m.source_doc_id, warehouseId: m.warehouse_id, itemCode: m.item_code, qty, consumed };
  });
}
