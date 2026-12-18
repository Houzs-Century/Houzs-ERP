/* Trade finance still to repay (owner 2026-12-17: 今天会显示未来需要还的 trade finance
   的钱; 日期到的时候会跳提醒，要去做 PV). A payment with a due date is owed until a
   debit of the same amount on the trade finance account, dated on or after the
   payment, repays it; one debit repays one payment, the pair nearest the due
   date first. The interest and fee typed beside the date (owner 2026-12-18:
   会有手续费和利息) are repaid with the principal but never change the pairing:
   the repayment voucher debits the principal to the trade finance account and
   the interest to its own line. */
import { describe, expect, it } from 'vitest';
import { daysBetween, openTfDues, tfDuesToRepayNow, tfRepaySen, type TfDue } from './tf-due';

const due = (over: Partial<TfDue>): TfDue => ({
  pvId: 'pv-1', pvNumber: 'HC-MBPV-2611-909', payee: 'DIGLANT', paidFrom: '310-0100',
  voucherDate: '2026-11-20', dueDate: '2026-12-29', amountSen: 4_250_000, interestSen: null, feeSen: null, ...over,
});

describe('openTfDues', () => {
  it('a debit of the same amount after the payment repays it; another amount does not', () => {
    expect(openTfDues([due({})], [{ date: '2026-12-29', amountSen: 4_250_000, ref: 'HC-MBPV-2612-920' }], '2026-12-30')).toEqual([]);
    const open = openTfDues([due({})], [{ date: '2026-12-29', amountSen: 4_249_900, ref: 'HC-MBPV-2612-920' }], '2026-12-30');
    expect(open.map((d) => d.pvNumber)).toEqual(['HC-MBPV-2611-909']);
  });

  it('a debit dated before the payment repaid something else', () => {
    const open = openTfDues([due({})], [{ date: '2026-11-19', amountSen: 4_250_000, ref: 'JE-OLD' }], '2026-12-01');
    expect(open).toHaveLength(1);
  });

  it('one debit repays one payment: of two with the same amount, the one due nearest the debit is repaid', () => {
    const older = due({ pvId: 'pv-a', pvNumber: 'HC-PV-A', voucherDate: '2026-09-01', dueDate: '2026-10-01' });
    const newer = due({ pvId: 'pv-b', pvNumber: 'HC-PV-B', voucherDate: '2026-11-01', dueDate: '2026-12-01' });
    const open = openTfDues([older, newer], [{ date: '2026-12-01', amountSen: 4_250_000, ref: 'HC-PV-PAY' }], '2026-12-02');
    expect(open.map((d) => [d.pvNumber, d.state, d.daysLeft])).toEqual([['HC-PV-A', 'overdue', -62]]);
  });

  it('each is overdue, due on the day or upcoming as of the day asked, soonest due first', () => {
    const open = openTfDues([
      due({ pvId: 'c', pvNumber: 'C', dueDate: '2027-01-13' }),
      due({ pvId: 'a', pvNumber: 'A', dueDate: '2026-12-16', amountSen: 1 }),
      due({ pvId: 'b', pvNumber: 'B', dueDate: '2026-12-17', amountSen: 2 }),
    ], [], '2026-12-17');
    expect(open.map((d) => [d.pvNumber, d.state, d.daysLeft])).toEqual([['A', 'overdue', -1], ['B', 'today', 0], ['C', 'upcoming', 27]]);
    expect(tfDuesToRepayNow(open).map((d) => d.pvNumber)).toEqual(['A', 'B']);
  });

  it('a past day sees only what was owed then: a later payment is not listed and a later repayment has not happened', () => {
    const later = due({ pvId: 'late', pvNumber: 'LATE', voucherDate: '2026-12-20' });
    const repaid = due({ pvId: 'r', pvNumber: 'R', amountSen: 3_150_000 });
    const repayment = [{ date: '2026-12-29', amountSen: 3_150_000, ref: 'PAY' }];
    expect(openTfDues([later, repaid], repayment, '2026-12-10').map((d) => d.pvNumber)).toEqual(['R']);
    expect(openTfDues([later, repaid], repayment, '2026-12-29').map((d) => d.pvNumber)).toEqual(['LATE']);
  });

  it('what the bank takes on the day is the principal plus the interest and fee typed; nothing typed adds nothing', () => {
    const open = openTfDues([
      due({ pvId: 'typed', pvNumber: 'TYPED', interestSen: 38_250, feeSen: 5_000 }),
      due({ pvId: 'blank', pvNumber: 'BLANK', amountSen: 1_000_000, dueDate: '2027-01-05' }),
    ], [], '2026-12-17');
    expect(open.map((d) => [d.pvNumber, d.amountSen, d.interestSen, d.feeSen, d.repaySen])).toEqual([
      ['TYPED', 4_250_000, 38_250, 5_000, 4_293_250],
      ['BLANK', 1_000_000, null, null, 1_000_000],
    ]);
    expect(tfRepaySen({ amountSen: 100, interestSen: 0, feeSen: 7 })).toBe(107);
  });

  it('a repayment of the principal alone still repays a payment with interest typed', () => {
    const withInterest = due({ interestSen: 38_250, feeSen: 5_000 });
    expect(openTfDues([withInterest], [{ date: '2026-12-29', amountSen: 4_250_000, ref: 'HC-MBPV-2612-920' }], '2026-12-30')).toEqual([]);
    expect(openTfDues([withInterest], [{ date: '2026-12-29', amountSen: 4_293_250, ref: 'WHOLE' }], '2026-12-30')).toHaveLength(1);
  });

  it('counts whole days across months and years', () => {
    expect(daysBetween('2026-12-17', '2027-01-13')).toBe(27);
    expect(daysBetween('2026-12-17', '2026-12-17')).toBe(0);
    expect(daysBetween('2026-12-17', '2026-11-30')).toBe(-17);
  });
});
