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
import { isBoundLineForCompany } from './so-stock-allocation';
import { heldQtyOf } from './hard-bound-batch-binding';
import { loadBoundOrderedQty } from './bound-line-ordered';
import { canonicalVariantKey } from '../shared';
import { HARD_BOUND_COMPANY_ID } from './binding-mode';
import { customerContacted } from './contacted-orders';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => Number(v ?? 0) || 0;
const day = (v: unknown) => (v == null ? null : String(v).slice(0, 10));

export type OpenDemandResult =
  | { ok: true; demand: Map<string, OpenDemand>; dsWant: Map<string, OpenDemand> }
  | { ok: false; what: string; error: { message: string } };

/** PURE. What a company-1 hard-bound line still asks of stock (owner
 *  2026-12-02, "goods no live order can or does use"): the units the allocator
 *  already gave it (`held`), or what its own live purchase orders do not
 *  cover (`ordered`, loadBoundOrderedQty), whichever is more. `held` counts
 *  whether or not the customer was contacted yet: goods an order stands on are
 *  never dead (owner 2026-12-16, A; company 1 only). A blank variant
 *  binds nothing beyond what it already holds (docs/bugs/0572). Every other
 *  line, and every company-2 line, asks for its whole remaining qty. */
export function boundLineDemand(remaining: number, held: number, ordered: number, variantKey: string): number {
  const keep = Math.min(Math.max(0, held), remaining);
  if (canonicalVariantKey(variantKey) === '') return keep;
  return Math.max(keep, remaining - Math.max(0, ordered));
}

/** PURE. Company 1 (owner 2026-12-16): what a line still asks of a free DS
 *  piece, beyond its own live POs and what it already holds. A bound line with
 *  no variant asks nothing (docs/bugs/0572); any other line its whole remaining qty. */
export function dsLineWant(bound: boolean, remaining: number, held: number, ordered: number, variantKey: string): number {
  if (!bound) return remaining;
  if (canonicalVariantKey(variantKey) === '') return 0;
  return Math.max(0, remaining - Math.max(Math.max(0, ordered), Math.max(0, held)));
}

/** `dsWant` (company 1 only, else empty): dsLineWant by `warehouse id|item|variant`.
 *  `scope` applies the caller's company predicate to the order lines; their
 *  delivery lines come embedded by so_item_id, so only open lines' deliveries
 *  are read. `companyId` is that same company: only company 1's hard-bound
 *  lines are narrowed (boundLineDemand). `keepCode` narrows to the item codes
 *  the caller holds stock of. */
export async function loadOpenDemand(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number | null,
  scope: <Q>(q: Q) => Q,
  keepCode: (itemCode: string) => boolean,
): Promise<OpenDemandResult> {
  const allDemand = await paginateAll<Row>((f, t) => scope(sb
    .from('mfg_sales_order_items').select('id, item_code, item_group, c2_order_bound, variants, qty, warehouse_id, line_delivery_date, stock_status, stock_qty_ready, so:mfg_sales_orders!inner(customer_delivery_date, delivery_message_status), dos:delivery_order_items(qty, do:delivery_orders(status))')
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
  const bound = openLines.filter((r) => isBoundLineForCompany(companyId, str(r.item_group), str(r.item_code), r.c2_order_bound === true));
  let ordered = new Map<string, number>();
  try {
    ordered = await loadBoundOrderedQty(sb, companyId, bound.map((r) => ({ id: String(r.id), item_group: str(r.item_group), item_code: str(r.item_code), c2_order_bound: r.c2_order_bound === true })));
  } catch (e) {
    return { ok: false, what: 'bound purchase-order lines', error: { message: e instanceof Error ? e.message : String(e) } };
  }
  const boundIds = new Set(bound.map((r) => String(r.id)));
  const demand = new Map<string, OpenDemand>();
  const dsWant = new Map<string, OpenDemand>();
  const add = (m: Map<string, OpenDemand>, k: string, qty: number, dated: boolean) => {
    const g = m.get(k) ?? { scheduled: 0, unscheduled: 0 };
    if (dated) g.scheduled += qty; else g.unscheduled += qty;
    m.set(k, g);
  };
  for (const r of openLines) {
    const remaining = Math.max(0, num(r.qty) - (shipped.get(String(r.id)) ?? 0));
    const vk = computeVariantKey(str(r.item_group), (r.variants ?? null) as VariantAttrs | null);
    const isBound = boundIds.has(String(r.id));
    const held = isBound ? heldQtyOf(str(r.stock_status), num(r.stock_qty_ready), companyId === HARD_BOUND_COMPANY_ID || customerContacted(companyId, str(soOf(r)?.delivery_message_status))) : 0;
    const own = ordered.get(String(r.id)) ?? 0;
    const left = isBound ? boundLineDemand(remaining, held, own, vk) : remaining;
    const dated = !!(day(r.line_delivery_date) ?? day(soOf(r)?.customer_delivery_date));
    if (left > 0) add(demand, `${String(r.item_code)}|${vk}`, left, dated);
    const ds = companyId === HARD_BOUND_COMPANY_ID && r.warehouse_id ? dsLineWant(isBound, remaining, held, own, vk) : 0;
    if (ds > 0) add(dsWant, `${String(r.warehouse_id)}|${String(r.item_code)}|${vk}`, ds, dated);
  }
  return { ok: true, demand, dsWant };
}
