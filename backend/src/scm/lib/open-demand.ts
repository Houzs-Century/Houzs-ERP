import { paginateAll } from './paginate-all';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import { SO_TERMINAL_STATES, SO_TERMINAL_STATES_PGREST } from '../shared/so-terminal-states';
import { canonicalVariantKey, computeVariantKey, type VariantAttrs } from '../shared';
import { HARD_BOUND_COMPANY_ID, variantTrackedCompany } from './binding-mode';
import { isHardBoundLine } from './so-stock-allocation';
import { heldQtyOf } from './hard-bound-batch-binding';
import { loadBoundIncomingQty } from './bound-line-ordered';
import { resolveLineWarehouseId, type SoWarehouseMasters } from './so-warehouse';
import { isNonSellingWarehouseType } from './non-selling-warehouse';
import type { DemandLine, VariantMatch } from './procurement-period';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => Number(v ?? 0) || 0;
const day = (v: unknown) => (v == null ? null : String(v).slice(0, 10));

/** One open sales-order line, already resolved: `warehouseId` by
 *  resolveLineWarehouseId, `remaining` = qty less delivered (a returned unit is
 *  not owed again, as in the allocator), `held` = its stored READY / PARTIAL
 *  units, `incoming` = its own live PO still to arrive (company-1 bound only). */
export type OpenLine = {
  itemCode: string; itemGroup: string | null; variantKey: string;
  warehouseId: string | null; selling: boolean; dated: boolean;
  remaining: number; held: number; incoming: number;
};

/**
 * open-demand — the demand side of the ONE dead-stock definition (owner rule
 * 2026-12-02: "dead stock = goods no live order can or does use"). Procurement
 * Overview's dead / buffer lists and GET /inventory/reservations' is_dead_stock
 * both read it, through fillStockAgainstDemand (lib/procurement-period.ts).
 *
 * ONE SOURCE OF TRUTH WITH THE ALLOCATOR. A line's claim has two parts:
 *   · held - the units the allocator already gave it (stored stock_status
 *     READY / PARTIAL, stock_qty_ready). Read, never re-derived: hard binding,
 *     soft binding, sticky and FIFO are decided once, in so-stock-allocation.ts.
 *   · open - what it still waits for that stock could fill: remaining less held,
 *     and for a company-1 hard-bound line less what its own live PO has still
 *     to bring (bound-line-ordered.ts). This keeps stock from reading dead
 *     while a held / undated order or a recompute in flight has yet to take it.
 * Either part only ever matches stock the allocator could give that line: the
 * line's resolved warehouse (so-warehouse.ts), a SELLING one
 * (non-selling-warehouse.ts), the same item, and its company's variant rule.
 *
 * PURE. A line's claims on stock, by the allocator's rules.
 */
export function demandLinesOf(companyId: number | null, lines: readonly OpenLine[]): DemandLine[] {
  const tracked = variantTrackedCompany(companyId);
  const out: DemandLine[] = [];
  for (const l of lines) {
    /* No warehouse: the allocator's NOWH bucket sees no stock. A showroom /
       display / service warehouse is never promised (docs/bugs/0682). */
    if (!l.warehouseId || !l.selling || !(l.remaining > 0)) continue;
    const bound = companyId === HARD_BOUND_COMPANY_ID && isHardBoundLine(l.itemGroup, l.itemCode);
    const held = Math.min(Math.max(0, l.held), l.remaining);
    const heldMatch: VariantMatch = tracked ? 'canonical' : bound && canonicalVariantKey(l.variantKey) !== '' ? 'canonical' : 'exact';
    const openMatch: VariantMatch = tracked ? 'canonical' : bound ? 'canonical_nonblank' : 'exact';
    const open = Math.max(0, l.remaining - held - (bound ? Math.max(0, l.incoming) : 0));
    const base = { warehouseId: l.warehouseId, itemCode: l.itemCode, variantKey: l.variantKey, dated: l.dated };
    if (held > 0) out.push({ ...base, match: heldMatch, tier: 'held', qty: held });
    if (open > 0) out.push({ ...base, match: openMatch, tier: 'open', qty: open });
  }
  return out;
}

export type OpenDemandResult =
  | { ok: true; demand: DemandLine[] }
  | { ok: false; what: string; error: { message: string } };

/** `scope` applies the caller's company predicate to every read; `companyId`
 *  is that same company (it picks the variant rule and hard binding);
 *  `keepCode` narrows to the item codes the caller holds stock of. */
export async function loadOpenDemand(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
  sb: any,
  companyId: number | null,
  scope: <Q>(q: Q) => Q,
  keepCode: (itemCode: string) => boolean,
): Promise<OpenDemandResult> {
  const SO_DONE = new Set<string>(SO_TERMINAL_STATES);
  const allDemand = await paginateAll<Row>((f, t) => scope(sb
    .from('mfg_sales_order_items')
    .select('id, item_code, item_group, variants, qty, warehouse_id, stock_status, stock_qty_ready, line_delivery_date, so:mfg_sales_orders!inner(status, customer_delivery_date, sales_location, customer_state)')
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

  const whs = await scope(sb.from('warehouses').select('id, code, name, type'));
  if (whs.error) return { ok: false, what: 'warehouses', error: whs.error };
  const maps = await scope(sb.from('state_warehouse_mappings').select('state, warehouse_id'));
  if (maps.error) return { ok: false, what: 'state warehouse mappings', error: maps.error };
  const masters: SoWarehouseMasters = { warehouses: (whs.data ?? []) as SoWarehouseMasters['warehouses'], stateMappings: (maps.data ?? []) as SoWarehouseMasters['stateMappings'] };
  const typeOf = new Map(((whs.data ?? []) as Row[]).map((w) => [String(w.id), str(w.type)]));

  let incoming = new Map<string, number>();
  try {
    incoming = await loadBoundIncomingQty(sb, companyId, openLines.map((r) => ({ id: String(r.id), item_group: str(r.item_group), item_code: str(r.item_code) })));
  } catch (e) {
    return { ok: false, what: 'bound purchase-order lines', error: { message: e instanceof Error ? e.message : String(e) } };
  }

  const lines: OpenLine[] = openLines.map((r) => {
    const so = soOf(r);
    const warehouseId = resolveLineWarehouseId(str(r.warehouse_id), so ? { sales_location: str(so.sales_location), customer_state: str(so.customer_state) } : null, masters);
    return {
      itemCode: String(r.item_code), itemGroup: str(r.item_group),
      variantKey: computeVariantKey(str(r.item_group), (r.variants ?? null) as VariantAttrs | null),
      warehouseId, selling: !!warehouseId && typeOf.has(warehouseId) && !isNonSellingWarehouseType(typeOf.get(warehouseId)),
      dated: !!(day(r.line_delivery_date) ?? day(so?.customer_delivery_date)),
      remaining: Math.max(0, num(r.qty) - (shipped.get(String(r.id)) ?? 0)),
      held: heldQtyOf(str(r.stock_status), num(r.stock_qty_ready)),
      incoming: incoming.get(String(r.id)) ?? 0,
    };
  });
  return { ok: true, demand: demandLinesOf(companyId, lines) };
}
