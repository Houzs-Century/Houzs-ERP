/* Daily Bank's "Trade finance to repay" (owner 2026-12-17: 今天会显示未来需要还的
   trade finance 的钱): the board lists each repayment still owed with its due
   date, how far off it is, who was paid and by which voucher, and the total; the
   hero says it in one line; nothing owed, nothing shown; a list that could not be
   read says so. The list and its states come from the server
   (backend/tests/dailyBankTfDues.test.ts). */

import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test } from 'vitest';
import type { DailyBankBoard, DailyBankTfDue } from './accounting-phase1-queries';
import { DailyBankBoardView, tfDueHeroLine, tfDueTag } from './DailyBankBoard';

const due = (over: Partial<DailyBankTfDue>): DailyBankTfDue => ({
  pvId: 'pv-1', pvNumber: 'HC-MBPV-2611-909', payee: 'DIGLANT', paidFrom: '310-0100',
  voucherDate: '2026-11-20', dueDate: '2026-12-29', amountSen: 4_250_000, state: 'today', daysLeft: 0, ...over,
});

const board = (over: Partial<DailyBankBoard>): DailyBankBoard => ({
  date: '2026-12-29', blocks: [], transit: [], totalClosingSen: 0, totalTransitSen: 0, pendingApprovalSen: 0, availableSen: 0,
  unassignedTransit: [], unassignedPending: [], book: 'ledger', notStarted: [], note: '', ...over,
});

const DUES = [
  due({ pvId: 'pv-o', pvNumber: 'HC-MBPV-2611-914', payee: 'DUNLOPILLO', dueDate: '2026-12-26', amountSen: 3_200_000, state: 'overdue', daysLeft: -3 }),
  due({}),
  due({ pvId: 'pv-u', pvNumber: 'HC-MBPV-2611-903', payee: 'EADECO', dueDate: '2027-01-08', amountSen: 6_800_000, state: 'upcoming', daysLeft: 10 }),
];

const draw = (b: DailyBankBoard) => render(
  <MemoryRouter><DailyBankBoardView board={b} onOpenAccount={() => undefined} cashbook={null} /></MemoryRouter>,
);

describe('Trade finance to repay', () => {
  test('each line: the due date, how far off, who was paid and by which voucher, the amount; then the total', () => {
    draw(board({ tfDues: DUES, tfDueSen: 14_250_000, tfDuesError: null }));
    const card = screen.getByLabelText('Trade finance to repay');
    const rows = [...card.querySelectorAll('[class*="listRow"]')].map((r) => r.textContent);
    expect(rows).toEqual([
      '2026/12/26Overdue 3 daysDUNLOPILLO · paid 2026/11/20 by HC-MBPV-2611-914RM 32,000.00',
      '2026/12/29Due this dayDIGLANT · paid 2026/11/20 by HC-MBPV-2611-909RM 42,500.00',
      '2027/01/08In 10 daysEADECO · paid 2026/11/20 by HC-MBPV-2611-903RM 68,000.00',
    ]);
    expect(within(card).getByText('RM 142,500.00')).toBeTruthy();
    expect(within(card).getByText('HC-MBPV-2611-914').getAttribute('href')).toBe('/scm/payment-vouchers/pv-o');
    expect(screen.getByText('RM 142,500.00 of trade finance to repay (1 overdue, next due 2026/12/29). Not taken off any bank until the repayment voucher is made.')).toBeTruthy();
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
