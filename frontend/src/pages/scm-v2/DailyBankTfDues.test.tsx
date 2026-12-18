/* Daily Bank's "Trade finance to repay" (owner 2026-12-17: 今天会显示未来需要还的
   trade finance 的钱): the board lists each repayment still owed with its due
   date, how far off it is, who was paid and by which voucher, what the bank
   takes (principal + interest + fee, owner 2026-12-18: 会有手续费和利息) with the
   three parts beneath, and the total; the hero says it in one line; nothing
   owed, nothing shown; a list that could not be read says so. The list and its states come from the server
   (backend/tests/dailyBankTfDues.test.ts). */

import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test } from 'vitest';
import type { DailyBankBoard, DailyBankTfDue } from './accounting-phase1-queries';
import { DailyBankBoardView, tfDueHeroLine, tfDueParts, tfDueTag } from './DailyBankBoard';

const due = (over: Partial<DailyBankTfDue>): DailyBankTfDue => ({
  pvId: 'pv-1', pvNumber: 'HC-MBPV-2611-909', payee: 'DIGLANT', paidFrom: '310-0100',
  voucherDate: '2026-11-20', dueDate: '2026-12-29', amountSen: 4_250_000, interestSen: null, feeSen: null, repaySen: 4_250_000,
  state: 'today', daysLeft: 0, ...over,
});

const board = (over: Partial<DailyBankBoard>): DailyBankBoard => ({
  date: '2026-12-29', blocks: [], transit: [], totalClosingSen: 0, totalTransitSen: 0, pendingApprovalSen: 0, availableSen: 0,
  unassignedTransit: [], unassignedPending: [], book: 'ledger', notStarted: [], note: '', ...over,
});

const DUES = [
  due({ pvId: 'pv-o', pvNumber: 'HC-MBPV-2611-914', payee: 'DUNLOPILLO', dueDate: '2026-12-26', amountSen: 3_200_000, repaySen: 3_200_000, state: 'overdue', daysLeft: -3 }),
  due({ interestSen: 38_250, feeSen: 5_000, repaySen: 4_293_250 }),
  due({ pvId: 'pv-u', pvNumber: 'HC-MBPV-2611-903', payee: 'EADECO', dueDate: '2027-01-08', amountSen: 6_800_000, interestSen: 51_000, repaySen: 6_851_000, state: 'upcoming', daysLeft: 10 }),
];

const draw = (b: DailyBankBoard) => render(
  <MemoryRouter><DailyBankBoardView board={b} onOpenAccount={() => undefined} cashbook={null} /></MemoryRouter>,
);

describe('Trade finance to repay', () => {
  test('each line: the due date, how far off, who was paid and by which voucher, what the bank takes with its parts; then the total', () => {
    draw(board({ tfDues: DUES, tfDueSen: 14_344_250, tfDuesError: null }));
    const card = screen.getByLabelText('Trade finance to repay');
    const rows = [...card.querySelectorAll('[class*="listRow"]')].map((r) => r.textContent);
    expect(rows).toEqual([
      '2026/12/26Overdue 3 daysDUNLOPILLO · paid 2026/11/20 by HC-MBPV-2611-914'
        + 'Principal RM 32,000.00 · Interest not typed · Fee not typedRM 32,000.00',
      '2026/12/29Due this dayDIGLANT · paid 2026/11/20 by HC-MBPV-2611-909'
        + 'Principal RM 42,500.00 · Interest RM 382.50 · Fee RM 50.00RM 42,932.50',
      '2027/01/08In 10 daysEADECO · paid 2026/11/20 by HC-MBPV-2611-903'
        + 'Principal RM 68,000.00 · Interest RM 510.00 · Fee not typedRM 68,510.00',
    ]);
    expect(within(card).getByText('RM 143,442.50')).toBeTruthy();
    expect(within(card).getByText('HC-MBPV-2611-914').getAttribute('href')).toBe('/scm/payment-vouchers/pv-o');
    expect(screen.getByText('RM 143,442.50 of trade finance to repay (1 overdue, next due 2026/12/29). Not taken off any bank until the repayment voucher is made.')).toBeTruthy();
  });

  test('a line\'s parts in words; an older board without the total adds what each line repays', () => {
    expect(tfDueParts(due({ interestSen: 0, feeSen: 1_250 }))).toBe('Principal RM 42,500.00 · Interest RM 0.00 · Fee RM 12.50');
    expect(tfDueHeroLine(board({ tfDues: [DUES[1]!] }))).toBe('RM 42,932.50 of trade finance to repay (next due 2026/12/29). Not taken off any bank until the repayment voucher is made.');
  });

  test('nothing owed: no card and no hero line', () => {
    draw(board({ tfDues: [], tfDueSen: 0, tfDuesError: null }));
    expect(screen.queryByLabelText('Trade finance to repay')).toBeNull();
    expect(screen.queryByText(/of trade finance to repay/)).toBeNull();
  });

  test('a list that could not be read says so', () => {
    draw(board({ tfDues: [], tfDueSen: 0, tfDuesError: 'payment vouchers: timeout' }));
    expect(screen.getByRole('alert').textContent).toBe('The trade finance list could not be read: payment vouchers: timeout');
  });

  test('the tag and the hero line in words', () => {
    expect(tfDueTag(due({ state: 'overdue', daysLeft: -1 })).label).toBe('Overdue 1 day');
    expect(tfDueTag(due({ state: 'upcoming', daysLeft: 1 })).label).toBe('In 1 day');
    expect(tfDueHeroLine(board({ tfDues: [DUES[0]!], tfDueSen: 3_200_000 }))).toBe('RM 32,000.00 of trade finance to repay (1 overdue). Not taken off any bank until the repayment voucher is made.');
    expect(tfDueHeroLine(board({}))).toBeNull();
  });
});
