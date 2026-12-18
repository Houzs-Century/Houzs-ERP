/* The trade finance reminder (owner 2026-12-17: 日期到的时候会跳提醒，要去做 PV), the
   daily job's own logic over fake PostgREST with the bell and the role lookup
   stubbed:
     • per company, ONE bell note listing the repayments due today and those
       overdue and still owed, to whoever may make a payment voucher there; the
       ones due later and the ones already repaid are not in it; each line and
       the total say what is repaid, principal + interest + fee, with the three
       parts (owner 2026-12-18: 会有手续费和利息);
     • a company with nothing due gets no note and asks nobody;
     • a company where nobody may make a voucher is reported, not skipped quietly. */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import type { Env } from '../src/types';

const holders = vi.fn<(env: unknown, key: string, opts: { companyId: number }) => Promise<number[]>>();
const posted: Array<Record<string, unknown>> = [];
vi.mock('../src/services/permissionHolders', () => ({ usersHoldingPermission: (...a: [unknown, string, { companyId: number }]) => holders(...a) }));
vi.mock('../src/services/personalNotice', () => ({ postPersonalNotice: async (_env: unknown, opts: Record<string, unknown>) => { posted.push(opts); } }));

const { runTfDueReminders, tfDueNotice } = await import('../src/scm/lib/tf-due-reminder');

const TODAY = '2026-12-29';
const env = {} as Env;

const pv = (company: number, id: string, over: Row): Row => ({
  id, company_id: company, pv_number: id, payee_name: 'DIGLANT', credit_account_code: '310-0100', voucher_date: '2026-11-20',
  tf_due_date: null, tf_interest_sen: null, tf_fee_sen: null, total_sen: 1_000_00, exchange_rate: 1, status: 'POSTED', ...over,
});

function world() {
  return fakeSb({
    accounts: [
      { company_id: 1, account_code: '460-0009', account_name: 'TRADE FINANCE - MAYBANK', account_type: 'LIABILITY', acc_money: false },
      { company_id: 2, account_code: '310-0010', account_name: 'CASH AT BANK - MAYBANK', account_type: 'ASSET', acc_money: true },
    ],
    v_gl_entries: [
      { line_id: 1, company_id: 1, je_no: 'JE-PAID', entry_date: '2026-12-24', account_code: '460-0009', debit_sen: 2_900_000, credit_sen: 0, posted: true, reversed: false, reversed_by_je: null },
    ],
    payment_vouchers: [
      pv(1, 'HC-MBPV-2611-909', { total_sen: 4_250_000, tf_due_date: TODAY, tf_interest_sen: 38_250, tf_fee_sen: 0 }),
      pv(1, 'HC-MBPV-2611-914', { payee_name: 'DUNLOPILLO', total_sen: 3_200_000, tf_due_date: '2026-12-26' }),
      pv(1, 'HC-MTPV-2611-906', { total_sen: 2_900_000, tf_due_date: '2026-12-24' }),
      pv(1, 'HC-MBPV-2611-903', { total_sen: 6_800_000, tf_due_date: '2027-01-08' }),
      pv(2, '2990-PV-1', { total_sen: 5_000_00, tf_due_date: '2027-03-01' }),
    ],
    payment_voucher_lines: [],
  });
}

beforeEach(() => {
  holders.mockReset();
  posted.length = 0;
});

describe('runTfDueReminders', () => {
  test('one note per company with repayments due today or overdue, to whoever makes vouchers there', async () => {
    holders.mockResolvedValue([4, 11]);
    const outcomes = await runTfDueReminders(env, world(), [1, 2], TODAY);
    expect(outcomes).toEqual([
      { companyId: 1, due: 2, recipients: 2, error: null },
      { companyId: 2, due: 0, recipients: 0, error: null },
    ]);
    expect(holders).toHaveBeenCalledTimes(1);
    expect(holders).toHaveBeenCalledWith(env, 'scm.payment_voucher.create', { companyId: 1 });
    expect(posted).toEqual([{
      userIds: [4, 11], category: 'GENERAL', expiresDays: 7,
      title: 'Trade finance to repay: 1 due today, 1 overdue · RM 74,882.50',
      body: 'Overdue since 2026/12/26 · DUNLOPILLO · HC-MBPV-2611-914 · RM 32,000.00 (principal RM 32,000.00, interest not typed, fee not typed)\n'
        + 'Due today · DIGLANT · HC-MBPV-2611-909 · RM 42,882.50 (principal RM 42,500.00, interest RM 382.50, fee RM 0.00)\n'
        + 'Make the repayment payment voucher: the principal debits the trade finance account, the interest and fee their own lines. Each line leaves Daily Bank once its voucher is made.',
      source: 'tf_due:1',
    }]);
  });

  test('nobody to tell is reported and nothing is posted', async () => {
    holders.mockResolvedValue([]);
    const outcomes = await runTfDueReminders(env, world(), [1], TODAY);
    expect(outcomes).toEqual([{ companyId: 1, due: 2, recipients: 0, error: 'nobody in company 1 holds scm.payment_voucher.create by role' }]);
    expect(posted).toEqual([]);
  });

  test('a lookup that fails is reported for that company and the next one still runs', async () => {
    holders.mockRejectedValueOnce(new Error('roles unreadable'));
    const outcomes = await runTfDueReminders(env, world(), [1, 2], TODAY);
    expect(outcomes[0]).toEqual({ companyId: 1, due: 2, recipients: 0, error: 'who makes vouchers: roles unreadable' });
    expect(outcomes[1]).toEqual({ companyId: 2, due: 0, recipients: 0, error: null });
  });
});

describe('tfDueNotice', () => {
  test('a long list is cut with a count of the rest', () => {
    const dues = Array.from({ length: 14 }, (_, i) => ({
      pvId: `p${i}`, pvNumber: `PV-${i}`, payee: '', paidFrom: '310-0100', voucherDate: '2026-11-01', dueDate: TODAY,
      amountSen: 100, interestSen: null, feeSen: 10, repaySen: 110, state: 'today' as const, daysLeft: 0,
    }));
    const note = tfDueNotice(2, dues);
    expect(note.title).toBe('Trade finance to repay: 14 due today · RM 15.40');
    expect(note.body.split('\n')).toHaveLength(14);
    expect(note.body).toContain('Due today · Supplier · PV-0 · RM 1.10 (principal RM 1.00, interest not typed, fee RM 0.10)');
    expect(note.body).toContain('...and 2 more');
    expect(note.source).toBe('tf_due:2');
  });
});
