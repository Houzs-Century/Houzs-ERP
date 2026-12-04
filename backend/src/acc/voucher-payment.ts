/* A VOUCHER IS NOT MONEY IN THE BANK (owner 2026-12-04: 他是voucher 来的 … 主办会还钱).
   A fair organiser's cash voucher that a customer pays with is keyed as Bank
   transfer / DuitNow with the Voucher sub-type; the organiser pays it back later.
   Until then it is money owed to us, booked on VOUCHER RECEIVED (322-0000, the
   account AutoCount used), never in a bank: no bank statement carries it and no
   money-in report counts it. When the organiser pays, Finance books that bank
   line to VOUCHER RECEIVED with Record journal. One test, used by the posting
   rule, the bank lists and the money-in reports. */
export const isVoucherPayment = (method: string, onlineType: string | null): boolean =>
  method === 'transfer' && /voucher/i.test(onlineType ?? '');
