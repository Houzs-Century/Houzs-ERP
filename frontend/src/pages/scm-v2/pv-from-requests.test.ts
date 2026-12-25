/* One voucher answering several payment requests (owner 2026-11-04: combine
   payment request 做一张pv — 不同人也可以): which requests may be ticked, the
   link the button opens, and what the voucher is pre-filled with. The server
   side (each request claimed, or none) is pinned in
   backend/tests/paymentRequests.test.ts. */
import { describe, expect, it } from 'vitest';
import type { PaymentRequest } from '../../vendor/scm/lib/payment-request-queries';
import { prefillFromRequests, requestIdsOf } from './pv-from-requests';
import { TICK_VIEWS, combinable, oneVoucherHref } from './PaymentRequestsFinance';

const req = (over: Partial<PaymentRequest>): PaymentRequest => ({
  id: 'a', request_no: '2990-PRQ-2611-002', payee_name: 'CHOW WAI MAN', purpose: 'lalamove', amount_sen: 3320, project_id: null,
  bank_name: 'Maybank', bank_account_no: '5232', bank_account_name: 'CHOW WAI MAN', stage: 'SUBMITTED', refund_source_doc_no: null,
  ...over,
} as PaymentRequest);

describe('combining payment requests into one voucher', () => {
  it('To do and All tick; the answered tabs do not', () => {
    expect([...TICK_VIEWS].sort()).toEqual(['all', 'todo']);
  });

  it('only a waiting, plain payment request can be ticked', () => {
    expect(combinable(req({}))).toBe(true);
    expect(combinable(req({ stage: 'PROCESSING' } as Partial<PaymentRequest>))).toBe(false);
    expect(combinable(req({ refund_source_doc_no: 'SO-1' }))).toBe(false);
  });

  it('the button opens the voucher with every ticked id, and the voucher reads them back once each', () => {
    const href = oneVoucherHref(['a', 'b']);
    expect(href).toBe('/scm/payment-vouchers/new?fromRequests=a,b');
    expect(requestIdsOf(new URL(href, 'http://x').searchParams.get('fromRequests'))).toEqual(['a', 'b']);
    expect(requestIdsOf('a, b,,a')).toEqual(['a', 'b']);
  });

  it('one payee is kept; different payees leave it blank; one line per request; one bank is kept, different banks leave it blank', () => {
    const same = prefillFromRequests([req({}), req({ id: 'b', request_no: '2990-PRQ-2611-003', purpose: 'soy sauce', amount_sen: 749, payee_name: 'chow wai man ' })]);
    expect(same.payeeName).toBe('CHOW WAI MAN');
    expect(same.totalSen).toBe(4069);
    expect(same.payTo).toEqual({ bank: 'Maybank', accountNo: '5232', accountName: 'CHOW WAI MAN' });
    expect(same.banksDiffer).toBe(false);
    expect(same.notes).toBe('lalamove; soy sauce');
    const mixed = prefillFromRequests([req({}), req({ id: 'c', request_no: '2990-PRQ-2611-010', payee_name: 'LOO WEN WEI', purpose: 'meta ads', amount_sen: 11786, bank_account_no: null, bank_account_name: 'LOO WEN WEI' })]);
    expect(mixed.payeeName).toBe('');
    expect(mixed.lines).toEqual([
      { description: '2990-PRQ-2611-002 lalamove', amountSen: 3320, projectId: null },
      { description: '2990-PRQ-2611-010 meta ads', amountSen: 11786, projectId: null },
    ]);
    expect(mixed.notes).toBe('lalamove; meta ads');
    expect(mixed.payTo).toEqual({ bank: '', accountNo: '', accountName: '' });
    expect(mixed.banksDiffer).toBe(true);
    const oneAsks = prefillFromRequests([req({}), req({ id: 'd', bank_name: null, bank_account_no: null, bank_account_name: null })]);
    expect(oneAsks.payTo.accountNo).toBe('5232');
  });

  /* Owner 2026-12-18: one request's Account name held the bank's name, so one
     account read as two and the voucher's bank came up blank. */
  it('the same bank and account number is one account however written; its holder is the name that is a payee', () => {
    const typo = prefillFromRequests([
      req({ payee_name: 'TEST PAYEE', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'EXAMPLE BANK' }),
      req({ id: 'b', payee_name: 'TEST PAYEE', bank_name: 'Example Bank ', bank_account_no: '1234 567-890', bank_account_name: 'TEST PAYEE' }),
    ]);
    expect(typo.payTo).toEqual({ bank: 'EXAMPLE BANK', accountNo: '1234567890', accountName: 'TEST PAYEE' });
    expect(typo.banksDiffer).toBe(false);

    const oneNamed = prefillFromRequests([
      req({ payee_name: 'TEST PAYEE', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: null }),
      req({ id: 'b', payee_name: 'TEST PAYEE', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'TEST PAYEE' }),
    ]);
    expect(oneNamed.payTo).toEqual({ bank: 'EXAMPLE BANK', accountNo: '1234567890', accountName: 'TEST PAYEE' });

    const noPayeeName = prefillFromRequests([
      req({ payee_name: 'TEST PAYEE', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'T PAYEE' }),
      req({ id: 'b', payee_name: 'TEST PAYEE', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'TEST P' }),
    ]);
    expect(noPayeeName.payTo).toEqual({ bank: '', accountNo: '', accountName: '' });
    expect(noPayeeName.banksDiffer).toBe(true);
    const twoPayees = prefillFromRequests([
      req({ payee_name: 'PAYEE ONE', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'PAYEE ONE' }),
      req({ id: 'b', payee_name: 'PAYEE TWO', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'PAYEE TWO' }),
    ]);
    expect(twoPayees.banksDiffer).toBe(true);

    const twoNumbers = prefillFromRequests([
      req({ payee_name: 'TEST PAYEE', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'TEST PAYEE' }),
      req({ id: 'b', payee_name: 'TEST PAYEE', bank_name: 'EXAMPLE BANK', bank_account_no: '1234567891', bank_account_name: 'TEST PAYEE' }),
    ]);
    expect(twoNumbers.payTo).toEqual({ bank: '', accountNo: '', accountName: '' });
    expect(twoNumbers.banksDiffer).toBe(true);

    const bankOnly = prefillFromRequests([
      req({ payee_name: 'PAYEE ONE', bank_name: 'EXAMPLE BANK', bank_account_no: null, bank_account_name: 'PAYEE ONE' }),
      req({ id: 'b', payee_name: 'PAYEE TWO', bank_name: 'EXAMPLE BANK', bank_account_no: null, bank_account_name: 'PAYEE TWO' }),
    ]);
    expect(bankOnly.payTo).toEqual({ bank: '', accountNo: '', accountName: '' });
    expect(bankOnly.banksDiffer).toBe(true);
  });
});
