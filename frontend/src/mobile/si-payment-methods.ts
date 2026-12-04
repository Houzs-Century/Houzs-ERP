import { PAYMENT_METHOD_CODES, PAYMENT_METHOD_DEFAULT_LABELS } from "../vendor/scm/lib/payment-methods";

/** The methods the mobile invoice payment sheet offers. Voucher only where the
 *  company offers it by its own payment-method row, as the order's payments do
 *  (owner 2026-12-04): a company that takes no vouchers has no open VOUCHER
 *  RECEIVED account to book one on. */
export function siPaymentMethods(offersVoucher: boolean): Array<{ value: string; label: string }> {
  return PAYMENT_METHOD_CODES
    .filter((code) => code !== "voucher" || offersVoucher)
    .map((code) => ({ value: code, label: PAYMENT_METHOD_DEFAULT_LABELS[code] }));
}
