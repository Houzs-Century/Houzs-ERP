/* ----------------------------------------------------------------------------
   bound-line-ordered — how much of a HARD-BOUND sales-order line is already on
   a live purchase order, counted per LINE and whatever screen raised it.

   Why this exists (owner 2026-09-14, the custom pillow ruling). The bulk convert
   has two caps and neither sees the other's purchase orders:
     · an MRP-origin convert has NO per-line cap — "reference-only, infinitely
       convertible", because for a POOLED SKU the MRP shortage is the guard;
     · the ordinary cap is `qty - po_qty_picked`, and `recomputeSoPicked`
       deliberately leaves MRP-origin lines out of `po_qty_picked`.
   For a bound line (company 1: sofa / bedframe / (SP) mattress / custom pillow)
   the purchase order IS the line's supply, so ordering it a second time is a
   second set of goods nobody can use. That is how production got custom pillow
   lines ordered twice (HC-SO-013236, HC-SO-013310, HC-SO-013322 each on an
   imported PO plus an MRP-origin HC-PO-2609-0xx; HC-SO-013503 on HC-PO-2609-091
   then HC-PO-2609-101).

   The count is the allocator's own (`loadLinkedPoQty`, hard-bound-batch-binding.ts),
   so the convert cap and the binder can never disagree about how many units of a
   line live purchase orders hold:
     · CANCELLED / DRAFT holds nothing — MRP's `PO_DEAD` live set;
     · an open PO holds max(ordered, received);
     · a RECEIVED / CLOSED PO holds what was received — a short-closed
       remainder is not coming, so the line may be converted for it again;
     · a consolidated PO line with allocation slices (0235) counts by slice, and
       its own so_item_id is ignored — the slices supersede it.
   With two counts, a PO for 2 short-closed at 1 left the binder covering the
   missing unit from free stock while the cap refused converting it; with no
   free stock the line could never be supplied.
   -------------------------------------------------------------------------- */

import { isBoundLineForCompany } from './so-stock-allocation';
import { loadLinkedPoQty } from './hard-bound-batch-binding';

type BoundCandidate = { id: string; item_group: string | null; item_code: string | null; c2_order_bound: boolean | null };

/**
 * `soItemId -> units live purchase orders hold`, for the bound lines among
 * `rows` only. A pooled line gets no entry and costs no read.
 *
 * `companyId` is REQUIRED: binding is a company-1 rule, and a caller that did not
 * say which company it is must not silently get either answer (CLAUDE.md, BUG
 * CLASS optional-param-noop). `null` binds nothing — the pre-existing behaviour.
 * A failed read throws (inside loadLinkedPoQty): "nothing ordered" is the
 * permissive direction, exactly the double order this guard exists to stop.
 */
export async function loadBoundOrderedQty(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client is untyped
  sb: any,
  companyId: number | null,
  rows: readonly BoundCandidate[],
): Promise<Map<string, number>> {
  const ids = [...new Set(rows.filter((r) => isBoundForCompany(companyId, r)).map((r) => r.id))];
  if (ids.length === 0 || companyId == null) return new Map();
  return loadLinkedPoQty(sb, companyId, ids);
}

/** Does every convert — MRP-origin included — cap this line? The company's
 *  bound lines only (isBoundLineForCompany: company 1's bound groups, 2990's
 *  dining, and bedframe / sofa on an order created from 2026-12-17); everything else keeps the pooled model's caps unchanged. */
export function isBoundForCompany(companyId: number | null, row: Omit<BoundCandidate, 'id'>): boolean {
  return isBoundLineForCompany(companyId, row.item_group, row.item_code, row.c2_order_bound);
}

/** The pick count a cap should use: the recorded `po_qty_picked`, raised to
 *  what live purchase orders already hold for a bound line. Never lowered. */
export function boundAwarePicked(
  row: { id: string; po_qty_picked: number | null },
  boundOrdered: ReadonlyMap<string, number>,
): number {
  return Math.max(Number(row.po_qty_picked ?? 0), boundOrdered.get(row.id) ?? 0);
}
