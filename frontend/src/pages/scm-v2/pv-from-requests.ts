// pv-from-requests — what ONE voucher answering several payment requests is
// pre-filled with (owner 2026-11-04: combine payment request 做一张pv — 不同人
// 也可以). One line per request, its number, purpose and amount, in the order
// ticked; the payee only when every request names the same one (else left for
// Finance, as the petty-cash voucher of Scan bills does); the bank only when
// every request that names one names the same account (owner 2026-11-08: the bank in its
// own fields, the Description only what the money is for). Saving sends
// paymentRequestIds and the server claims every request for the voucher.

import type { PaymentRequest } from '../../vendor/scm/lib/payment-request-queries';
import { NO_PAY_TO, isBlankPayTo, payToOf, type PayTo } from './pv-pay-to';

type Req = Pick<PaymentRequest, 'request_no' | 'payee_name' | 'purpose' | 'amount_sen' | 'project_id' | 'bank_name' | 'bank_account_no' | 'bank_account_name'>;

export type RequestsPrefill = {
  payeeName: string;
  notes: string;
  payTo: PayTo;
  banksDiffer: boolean;
  lines: Array<{ description: string; amountSen: number; projectId: number | null }>;
  totalSen: number;
};

const squash = (s: string): string => s.toUpperCase().replace(/\s+/g, ' ').trim();
const numberKey = (s: string): string => s.toUpperCase().replace(/[^0-9A-Z]/g, '');

/* One account is the same bank and account number, however spaced or cased
   (owner 2026-12-18: one request's Account name typed as the bank's name left
   the whole bank blank). A holder named two ways is the name that is a
   request's payee, else whose account it is stays Finance's to type. With no
   number the holder's name must agree too: two people who each wrote only
   "Maybank" are two accounts. */
const accountKey = (b: PayTo): string =>
  numberKey(b.accountNo) ? `${squash(b.bank)}|${numberKey(b.accountNo)}` : `${squash(b.bank)}||${squash(b.accountName)}`;

function oneAccountOf(banks: PayTo[], payeeKeys: Set<string>): PayTo | null {
  if (banks.length === 0 || !banks.every((b) => accountKey(b) === accountKey(banks[0]!))) return null;
  const names = new Map<string, string>();
  for (const b of banks) if (b.accountName && !names.has(squash(b.accountName))) names.set(squash(b.accountName), b.accountName);
  if (names.size <= 1) return { ...banks[0]!, accountName: [...names.values()][0] ?? '' };
  const payees = [...names].filter(([key]) => payeeKeys.has(key)).map(([, name]) => name);
  return payees.length === 1 ? { ...banks[0]!, accountName: payees[0]! } : null;
}

/** The ids in `?fromRequests=a,b,c`, de-duplicated, in order. */
export const requestIdsOf = (param: string | null): string[] =>
  [...new Set((param ?? '').split(',').map((s) => s.trim()).filter(Boolean))];

export function prefillFromRequests(reqs: Req[]): RequestsPrefill {
  const payees = [...new Set(reqs.map((r) => r.payee_name.trim().toUpperCase()))];
  const banks = reqs.map(payToOf).filter((b) => !isBlankPayTo(b));
  const account = oneAccountOf(banks, new Set(reqs.map((r) => squash(r.payee_name))));
  return {
    payeeName: payees.length === 1 ? reqs[0]!.payee_name : '',
    notes: [...new Set(reqs.map((r) => r.purpose.trim()).filter(Boolean))].join('; '),
    payTo: account ?? NO_PAY_TO,
    banksDiffer: banks.length > 0 && account === null,
    lines: reqs.map((r) => ({ description: `${r.request_no} ${r.purpose}`.slice(0, 200), amountSen: r.amount_sen, projectId: r.project_id })),
    totalSen: reqs.reduce((s, r) => s + r.amount_sen, 0),
  };
}
