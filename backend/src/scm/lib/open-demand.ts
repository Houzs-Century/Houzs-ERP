// open-demand (owner ruling B2, 2026-12-01) — per item|variant, what open sales
// orders still wait for, split by whether the line has a delivery date. The
// demand side of the ONE dead-stock definition: Procurement Overview's dead / buffer lists and
// GET /inventory/reservations' is_dead_stock both read it, through
// fillStockAgainstDemand (lib/procurement-period.ts).

import { paginateAll } from './paginate-all';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { SO_TERMINAL_STATES, SO_TERMINAL_STATES_PGREST } from '../shared/so-terminal-states';
import { computeVariantKey, type VariantAttrs } from '../shared';
import type { OpenDemand } from './procurement-period';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => Number(v ?? 0) || 0;
const day = (v: unknown) => (v == null ? null : String(v).slice(0, 10));

export type OpenDemandResult =
  | { ok: true; demand: Map<string, OpenDemand> }
  | { ok: false; what: string; error: { message: string } };

/** `scope` applies the caller's company predicate to every read; `keepCode`
 *  narrows to the item codes the caller holds stock of. */
export async function loadOpenDemand(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  scope: <Q>(q: Q) => Q,
  keepCode: (itemCode: string) => boolean,
): Promise<OpenDemandResult> {
  const SO_DONE = new Set<string>(SO_TERMINAL_STATES);
  const allDemand = await paginateAll<Row>((f, t) => scope(sb
    .from('mfg_sales_order_items').select('id, item_code, item_group, variants, qty, line_delivery_date, so:mfg_sales_orders!inner(status, customer_delivery_date)')
    .eq('cancelled', false).not('so.status', 'in', SO_TERMINAL_STATES_PGREST)).order('id').range(f, t));
  if (allDemand.error) return { ok: false, what: 'open order lines', error: allDemand.error };
  const soOf = (r: Row) => (Array.isArray(r.so) ? r.so[0] : r.so) as Row | null;
  const openLines = (allDemand.data ?? []).filter((r) => {
    if (!keepCode(String(r.item_code))) return false;
    const so = soOf(r);
    return !!so && !SO_DONE.has(String(so.status));
  });
  const openIds = new Set(openLines.map((r) => String(r.id)));
  const allShipped = await paginateAll<Row>((f, t) => scope(sb
    .from('delivery_order_items').select('so_item_id, qty, do:delivery_orders!inner(status)').not('so_item_id', 'is', null)).order('id').range(f, t));
  if (allShipped.error) return { ok: false, what: 'shipped order lines', error: allShipped.error };
  const shipped = new Map<string, number>();
  for (const l of allShipped.data ?? []) {
    if (!openIds.has(String(l.so_item_id))) continue;
    const d = (Array.isArray(l.do) ? l.do[0] : l.do) as Row | null;
    if (d && doCountsAsDelivered(str(d.status))) shipped.set(String(l.so_item_id), (shipped.get(String(l.so_item_id)) ?? 0) + num(l.qty));
  }
  const demand = new Map<string, OpenDemand>();
  for (const r of openLines) {
    const left = Math.max(0, num(r.qty) - (shipped.get(String(r.id)) ?? 0));
    if (left <= 0) continue;
    const k = `${String(r.item_code)}|${computeVariantKey(str(r.item_group), (r.variants ?? null) as VariantAttrs | null)}`;
    const g = demand.get(k) ?? { scheduled: 0, unscheduled: 0 };
    if (day(r.line_delivery_date) ?? day(soOf(r)?.customer_delivery_date)) g.scheduled += left; else g.unscheduled += left;
    demand.set(k, g);
  }
  return { ok: true, demand };
}
