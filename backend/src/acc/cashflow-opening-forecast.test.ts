import { describe, expect, test } from 'vitest';
import type { DueBill } from './cashflow-docs-forecast';
import type { CashLeg } from './cashflow-pnl-forecast';
import {
  INSTALMENT_PARTY, PAYROLL_PARTY, instalmentLegs, isInstalmentAccount, monthlyInstalments, openingBillLegs, paidOutByAccount, payrollLegs,
  supersededByBooks, type BookLine,
} from './cashflow-opening-forecast';

const AP = { code: '400-0000', name: 'TRADE CREDITORS' };
const bill = (docNo: string, date: string, sen: number, over: Partial<DueBill> = {}): DueBill => ({
  supplierCode: '400-S001', supplier: 'Sample Supplier', kind: 'PI', docNo, date, dueDate: null, sen,
  plannedOn: null, term: { months: 1, flagged: false }, parts: [{ code: '601-0001', name: 'PURCHASES', sen }], ...over,
});

describe('the bills owed', () => {
  test("in the current month those owed when it began, each on the accounts it was bought on, one past its time on its own row; in a later month those owed now, the current month's own bills left to its purchases and costs", () => {
    const owedThen = [
      bill('B-1', '2026-09-10', 30_000, { dueDate: '2026-10-10' }),
      bill('B-2', '2026-11-20', 40_000),
      bill('B-3', '2026-11-25', 50_000, { plannedOn: '2027-01-15' }),
      bill('B-4', '2026-11-28', 60_000, { dueDate: '2027-04-30' }),
      bill('B-5', '2026-11-29', 0),
      bill('B-6', '2026-11-30', 70_000, { supplierCode: '400-S002', term: { months: 1, flagged: true }, parts: [] }),
      bill('B-7', '2026-11-30', 80_000, { dueDate: '2027-01-31' }),
    ];
    const { legs, flaggedSuppliers } = openingBillLegs({
      currentYm: '2026-12', lastYm: '2027-02', ap: AP, then: owedThen,
      now: [
        bill('B-1', '2026-09-10', 30_000, { dueDate: '2026-10-10' }),
        bill('B-3', '2026-11-25', 50_000, { plannedOn: '2027-01-15' }),
        bill('B-4', '2026-11-28', 60_000, { dueDate: '2027-04-30' }),
        bill('B-7', '2026-11-30', 20_000, { dueDate: '2027-01-31' }),
        bill('B-8', '2026-12-05', 90_000),
      ],
    });
    expect(legs.map((l) => [l.ym, l.ref, l.key, l.name, l.sen, l.source, l.note])).toEqual([
      ['2026-12', 'B-1', '400-0000:LATE', 'Supplier bills past due', 30_000, 'bill', 'due 2026-10-10 · past due'],
      ['2026-12', 'B-2', '601-0001', 'PURCHASES', 40_000, 'bill', 'a month after the bill'],
      ['2026-12', 'B-6', '400-0000', 'TRADE CREDITORS', 70_000, 'bill', 'a month after the bill (no payment term set)'],
      ['2027-01', 'B-3', '601-0001', 'PURCHASES', 50_000, 'bill', 'planned for 2027-01-15'],
      ['2027-01', 'B-7', '601-0001', 'PURCHASES', 20_000, 'bill', 'due 2027-01-31'],
    ]);
    expect(flaggedSuppliers).toEqual(['400-S002']);
  });
});

const line = (je: string, code: string, dr: number, cr: number, source: string | null = 'MANUAL'): BookLine =>
  ({ je_no: je, source_type: source, account_code: code, debit_sen: dr, credit_sen: cr });

describe("last month's payroll", () => {
  const SALARY = new Set(['900-S100', '900-S200']);
  const run = (lines: BookLine[]): CashLeg[] => payrollLegs({
    lines, salaryCodes: SALARY, money: new Set(['310-0001']), liabilities: new Set(['410-0010', '410-0020', '405-0000']), controls: new Set(['405-0000']),
    lastYm: '2026-11', currentYm: '2026-12', nameOf: (code) => `Account ${code}`,
  });

  test('what the payroll journal credited to the accruals, paid in the current month on each accrual', () => {
    const legs = run([
      line('JV-1', '900-S100', 100_000, 0), line('JV-1', '900-S200', 13_000, 0), line('JV-1', '410-0010', 0, 90_000), line('JV-1', '410-0020', 0, 23_000),
      line('JV-2', '900-S100', 5_000, 0), line('JV-2', '410-0010', 0, 5_000),
    ]);
    expect(legs.map((l) => [l.ym, l.fromYm, l.code, l.key, l.sen, l.flow, l.source, l.party, l.note])).toEqual([
      ['2026-12', '2026-11', '410-0010', '410-0010', 95_000, 'out', 'books', PAYROLL_PARTY, 'Nov 2026 payroll in the books · paid the month after'],
      ['2026-12', '2026-11', '410-0020', '410-0020', 23_000, 'out', 'books', PAYROLL_PARTY, 'Nov 2026 payroll in the books · paid the month after'],
    ]);
  });

  test('a supplier bill, a payment, a release of a prepayment and a journal that charges no salary owe nothing here', () => {
    expect(run([
      line('API-1', '900-S100', 20_000, 0, 'API'), line('API-1', '405-0000', 0, 20_000, 'API'),
      line('PV-1', '900-S100', 3_000, 0, 'PV'), line('PV-1', '310-0001', 0, 3_000, 'PV'),
      line('JV-3', '900-S100', 7_000, 0), line('JV-3', '360-0050', 0, 7_000),
      line('JV-4', '900-R001', 9_000, 0), line('JV-4', '410-0010', 0, 9_000),
      line('JV-5', '900-S100', 4_000, 0), line('JV-5', '405-0000', 0, 4_000),
    ])).toEqual([]);
  });
});

describe('the monthly instalments', () => {
  test('a loan or hire-purchase creditor and the tax prepayment; not interest, a director or related party, trade finance or anything else', () => {
    const yes = [['LOAN - SAMPLE BANK (1 MIL)', 'LIABILITY'], ['HP CREDITOR - SAMPLE VAN', 'LIABILITY'], ['LOAN/BORROWING', 'LIABILITY'], ['HIRE PURCHASE - FORKLIFT', 'LIABILITY'], ['TAX PREPAYMENT', 'ASSET']];
    const no = [
      ['HP INTEREST IN SUSPENSE - SAMPLE VAN', 'LIABILITY'], ['LOAN INTEREST IN SUSPENSE', 'LIABILITY'], ['LOAN FROM DIRECTOR', 'LIABILITY'],
      ['LOAN FROM RELATED PARTY - SAMPLE', 'LIABILITY'], ['LOAN TO RELATED PARTY - SAMPLE', 'ASSET'], ['ADVANCE - LOAN PAYMENT', 'ASSET'],
      ['ACCRUAL - SALARIES', 'LIABILITY'], ['TAX PAYABLE', 'LIABILITY'], ['LOAN INTEREST', 'EXPENSE'],
    ];
    for (const [name, type] of yes) expect(isInstalmentAccount({ name: name!, type: type!, facility: false }), name).toBe(true);
    for (const [name, type] of no) expect(isInstalmentAccount({ name: name!, type: type!, facility: false }), name).toBe(false);
    expect(isInstalmentAccount({ name: 'LOAN - SAMPLE BANK', type: 'LIABILITY', facility: true })).toBe(false);
  });

  test('what the bank paid on each: a repayment counts, a loan drawn and a journal that moves no money do not; a month is a third, to the sen', () => {
    const paid = paidOutByAccount([
      line('PV-1', '460-0001', 100_000, 0), line('PV-2', '460-0001', 100_000, 0), line('PV-3', '460-0001', 100_001, 0),
      line('JV-1', '460-0001', 0, 5_000_000),
      line('JV-2', '460-0001', 40_000, 0),
      line('PV-4', '390-0000', 60_000, 0),
      line('PV-5', '450-H001', 0, 1_000),
    ], new Set(['PV-1', 'PV-2', 'PV-3', 'JV-1', 'PV-4', 'PV-5']));
    expect(Object.fromEntries(paid)).toEqual({ '460-0001': 300_001, '390-0000': 60_000 });
    expect(Object.fromEntries(monthlyInstalments(new Map([...paid, ['450-H002', 1]])))).toEqual({ '460-0001': 100_000, '390-0000': 20_000 });
  });

  test('in each month given, money out on its own account, unless that account and month is keyed — a keyed 0 is none that month', () => {
    const legs = instalmentLegs({
      months: ['2026-12', '2027-01', '2027-02'], perMonth: new Map([['460-0001', 100_000], ['390-0000', 20_000]]),
      keyed: { '2026-12': { '460-0001': 0 }, '2027-01': { '460-0001': -150_000 } },
      nameOf: (code) => `Account ${code}`, measured: { from: '2026-09-01', to: '2026-11-30' },
    });
    expect(legs.map((l) => [l.ym, l.code, l.sen, l.flow, l.source, l.party])).toEqual([
      ['2026-12', '390-0000', 20_000, 'out', 'input', INSTALMENT_PARTY],
      ['2027-01', '390-0000', 20_000, 'out', 'input', INSTALMENT_PARTY],
      ['2027-02', '390-0000', 20_000, 'out', 'input', INSTALMENT_PARTY],
      ['2027-02', '460-0001', 100_000, 'out', 'input', INSTALMENT_PARTY],
    ]);
    expect(legs[0]!.note).toBe('Nothing keyed for the month · a third of what the bank paid Sep 2026 to Nov 2026');
  });
});

describe('a forecast month before the current one', () => {
  const leg = (fromYm: string, ym: string, group: boolean): CashLeg => ({
    ym, fromYm, ref: null, source: 'pnl', flow: group ? 'in' : 'out', code: 'X', key: 'X', name: 'X', sen: 1, party: 'X', who: null, note: 'X',
    ...(group ? { group: { id: 'BAL' as const, label: 'Settlement' } } : {}),
  });

  test('its purchases and salaries from the current month on give way to the books; its customers’ money and its own month stay', () => {
    expect(supersededByBooks(leg('2026-11', '2026-12', false), '2026-12')).toBe(true);
    expect(supersededByBooks(leg('2026-11', '2027-01', false), '2026-12')).toBe(true);
    expect(supersededByBooks(leg('2026-11', '2026-12', true), '2026-12')).toBe(false);
    expect(supersededByBooks(leg('2026-11', '2026-11', false), '2026-12')).toBe(false);
    expect(supersededByBooks(leg('2026-12', '2027-01', false), '2026-12')).toBe(false);
  });
});
