export type PushRow = {
  id: string;
  order_ref: string | null;
  so_doc_no: string | null;
  customer_name: string | null;
  amount_sen: number | string;
  paid_at: string | null;
  reference: string | null;
  approval_code: string | null;
  slip_key: string | null;
  error: string | null;
  created_at: string;
};

export type ConnectPayment = {
  id: string;
  orderRef: string;
  orderNo: string | null;
  customer: string | null;
  amountSen: number;
  paidOn: string | null;
  bankRef: string | null;
  hasSlip: boolean;
  why: string;
  next: string;
  since: string;
};

const named = (raw: string, word: string): string | null => {
  const m = new RegExp(`${word}\\s+"([^"]*)"`, 'i').exec(raw);
  return m ? m[1]!.trim() || null : null;
};

const ENTER_BY_HAND = 'Enter the payment on the order';

export function paymentReason(raw: string | null, orderFound: boolean): { why: string; next: string } {
  const r = (raw ?? '').trim();
  if (/\balready has a payment of\b/i.test(r)) {
    return {
      why: r.replace(/\s*If this is another payment.*$/i, ''),
      next: `Compare the slip with the order. If it is the same payment, press Already entered. If not, enter this one on the order first.`,
    };
  }
  if (/^no sales order/i.test(r)) {
    return orderFound
      ? { why: 'The order was not in the ERP yet when this payment came. It is now.', next: `${ENTER_BY_HAND}.` }
      : { why: 'No sales order in this company has the number the customer gave.', next: 'Find the right order by the customer name or the amount, then enter the payment there.' };
  }
  if (/sales orders have the/i.test(r)) {
    return { why: 'More than one sales order has this number.', next: 'Check which order the customer paid for, then enter the payment there.' };
  }
  if (/online[_ ](payment )?type/i.test(r)) {
    const type = named(r, 'online[_ ](?:payment )?type');
    return {
      why: type ? `"${type}" is not in this company's list of online payment types.` : 'The slip does not say which kind of online payment it was.',
      next: `${ENTER_BY_HAND} and choose the online type yourself.`,
    };
  }
  if (/^(the )?bank\b/i.test(r)) {
    const bank = named(r, 'bank');
    return {
      why: bank ? `"${bank}" is not in this company's list of card banks.` : 'The slip does not say which bank the card machine belongs to.',
      next: `${ENTER_BY_HAND} and choose the bank yourself.`,
    };
  }
  if (/days old/i.test(r)) {
    return { why: 'The slip was more than 14 days old when it came.', next: `${ENTER_BY_HAND}. A slip this old may need approval there.` };
  }
  if (/in the future/i.test(r)) {
    return { why: 'The date on the slip is in the future.', next: 'Check the date on the slip, then enter the payment on the order.' };
  }
  return { why: r || 'The ERP could not put this payment on an order.', next: `${ENTER_BY_HAND}.` };
}

const blank = (v: string | null): string | null => v?.trim() || null;

export function connectPaymentOf(r: PushRow, orderNo: string | null, since: string): ConnectPayment {
  return {
    id: r.id,
    orderRef: blank(r.order_ref) ?? 'No order number',
    orderNo,
    customer: blank(r.customer_name),
    amountSen: Number(r.amount_sen),
    paidOn: blank(r.paid_at)?.slice(0, 10) ?? null,
    bankRef: blank(r.reference) ?? blank(r.approval_code),
    hasSlip: blank(r.slip_key) !== null,
    ...paymentReason(r.error, orderNo !== null),
    since,
  };
}
