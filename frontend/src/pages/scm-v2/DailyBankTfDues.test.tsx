/* Daily Bank's "Trade finance to repay" (owner 2026-12-17: 今天会显示未来需要还的
   trade finance 的钱): the board lists each repayment still owed with its due
   date, how far off it is, who was paid and by which voucher, what the bank
   takes (principal + interest, owner 2026-12-18: 重要的是利息罢了; no fee) with
   the two parts beneath, and the total; the hero says it in one line; nothing
   owed, nothing shown; a list that could not be read says so. The list and its states come from the server
   (backend/tests/dailyBankTfDues.test.ts). Both Accounts pages, the original and the
   cash book, list the same as their last block (owner 2026-12-18: 这里我要看到未来tf的还款;
   这里最下面就是会显示未来到期还款的tf): each line's amount, each due month's subtotal in its
   own column (一个column detail 和每个月subtotal), the total, and the closing less it
   (也要显示现有的closing 减掉这个trade finance to repay); neither closing moves. */

import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test } from 'vitest';
import type { DailyBankBoard, DailyBankTfDue } from './accounting-phase1-queries';
import { DailyBankBoardView, tfDueHeroLine, tfDueParts, tfDueTag } from './DailyBankBoard';
import { DailyBankAccounts } from './DailyBankAccounts';

const due = (over: Partial<DailyBankTfDue>): DailyBankTfDue => ({
  pvId: 'pv-1', pvNumber: 'HC-MBPV-2611-909', payee: 'DIGLANT', paidFrom: '310-0100',
  voucherDate: '2026-11-20', dueDate: '2026-12-29', amountSen: 4_250_000, interestSen: null, repaySen: 4_250_000,
  state: 'today', daysLeft: 0, ...over,
});

const board = (over: Partial<DailyBankBoard>): DailyBankBoard => ({
  date: '2026-12-29', blocks: [], transit: [], totalClosingSen: 0, totalTransitSen: 0, pendingApprovalSen: 0, availableSen: 0,
  unassignedTransit: [], unassignedPending: [], book: 'ledger', notStarted: [], note: '', ...over,
});

const DUES = [
  due({ pvId: 'pv-o', pvNumber: 'HC-MBPV-2611-914', payee: 'DUNLOPILLO', dueDate: '2026-12-26', amountSen: 3_200_000, repaySen: 3_200_000, state: 'overdue', daysLeft: -3 }),
  due({ interestSen: 38_250, repaySen: 4_288_250 }),
  due({ pvId: 'pv-u', pvNumber: 'HC-MBPV-2611-903', payee: 'EADECO', dueDate: '2027-01-08', amountSen: 6_800_000, interestSen: 51_000, repaySen: 6_851_000, state: 'upcoming', daysLeft: 10 }),
];

const draw = (b: DailyBankBoard) => render(
  <MemoryRouter><DailyBankBoardView board={b} onOpenAccount={() => undefined} cashbook={null} /></MemoryRouter>,
);

describe('Trade finance to repay', () => {
  test('each line: the due date, how far off, who was paid and by which voucher, what the bank takes with its parts; then the total', () => {
    draw(board({ tfDues: DUES, tfDueSen: 14_339_250, tfDuesError: null }));
    const card = screen.getByLabelText('Trade finance to repay');
    const rows = [...card.querySelectorAll('[class*="listRow"]')].map((r) => r.textContent);
    expect(rows).toEqual([
      '2026/12/26Overdue 3 daysDUNLOPILLO · paid 2026/11/20 by HC-MBPV-2611-914'
        + 'Principal RM 32,000.00 · Interest not typedRM 32,000.00',
      '2026/12/29Due this dayDIGLANT · paid 2026/11/20 by HC-MBPV-2611-909'
        + 'Principal RM 42,500.00 · Interest RM 382.50RM 42,882.50',
      '2027/01/08In 10 daysEADECO · paid 2026/11/20 by HC-MBPV-2611-903'
        + 'Principal RM 68,000.00 · Interest RM 510.00RM 68,510.00',
    ]);
    expect(within(card).getByText('RM 143,392.50')).toBeTruthy();
    expect(within(card).getByText('HC-MBPV-2611-914').getAttribute('href')).toBe('/scm/payment-vouchers/pv-o');
    expect(screen.getByText('RM 143,392.50 of trade finance to repay (1 overdue, next due 2026/12/29). Not taken off any bank until the repayment voucher is made.')).toBeTruthy();
  });

  test('a line\'s parts in words; an older board without the total adds what each line repays', () => {
    expect(tfDueParts(due({ interestSen: 0 }))).toBe('Principal RM 42,500.00 · Interest RM 0.00');
    expect(tfDueParts(due({}))).toBe('Principal RM 42,500.00 · Interest not typed');
    expect(tfDueHeroLine(board({ tfDues: [DUES[1]!] }))).toBe('RM 42,882.50 of trade finance to repay (next due 2026/12/29). Not taken off any bank until the repayment voucher is made.');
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

describe('both Accounts pages: trade finance to repay as the last block', () => {
  const drawAccounts = (b: DailyBankBoard) => render(
    <MemoryRouter><DailyBankAccounts board={b} focus={null} future={false} /></MemoryRouter>,
  );
  const OWED = { totalClosingSen: 9_042_00, tfDues: DUES, tfDueSen: 14_339_250, tfDuesError: null };
  const rows = (list: HTMLElement) => [...list.querySelectorAll('[class*="listRow"]')].map((r) => r.textContent);
  const lastBlock = () => { const all = document.querySelectorAll('section'); return all[all.length - 1]; };

  const cells = (list: HTMLElement) => [...list.querySelectorAll('[class*="listRow"]')].map((r) => [...r.children].map((c) => c.textContent));

  test.each(['ledger', 'cashbook'] as const)('%s: at the bottom, each line\'s date (overdue and due this day marked), who and which voucher, what the bank takes; each month\'s subtotal in its own column; the total; the closing less it', (book) => {
    drawAccounts(board({ ...OWED, book }));
    const list = screen.getByLabelText('Trade finance to repay');
    expect(lastBlock()).toBe(list);
    expect(screen.getByLabelText('Closing · all bank & cash').nextElementSibling).toBe(list);
    expect(cells(list)).toEqual([
      ['Due date', 'Supplier · voucher', 'Detail', 'Month subtotal'],
      ['2026/12/26Overdue 3 days', 'DUNLOPILLO · HC-MBPV-2611-914', '32,000.00', ''],
      ['2026/12/29Due this day', 'DIGLANT · HC-MBPV-2611-909', '42,882.50', '74,882.50'],
      ['2027/01/08', 'EADECO · HC-MBPV-2611-903', '68,510.00', '68,510.00'],
      ['Total', '143,392.50'],
      ['Closing less trade finance to repay 9,042.00 − 143,392.50', '(134,350.50)'],
    ]);
    expect(rows(list)).toContain('Total143,392.50');
    expect(within(list).getByText('42,882.50').getAttribute('title')).toBe('Principal RM 42,500.00 · Interest RM 382.50');
    expect(within(list).getByText('74,882.50').getAttribute('title')).toBe('Dec 2026 subtotal');
    expect(within(list).getByText('74,882.50').getAttribute('data-month')).toBe('Dec 2026');
    expect(within(list).getByText('(134,350.50)').className).toMatch(/negative/);
    expect(within(list).getByText('HC-MBPV-2611-914').getAttribute('href')).toBe('/scm/payment-vouchers/pv-o');
  });

  test('a closing larger than what is owed reads plain, not red', () => {
    drawAccounts(board({ ...OWED, totalClosingSen: 20_000_000 }));
    const after = within(screen.getByLabelText('Trade finance to repay')).getByText('56,607.50');
    expect(after.className).not.toMatch(/negative/);
  });

  test('below what is not tied to a bank, too', () => {
    const pending = { id: 'pv-p', pvNumber: 'HC-PV-2612-901', payee: 'TNB', description: 'Electricity', voucherDate: '2026-12-29', accountCode: null, amountSen: 1_000_00 };
    drawAccounts(board({ ...OWED, unassignedPending: [pending] }));
    const list = screen.getByLabelText('Trade finance to repay');
    expect(screen.getByLabelText('Not tied to a bank').nextElementSibling).toBe(list);
    expect(lastBlock()).toBe(list);
  });

  test.each(['ledger', 'cashbook'] as const)('%s: the closing does not move; nothing owed, nothing shown', (book) => {
    drawAccounts(board({ ...OWED, book }));
    const withList = screen.getByLabelText('Closing · all bank & cash').textContent;
    cleanup();
    drawAccounts(board({ ...OWED, book, tfDues: [], tfDueSen: 0 }));
    expect(screen.queryByLabelText('Trade finance to repay')).toBeNull();
    expect(screen.getByLabelText('Closing · all bank & cash').textContent).toBe(withList);
    expect(withList).toContain('9,042.00');
  });

  test('a list that could not be read says so, with no total and no closing less it', () => {
    drawAccounts(board({ ...OWED, tfDues: [], tfDueSen: 0, tfDuesError: 'payment vouchers: timeout' }));
    expect(screen.getByRole('alert').textContent).toBe('The trade finance list could not be read: payment vouchers: timeout');
    expect(screen.queryByText('Month subtotal')).toBeNull();
    expect(screen.queryByText(/Closing less trade finance/)).toBeNull();
  });
});
