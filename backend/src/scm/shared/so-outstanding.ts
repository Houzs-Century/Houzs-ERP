
/** The two reads the rule needs, in sen. */
export interface SoPaidInputs {
  totalRevenueSen: number;
  ledgerPaidSen: number;
}

/**
 * What the SCREEN needs on top of the paid rule: the SECOND total column.
 *
 * A separate interface rather than a field on `SoPaidInputs`. `soOutstandingSen`
 * clamps the total it is GIVEN and reads no column — the CALLER picks the total.
 * The SCREEN picks it via `soDisplayTotalSen` (this interface). The write-back's
 * reader (`readSoOutstandingSen`) answered off `total_revenue_sen` ALONE until
 * 2026-09-12 and now takes the same `local_total_sen` fallback (AutoCount went
 * push-only, so the book must learn a migrated order's balance from the ERP —
 * see that file's header). Keeping `localTotalSen` off `SoPaidInputs` keeps that
 * choice explicit at each call site rather than inherited.
 */
export interface SoBalanceInputs extends SoPaidInputs {
  localTotalSen: number;
}

/**
 * The order total a HUMAN is shown, in sen.
 *
 * `total_revenue_sen` when `recomputeTotals` has run, `local_total_sen`
 * otherwise. Both are 0 only when the order has no total at all, and THAT is
 * the case the balance below refuses to answer.
 */
export function soDisplayTotalSen(a: SoBalanceInputs): number {
  return a.totalRevenueSen > 0 ? a.totalRevenueSen : a.localTotalSen;
}

/**
 * Total minus paid, SIGNED — the one subtraction, shared with the Fair Report.
 *
 * `fairBalanceSen` (scm/lib/fair-report.ts) delegates here. Two names because
 * the two callers choose a different AMOUNT to subtract from — the report uses
 * the figure it prints in its own Amount column — but the arithmetic, and the
 * decision NOT to clamp it, is one rule in one place. A third hand-rolled
 * `total - paid` is what put a stale header column into the report's Balance
 * (docs/bugs/0496-*).
 */
export function signedBalanceSen(
  totalSen: number | null | undefined,
  paidSen: number | null | undefined,
): number {
  const n = (v: number | null | undefined): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return n(totalSen) - n(paidSen);
}

/** How far the payments cover the order; null when it has no total and nothing received. */
export function soPaymentStatus(totalSen: number, paidSen: number): 'paid' | 'partial' | 'unpaid' | null {
  if (totalSen <= 0 && paidSen <= 0) return null;
  if (paidSen >= totalSen) return 'paid';
  return paidSen > 0 ? 'partial' : 'unpaid';
}

/**
 * Everything received on this order, in sen: the payment rows, and nothing else.
 *
 * `scm.mfg_sales_orders.deposit_sen` is NOT money received. It is the deposit
 * the order was written with (the PDF prints it as "Expected deposit"); every
 * deposit actually taken is its own `is_deposit` payment row — SO create, the
 * scan job and the AutoCount cutover importer all write one. The header used to
 * be added whenever no `is_deposit` row existed, for legacy orders whose deposit
 * never reached the ledger. Production had none left; what it did produce was a
 * double: delete the deposit row booked at create, re-key the real amount on the
 * Payments tab, and the stale header came back on top (2990-SO-2612-016 printed
 * Paid RM 3,178 on a RM 3,115 order that had received RM 1,558). docs/bugs/0785
 * was the same double through the scan job.
 *
 * `scm.mfg_sales_orders.paid_sen` is not an input either: it is deprecated, no
 * writer maintains it, and it is 0 on any order paid through the payment drawer.
 */
export function soPaidSen(a: SoPaidInputs): number {
  return a.ledgerPaidSen;
}

/**
 * What the order still owes, in sen. Never negative — an overpayment is a
 * credit, and AutoCount's own UDF_BALANCE is not where a credit belongs.
 *
 * THIS IS THE WRITE-BACK'S RULE, not the screen's. Keep it clamped: it feeds
 * `readSoOutstandingSen` → AutoCount `UDF_BALANCE`, a licensed ledger the ERP
 * must not push a negative into. The SCREEN wants the signed number and calls
 * `soBalanceSen` below — that split is the whole point of having two names.
 */
export function soOutstandingSen(a: SoPaidInputs): number {
  return Math.max(0, a.totalRevenueSen - soPaidSen(a));
}

/**
 * The SIGNED balance for a HUMAN — negative means over-collected, and the UI
 * paints that red (owner 2026-08-16: 「需要可以超收 negative 边红色」).
 *
 * IT SUBTRACTS FROM `soDisplayTotalSen`, NOT FROM `total_revenue_sen`, and that
 * is the whole of this function's history. `total_revenue_sen` is 0 on 2,687 of
 * production's 2,824 live orders — every AutoCount-imported one, where the real
 * figure sits in `local_total_sen` and `recomputeTotals` has never run
 * (probe-so-overpay, run 31938735652). Reading only that column, this answered
 * 0 for all of them, and `GET /:docNo` stamps its answer over the header's own
 * `balance_sen`, so a partly-paid migrated order showed the customer's whole
 * outstanding amount as SETTLED — Total 3,200, Paid 1,600, Balance 0.00 on the
 * owner's phone, while the SO LIST beside it read `balance_sen_live` and said
 * 1,600. Trace:
 * `docs/bugs/0723-the-sales-order-detail-showed-a-paid-up-balance-of-0-on-ever.md`
 *
 * THE FALLBACK IS NOT A GUESS: the cutover importer wrote the ledger row as
 * `paid = total − UDF_BALANCE` against the same `local_total_sen` it stored, so
 * `local_total_sen − paid` reproduces AutoCount's own outstanding figure by
 * construction (`import-ac-outstanding-so.mjs`, and the note on
 * `readSoOutstandingSen`). It cannot mass-produce the red screen the old guard
 * was protecting against either — that subtraction is `min(total, UDF_BALANCE)`,
 * which is negative only where AutoCount itself recorded an over-collection.
 *
 * THE GUARD THAT STAYS: an order with NO total in EITHER column answers 0. A
 * zero total is "unknown", not "owes nothing", and a bare subtraction there
 * would paint money that was never over-collected a large angry red.
 */
export function soBalanceSen(a: SoBalanceInputs): number {
  const total = soDisplayTotalSen(a);
  if (!(total > 0)) return 0;
  return signedBalanceSen(total, soPaidSen(a));
}

/**
 * The header numbers this rule needs, off a raw `mfg_sales_orders` row.
 *
 * Here rather than at the call site so the COLUMN NAMES live beside the rule
 * that uses them — the whole failure mode is a reader picking `balance_sen`,
 * and that is a decision about which column, not about arithmetic. An absent or
 * non-numeric value reads as 0, which is what the SO detail page has always
 * done; the write-back's own reader refuses the document instead, because a
 * screen showing 0 and a ledger asserting 0 are different acts.
 *
 * A CALLER FEEDING `soBalanceSen` MUST SELECT `local_total_sen`. Omitted from
 * the select it reads as 0 here, which puts a migrated order back on the only
 * total it does not have. `HEADER` in `routes/mfg-sales-orders.ts` carries it;
 * the callers that take only `soPaidSen` off this (reports.ts, si-order-deposit)
 * are unaffected either way.
 */
export function soPaidInputsOf(
  header: Record<string, unknown> | null | undefined,
  ledgerPaidSen: number,
): SoBalanceInputs {
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    totalRevenueSen: num(header?.total_revenue_sen),
    localTotalSen: num(header?.local_total_sen),
    ledgerPaidSen,
  };
}
