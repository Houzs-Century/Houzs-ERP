/* binding-mode — which companies track stock BY VARIANT.

   Company 1 (Houzs Century) binds bedframe / sofa / Sofa Accessory / dining /
   (SP) mattress lines to the PO raised for them (owner, ruled 2026-08-10,
   2026-08-29, 2026-08-30, restated 2026-11-10: "Houzs Century does not pick
   stock by spec"). Its readiness reads the bound PO and its stock keys stay
   exactly as they have always been computed. Company 2 (2990) pools by
   variant, so its keys are compared canonically and a new movement joins the
   canonically equal stocked bucket (lib/stock-bucket-key.ts).

   HARD_BOUND_COMPANY_ID lives here (re-exported by so-stock-allocation.ts) so
   the key helpers can read it without an import cycle. When the owner moves
   company 1 to the pooled model, this constant is the switch. */
export const HARD_BOUND_COMPANY_ID = 1;

/** Company 2 (2990) binds its DINING lines SO -> PO exactly like Houzs (owner
 *  decision 2026-12-08, option A): a PO raised for a 2990 dining line serves
 *  only that line. Its other Houzs-bound groups bind on a newer order only
 *  (C2_ORDER_BOUND_GROUPS). The
 *  predicate is `isBoundLineForCompany` (so-stock-allocation.ts). */
export const DINING_BOUND_COMPANY_ID = 2;

/** The groups Houzs binds SO -> PO (with `(SP)` mattress codes, see
 *  `isHardBoundLine` in so-stock-allocation.ts, which owns the rule). */
export const HARD_BOUND_GROUPS: ReadonlySet<string> = new Set(['bedframe', 'sofa', 'fabric_accessory', 'dining']);

/** 2990 groups whose binding depends on the order's creation date (owner
 *  2026-12-17): on an order created on or after 2026-12-17 (the line's
 *  `c2_order_bound` column, stamped from the sales order's own created_at by the
 *  database, migration 20261217T1700_scm_c2_order_bound.sql) a 2990 line binds
 *  exactly like Houzs: bedframe, sofa, Sofa Accessory and (SP) mattress
 *  (`isHardBoundLine` decides; a mattress binds only on an `(SP)` code). Older
 *  2990 orders stay pooled (owner 2026-12-17, option A). This set only says
 *  which lines a caller must read the flag for. */
export const C2_ORDER_BOUND_GROUPS: ReadonlySet<string> = new Set([...HARD_BOUND_GROUPS, 'mattress']);

/** True for a company whose stock is tracked and matched by variant. An
 *  unresolved company (null) keeps the legacy behaviour. */
export function variantTrackedCompany(companyId: number | null | undefined): boolean {
  return companyId != null && companyId !== HARD_BOUND_COMPANY_ID;
}

/** True for a company whose stock writes join a canonically equal bucket and
 *  whose readers compare bucket keys canonically: one physical spec = one
 *  bucket. Every resolved company, Houzs included (the FIFO trigger matches
 *  variant_key exactly, so `legheight=default` beside no legheight split one
 *  PO's IN from its own DO's OUT). This is about the key STRING only: it never
 *  makes company 1 pick stock by spec; hard binding (batch_no /
 *  allocated_batch_no) still decides whose goods they are. */
export function canonicalBucketCompany(companyId: number | null | undefined): boolean {
  return companyId != null;
}
