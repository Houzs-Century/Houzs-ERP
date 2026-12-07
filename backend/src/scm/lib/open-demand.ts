// open-demand (owner ruling B2, 2026-12-01) — per item|variant, what open sales
// orders still wait for, split by whether the line has a delivery date. The
// demand side of the ONE dead-stock definition: Procurement Overview's dead / buffer lists and
// GET /inventory/reservations' is_dead_stock both read it, through
// fillStockAgainstDemand (lib/procurement-period.ts).

import { paginateAll } from './paginate-all';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { SO_TERMINAL_STATES_PGREST } from '../shared/so-terminal-states';
import { computeVariantKey, type VariantAttrs } from '../shared';
import type { OpenDemand } from './procurement-period';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => Number(v ?? 0) || 0;
const day = (v: unknown) => (v == null ? null : String(v).slice(0, 10));

export type OpenDemandResult =
  | { ok: true; demand: Map<string, OpenDemand> }
  | { ok: false; what: string; error: { message: string } };

/** `scope` applies the caller's company predicate to the order lines; their
 *  delivery lines come embedded by so_item_id, so only open lines' deliveries
 *  are read. `keepCode` narrows to the item codes the caller holds stock of. */
export async function loadOpenDemand(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  scope: <Q>(q: Q) => Q,
  keepCode: (itemCode: string) => boolean,
): Promise<OpenDemandResult> {
  const allDemand = await paginateAll<Row>((f, t) => scope(sb
    .from('mfg_sales_order_items').select('id, item_code, item_group, variants, qty, line_delivery_date, so:mfg_sales_orders!inner(customer_delivery_date), dos:delivery_order_items(qty, do:delivery_orders(status))')
    .eq('cancelled', false).not('so.status', 'in', SO_TERMINAL_STATES_PGREST)).order('id').range(f, t));
  if (allDemand.error) return { ok: false, what: 'open order lines', error: allDemand.error };
  const soOf = (r: Row) => (Array.isArray(r.so) ? r.so[0] : r.so) as Row | null;
  const openLines = (allDemand.data ?? []).filter((r) => keepCode(String(r.item_code)) && !!soOf(r));
  const shipped = new Map<string, number>();
  for (const r of openLines) {
    for (const l of (r.dos ?? []) as Row[]) {
      const d = (Array.isArray(l.do) ? l.do[0] : l.do) as Row | null;
      if (d && doCountsAsDelivered(str(d.status))) shipped.set(String(r.id), (shipped.get(String(r.id)) ?? 0) + num(l.qty));
    }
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
