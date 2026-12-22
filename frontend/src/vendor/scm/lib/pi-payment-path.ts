/* ----------------------------------------------------------------------------
   How a purchase invoice is paid: one answer for the desktop and the phone.

   A supplier invoice is paid with an AP Payment, the payment voucher whose
   purpose is SUPPLIER_PAYMENT (owner flow, 2026-09-02). Finance ticks the
   invoice, the voucher goes through its approval cycle, and posting books the
   journal entry and settles the invoice through scm.settle_pi_paid_sen, which
   clamps to what is owed and refuses a held invoice.

   Until docs/bugs/0889-supplier-invoice-payments-could-skip-the-payment-voucher-and.md
   there was a second way in. The phone's Record Payment
   sheet typed an amount straight onto the invoice through
   PATCH /purchase-invoices/:id/payment: no voucher, no journal entry, no hold
   check, no approval. The desktop's own two buttons led nowhere: Record payment
   opened a `?tab=payments` the page never read, and Mark paid sent RM0, which
   that route refuses. The route now refuses every call, and both surfaces send
   the operator to the AP Payment instead.
   ---------------------------------------------------------------------------- */

import { rowIsHeld, type HoldFields } from '../components/HoldChip';
import { scmAreaEnforced } from '../../../auth/scmAreaEnforced';
import type { AuthUser } from '../../../types';

/** The page-access area `/scm/payment-vouchers/new` is guarded by (App.tsx). */
export const AP_PAYMENT_AREA = 'scm.finance.accounting';

export type PayablePi = HoldFields & {
  id: string;
  status?: string | null;
  total_sen?: number | null;
  paid_sen?: number | null;
  supplier?: { id: string } | null;
};

/**
 * Does this invoice still take a payment? The same test the AP Payment page
 * applies when it lists a supplier's invoices (POSTED or PARTIALLY_PAID with
 * something owed), plus the hold the voucher route refuses. A button that
 * leads to a page where the invoice is not offered is the defect this file
 * exists to end.
 */
export function piAwaitsPayment(pi: PayablePi | null | undefined): boolean {
  if (!pi) return false;
  const st = String(pi.status ?? '').toUpperCase();
  if (st !== 'POSTED' && st !== 'PARTIALLY_PAID') return false;
  if (rowIsHeld(pi)) return false;
  return Number(pi.total_sen ?? 0) - Number(pi.paid_sen ?? 0) > 0;
}

/** The AP Payment screen with this invoice's supplier chosen and the invoice ticked. */
export function apPaymentHrefFor(pi: Pick<PayablePi, 'id' | 'supplier'>): string {
  const q = new URLSearchParams({ type: 'ap' });
  if (pi.supplier?.id) q.set('supplier', pi.supplier.id);
  q.set('pi', pi.id);
  return `/scm/payment-vouchers/new?${q.toString()}`;
}

/** What a greyed-out Record payment button says on hover. */
export const NO_PERMISSION_TIP = 'No permission';

/** The caller fields the AP Payment rule reads: the server-resolved `scm.money.move`
 *  answer, the position's cohort, and whether Finance follows the role's matrix. */
export type ApPaymentCaller = Pick<AuthUser, 'capabilities' | 'scm_l2_configured' | 'scm_finance_configured'> & {
  position_policy?: { cohort?: string | null } | null;
};

/**
 * May this user raise the AP Payment for an invoice? The doors the server opens
 * (HC-0305): `scm.payment_voucher.create` (createPaymentVoucherHandler), a
 * position that may move money (`scm.money.move`, i.e. moneyWriteDenial), and,
 * once Finance follows the role's matrix, Accounting at edit or full. `*` and a
 * god position always may.
 */
export function canOpenApPayment(
  can: (perm: string) => boolean,
  pageAccess: (page: string) => string,
  user: ApPaymentCaller | null | undefined,
): boolean {
  if (can('*') || user?.position_policy?.cohort === 'god') return true;
  if (!can('scm.payment_voucher.create')) return false;
  if (user?.capabilities?.['scm.money.move'] !== true) return false;
  const level = pageAccess(AP_PAYMENT_AREA);
  if (scmAreaEnforced(user, AP_PAYMENT_AREA)) return level === 'edit' || level === 'full';
  return can('scm.access') || level !== 'none';
}

/** What the phone says where its payment sheet used to be. The phone has no
 *  voucher screen, so the sentence names the one that records the payment. */
export const PI_PAYMENT_ROUTE_HINT =
  'Supplier payments are recorded as an AP Payment: Finance, Money out, Payment Vouchers.';
