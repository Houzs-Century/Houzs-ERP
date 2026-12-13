// mrp-returned (owner ruling 2026-12-01) — Σ returned per open SO line for MRP.
// A delivery return keeps the order open to be delivered again, so MRP demand is
// ordered - delivered + returned, the number soDeliverableRemaining gives. A
// return counts when it is not CANCELLED and its DO line sits on a DO that has
// shipped (doCountsAsDelivered), the same filter as so-deliverable-remaining.ts.
// Plain reads, no embeds: the allocator reads the same tables the same way.

import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { paginateAll, chunkIn } from './paginate-all';

/** `scoped` applies the caller's company predicate; `soItemIds` are the open
 *  lines the answer is wanted for. Throws on a failed read: a silent zero would
 *  hide the re-delivery need from purchasing. */
export async function returnedBySoItemForMrp(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client computeMrp takes
  sb: any,
  scoped: <Q>(q: Q) => Q,
  soItemIds: ReadonlySet<string>,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (soItemIds.size === 0) return out;
  const { data: items, error } = await paginateAll<{ do_item_id: string | null; qty_returned: number | null; delivery_return_id: string }>((from, to) =>
    scoped(sb.from('delivery_return_items').select('do_item_id, qty_returned, delivery_return_id')).order('id').range(from, to));
  if (error) throw new Error(`mrp_load_failed: ${error.message}`);
  const withLine = (items ?? []).filter((r) => r.do_item_id && Number(r.qty_returned ?? 0) > 0);
  if (withLine.length === 0) return out;

  const { data: doLines, error: doLineErr } = await chunkIn<{ id: string; so_item_id: string | null; delivery_order_id: string }>(
    [...new Set(withLine.map((r) => String(r.do_item_id)))],
    (batch, from, to) => scoped(sb.from('delivery_order_items').select('id, so_item_id, delivery_order_id')).in('id', batch).order('id').range(from, to));
  if (doLineErr) throw new Error(`mrp_load_failed: ${doLineErr.message}`);
  const lineById = new Map(doLines.filter((l) => l.so_item_id && soItemIds.has(String(l.so_item_id))).map((l) => [String(l.id), l]));
  if (lineById.size === 0) return out;

  const relevant = withLine.filter((r) => lineById.has(String(r.do_item_id)));
  const [{ data: drs, error: drErr }, { data: dos, error: doErr }] = await Promise.all([
    chunkIn<{ id: string; status: string | null }>([...new Set(relevant.map((r) => String(r.delivery_return_id)))],
      (batch, from, to) => scoped(sb.from('delivery_returns').select('id, status')).in('id', batch).order('id').range(from, to)),
    chunkIn<{ id: string; status: string | null }>([...new Set([...lineById.values()].map((l) => String(l.delivery_order_id)))],
      (batch, from, to) => scoped(sb.from('delivery_orders').select('id, status')).in('id', batch).order('id').range(from, to)),
  ]);
  if (drErr) throw new Error(`mrp_load_failed: ${drErr.message}`);
  if (doErr) throw new Error(`mrp_load_failed: ${doErr.message}`);
  const liveDr = new Set(drs.filter((d) => String(d.status ?? '').toUpperCase() !== 'CANCELLED').map((d) => String(d.id)));
  const shippedDo = new Set(dos.filter((d) => doCountsAsDelivered(d.status)).map((d) => String(d.id)));
  for (const r of relevant) {
    if (!liveDr.has(String(r.delivery_return_id))) continue;
    const line = lineById.get(String(r.do_item_id))!;
    if (!shippedDo.has(String(line.delivery_order_id))) continue;
    const sid = String(line.so_item_id);
    out.set(sid, (out.get(sid) ?? 0) + Number(r.qty_returned ?? 0));
  }
  return out;
}
