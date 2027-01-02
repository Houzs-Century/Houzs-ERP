import { readAll } from './paginate-all';
import { restampDoActualCost } from '../routes/delivery-orders-mfg';

export type RepriceLot = {
  id: string;
  item_code: string;
  variant_key: string | null;
  batch_no: string | null;
  qty_received: number | null;
  movement_id: string | null;
  unit_cost_sen: number | null;
};

type ConsRow = { id: string; qty_consumed: number | null; movement_id: string | null };
type MovRow = { id: string; source_doc_type: string | null; source_doc_id: string | null };

/**
 * PURE. The new unit cost of a lot a Stock Transfer opened, when `repricedQty`
 * of its `qtyReceived` units came out of source lots whose cost moved from
 * `oldCost` to `newCost` (the rest keep their old cost).
 */
export function transferLotCost(qtyReceived: number, oldCost: number, repricedQty: number, newCost: number): number {
  const q = Math.max(0, qtyReceived);
  if (q === 0) return newCost;
  const moved = Math.min(q, Math.max(0, repricedQty));
  return Math.round((moved * newCost + (q - moved) * oldCost) / q);
}

/**
 * Re-prices lots to `costOf(lot)` and carries the change through every
 * consumption, OUT movement, shipped Delivery Order and its Sales Invoice.
 * With `followTransfers`, a lot a Stock Transfer opened from a re-priced lot
 * (same transfer, item, variant, batch and old cost) is re-priced as well, up
 * to `depth` hops.
 */
export async function repriceLotsAndRestamp(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase client without generated types; project-wide pattern
  sb: any,
  lots: readonly RepriceLot[],
  costOf: (lot: RepriceLot) => number | null,
  tag: string,
  followTransfers: boolean,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase client without generated types; project-wide pattern
  restampSi: (sb: any, doId: string) => Promise<void>,
  depth = 3,
): Promise<void> {
  type ConsCand = ConsRow & { newCost: number; oldCost: number; lot: RepriceLot };
  const consCandidates: ConsCand[] = [];
  for (const lot of lots) {
    const newCost = costOf(lot);
    if (newCost === null) continue;
    const oldCost = Number(lot.unit_cost_sen ?? 0);
    if (oldCost === newCost) continue;

    await sb.from('inventory_lots').update({ unit_cost_sen: newCost }).eq('id', lot.id);
    if (lot.movement_id) {
      await sb.from('inventory_movements').update({
        unit_cost_sen: newCost,
        total_cost_sen: Number(lot.qty_received ?? 0) * newCost,
      }).eq('id', lot.movement_id);
    }
    const { data: cons, error: consErr } = await readAll((from, to) => sb.from('inventory_lot_consumptions')
      .select('id, qty_consumed, movement_id').eq('lot_id', lot.id).order('id').range(from, to));
    if (consErr) {
      // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
      console.error(`[${tag}] consumption read failed — lot re-costed, its consumers NOT (next PI touch reconverges):`, lot.id, consErr.message);
      continue;
    }
    for (const ct of (cons ?? []) as ConsRow[]) consCandidates.push({ ...ct, newCost, oldCost, lot });
  }

  const candidateMovIds = [...new Set(consCandidates.map((c) => c.movement_id).filter((x): x is string => !!x))];
  const movById = new Map<string, MovRow>();
  const cancelledMovIds = new Set<string>();
  if (candidateMovIds.length > 0) {
    const { data: movs, error: movErr } = await sb.from('inventory_movements')
      .select('id, source_doc_type, source_doc_id').in('id', candidateMovIds);
    if (movErr) {
      // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
      console.error(`[${tag}] movement read failed — consumptions NOT re-stamped (lots already re-costed; next PI touch reconverges):`, movErr.message);
      return;
    }
    const movToDo = new Map<string, string>();
    for (const m of (movs ?? []) as MovRow[]) {
      movById.set(m.id, m);
      if ((m.source_doc_type ?? '').toUpperCase() === 'DO' && m.source_doc_id) movToDo.set(m.id, m.source_doc_id);
    }
    const doIdSet = new Set(movToDo.values());
    if (doIdSet.size > 0) {
      const { data: dos, error: dosErr } = await sb.from('delivery_orders').select('id, status').in('id', [...doIdSet]);
      if (dosErr) {
        // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
        console.error(`[${tag}] DO status read failed — consumptions NOT re-stamped (lots already re-costed; next PI touch reconverges):`, dosErr.message);
        return;
      }
      const cancelledDoIds = new Set<string>();
      for (const d of (dos ?? []) as Array<{ id: string; status: string | null }>) {
        if ((d.status ?? '').toUpperCase() === 'CANCELLED') cancelledDoIds.add(d.id);
      }
      for (const [movId, doId] of movToDo) if (cancelledDoIds.has(doId)) cancelledMovIds.add(movId);
    }
  }

  const affectedOutMovements = new Set<string>();
  for (const ct of consCandidates) {
    if (ct.movement_id && cancelledMovIds.has(ct.movement_id)) continue;
    await sb.from('inventory_lot_consumptions').update({
      unit_cost_sen: ct.newCost,
      total_cost_sen: Number(ct.qty_consumed ?? 0) * ct.newCost,
    }).eq('id', ct.id);
    if (ct.movement_id) affectedOutMovements.add(ct.movement_id);
  }

  const affectedDoIds = new Set<string>();
  for (const movId of affectedOutMovements) {
    const { data: mc, error: mcErr } = await sb.from('inventory_lot_consumptions')
      .select('qty_consumed, total_cost_sen').eq('movement_id', movId);
    if (mcErr) {
      // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
      console.error(`[${tag}] consumption read failed — OUT movement cost left unchanged:`, movId, mcErr.message);
      continue;
    }
    const rows = (mc ?? []) as Array<{ qty_consumed: number | null; total_cost_sen: number | null }>;
    const totalCost = rows.reduce((s, r) => s + Number(r.total_cost_sen ?? 0), 0);
    const totalQty = rows.reduce((s, r) => s + Number(r.qty_consumed ?? 0), 0);
    await sb.from('inventory_movements').update({
      total_cost_sen: totalCost,
      unit_cost_sen: totalQty > 0 ? Math.round(totalCost / totalQty) : 0,
    }).eq('id', movId);
    const m = movById.get(movId);
    if (m && (m.source_doc_type ?? '').toUpperCase() === 'DO' && m.source_doc_id) affectedDoIds.add(m.source_doc_id);
  }

  for (const doId of affectedDoIds) {
    await restampDoActualCost(sb, doId);
    await restampSi(sb, doId);
  }

  if (!followTransfers || depth <= 0) return;
  type Hop = { transferId: string; item: string; vk: string; batch: string; oldCost: number; newCost: number; qty: number };
  const hops = new Map<string, Hop>();
  for (const ct of consCandidates) {
    const m = ct.movement_id ? movById.get(ct.movement_id) : undefined;
    if (!m || (m.source_doc_type ?? '').toUpperCase() !== 'STOCK_TRANSFER' || !m.source_doc_id) continue;
    const vk = ct.lot.variant_key ?? '';
    const batch = ct.lot.batch_no ?? '';
    const k = `${m.source_doc_id}::${ct.lot.item_code}::${vk}::${batch}::${ct.oldCost}`;
    const h = hops.get(k) ?? { transferId: m.source_doc_id, item: ct.lot.item_code, vk, batch, oldCost: ct.oldCost, newCost: ct.newCost, qty: 0 };
    h.qty += Number(ct.qty_consumed ?? 0);
    hops.set(k, h);
  }
  if (hops.size === 0) return;
  const transferIds = [...new Set([...hops.values()].map((h) => h.transferId))];
  const { data: inLots, error: inErr } = await sb.from('inventory_lots')
    .select('id, item_code, variant_key, batch_no, qty_received, movement_id, unit_cost_sen, source_doc_id')
    .eq('source_doc_type', 'STOCK_TRANSFER').in('source_doc_id', transferIds);
  if (inErr) {
    // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
    console.error(`[${tag}] transfer lot read failed — lots in the receiving warehouse left at the old cost:`, inErr.message);
    return;
  }
  const next = new Map<string, number>();
  const nextLots: RepriceLot[] = [];
  for (const l of (inLots ?? []) as Array<RepriceLot & { source_doc_id: string }>) {
    const h = hops.get(`${l.source_doc_id}::${l.item_code}::${l.variant_key ?? ''}::${l.batch_no ?? ''}::${Number(l.unit_cost_sen ?? 0)}`);
    if (!h) continue;
    next.set(l.id, transferLotCost(Number(l.qty_received ?? 0), h.oldCost, h.qty, h.newCost));
    nextLots.push(l);
  }
  if (nextLots.length === 0) return;
  await repriceLotsAndRestamp(sb, nextLots, (l) => next.get(l.id) ?? null, tag, true, restampSi, depth - 1);
}
