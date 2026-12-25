// scripts/remove-wrong-account.mjs moves a mistaken account's UNDONE uses to the
// right account and deletes the code. These pin what may move (a cancelled
// voucher, a reversal pair netting to zero) and every refusal, because a fold
// that moved a live posting would move money between bank accounts.
import { describe, expect, it } from 'vitest';

import { planWrongAccountFold } from '../scripts/lib/wrong-account-fold.mjs';

const FROM = '310-0901';
const TO = '310-0010';
const PARENT = '310-0100';

const account = (company_id, extra = {}) => ({
  company_id, account_name: 'WRONG BANK', account_type: 'ASSET', parent_code: PARENT, is_active: false, ...extra,
});
const target = (company_id, extra = {}) => ({
  company_id, account_name: 'CASH AT BANK', account_type: 'ASSET', parent_code: '310-0000', is_active: true, ...extra,
});

/** One cancelled voucher paid from FROM in company 2, its entry and the reversal. */
const undone = (over = {}) => ({
  from: FROM,
  to: TO,
  fromRows: [account(1), account(2)],
  toRows: [target(1), target(2)],
  children: [
    { company_id: 1, account_code: FROM, parent_code: PARENT },
    { company_id: 2, account_code: FROM, parent_code: PARENT },
  ],
  homes: [
    { table: 'accounts', column: 'account_code', n: 2 },
    { table: 'journal_entry_lines', column: 'account_code', n: 2 },
    { table: 'payment_vouchers', column: 'credit_account_code', n: 1 },
    { table: 'acc_bank_letters', column: 'account_code', n: 1 },
  ],
  lines: [
    { id: 'l-1', company_id: 2, journal_entry_id: 'je-1', debit_sen: 0, credit_sen: 50_000 },
    { id: 'l-2', company_id: 2, journal_entry_id: 'je-2', debit_sen: 50_000, credit_sen: 0 },
  ],
  journals: [
    { id: 'je-1', company_id: 2, je_no: 'X-JE-1', entry_date: '2026-11-27', posted: true, reversed: true, reversed_by_je: 'je-2' },
    { id: 'je-2', company_id: 2, je_no: 'X-JE-2', entry_date: '2026-12-07', posted: true, reversed: false, reversed_by_je: 'je-1' },
  ],
  pvs: [{ id: 'pv-1', company_id: 2, pv_number: 'X-PV-1', voucher_date: '2026-11-27', status: 'CANCELLED', total_sen: 50_000 }],
  bankLetters: [{ company_id: 2, letter: 'MT' }],
  toLocks: [{ company_id: 2, month: '2026-10' }],
  ...over,
});

describe('planWrongAccountFold', () => {
  it('moves a cancelled voucher and its reversal pair, deletes the letter and every chart row, and frees the parent', () => {
    const p = planWrongAccountFold(undone());
    expect(p.refusals).toEqual([]);
    expect(p.moveLines.map((l) => [l.id, l.je_no, l.debit_sen, l.credit_sen])).toEqual([
      ['l-1', 'X-JE-1', 0, 50_000],
      ['l-2', 'X-JE-2', 50_000, 0],
    ]);
    expect(p.movePvs.map((v) => v.pv_number)).toEqual(['X-PV-1']);
    expect(p.deleteLetters).toEqual([{ company_id: 2, letter: 'MT' }]);
    expect(p.deleteAccounts.map((a) => a.company_id)).toEqual([1, 2]);
    expect(p.leafAgain).toEqual([{ company_id: 1, code: PARENT }, { company_id: 2, code: PARENT }]);
  });

  it('has nothing to do once the account is gone, which is what a second run sees', () => {
    const p = planWrongAccountFold(undone({ fromRows: [] }));
    expect(p.nothing).toBe(true);
    expect(p.refusals).toEqual([]);
  });

  it('refuses a live posting: an entry that is not half of a reversal pair', () => {
    const p = planWrongAccountFold(undone({
      lines: [{ id: 'l-1', company_id: 2, journal_entry_id: 'je-1', debit_sen: 0, credit_sen: 50_000 }],
      journals: [{ id: 'je-1', company_id: 2, je_no: 'X-JE-1', entry_date: '2026-11-27', posted: true, reversed: false, reversed_by_je: null }],
    }));
    expect(p.refusals.join(' ')).toMatch(/X-JE-1 is a live posting/);
    expect(p.refusals.join(' ')).toMatch(/does not net to zero in company 2/);
  });

  it('refuses a pair whose reversal does not point back, or whose amounts do not cancel', () => {
    const oneWay = undone();
    oneWay.journals[1] = { ...oneWay.journals[1], reversed_by_je: null };
    expect(planWrongAccountFold(oneWay).refusals.join(' ')).toMatch(/live posting/);

    const uneven = undone();
    uneven.lines[1] = { ...uneven.lines[1], debit_sen: 40_000 };
    expect(planWrongAccountFold(uneven).refusals).toEqual([
      'X-JE-1 / X-JE-2 do not cancel on 310-0901 (-10000 sen): the reversal is not a mirror of its original.',
      '310-0901 does not net to zero in company 2 (-10000 sen): something on it is still live.',
    ]);
  });

  it('refuses a voucher that still pays from the wrong account', () => {
    const p = planWrongAccountFold(undone({
      pvs: [{ id: 'pv-1', company_id: 2, pv_number: 'X-PV-1', voucher_date: '2026-11-27', status: 'POSTED', total_sen: 50_000 }],
    }));
    expect(p.refusals).toEqual(['X-PV-1 (POSTED) still pays from 310-0901: only a cancelled voucher moves.']);
  });

  it('refuses a column it does not clear, so no row is left pointing at a deleted code', () => {
    const p = planWrongAccountFold(undone({
      homes: [...undone().homes, { table: 'acc_vendor_memory', column: 'debit_account_code', n: 3 }],
    }));
    expect(p.refusals).toEqual(['310-0901 is also held by acc_vendor_memory.debit_account_code (3 row(s)); this fold does not clear that column.']);
  });

  it('refuses a target that cannot take the postings in that company', () => {
    expect(planWrongAccountFold(undone({ toRows: [target(1)] })).refusals).toEqual(['310-0010 does not exist in company 2.']);
    expect(planWrongAccountFold(undone({ toRows: [target(1), target(2, { is_active: false })] })).refusals)
      .toEqual(['310-0010 is switched off in company 2.']);
    expect(planWrongAccountFold(undone({ toRows: [target(1), target(2, { account_type: 'EXPENSE' })] })).refusals)
      .toEqual(['310-0010 is EXPENSE but 310-0901 is ASSET in company 2.']);
    const header = undone();
    header.children = [...header.children, { company_id: 2, account_code: '310-0011', parent_code: TO }];
    expect(planWrongAccountFold(header).refusals).toEqual(['310-0010 has sub-accounts in company 2: a header takes no postings.']);
  });

  it('refuses when a moved line would land in a locked bank month of the target', () => {
    const p = planWrongAccountFold(undone({ toLocks: [{ company_id: 2, month: '2026-11' }] }));
    expect(p.refusals).toEqual(["310-0010's bank month 2026-11 is locked in company 2, and X-JE-1 would land in it."]);
  });

  it('refuses an account that has its own sub-accounts', () => {
    const p = planWrongAccountFold(undone({
      children: [...undone().children, { company_id: 1, account_code: '310-0902', parent_code: FROM }],
    }));
    expect(p.refusals).toEqual(['310-0901 has a sub-account 310-0902 in company 1: move or delete it first.']);
  });

  it('leaves a parent that keeps other sub-accounts as a header', () => {
    const p = planWrongAccountFold(undone({
      children: [...undone().children, { company_id: 1, account_code: '310-0102', parent_code: PARENT }],
    }));
    expect(p.leafAgain).toEqual([{ company_id: 2, code: PARENT }]);
  });

  it('refuses codes that are not two different account codes', () => {
    expect(planWrongAccountFold(undone({ to: FROM })).refusals).toHaveLength(1);
    expect(planWrongAccountFold(undone({ from: '310-61' })).refusals).toHaveLength(1);
  });
});
