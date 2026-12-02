/* A monthly cost nothing is recorded for yet, shown at last month's amount (owner
   2026-12-02: 「如果没有amount的话可以自动拿上个月的amount吗？像hookka这样」, then
   「要，11 月也补」): the running month AND the month before it, made-up figures. */
import { describe, expect, test } from 'vitest';
import {
  copiedLineOf, copiedMonthOf, estimateLines, estimateMonths, isEstimateLine, lastDayOf, lookbackStart, monthBefore, monthSumsOf, monthsShownIn,
  recurringEstimates, withCopiesOf,
} from '../src/acc/expense-estimates';

const months = (byMonth: Record<string, Record<string, number>>) =>
  new Map(Object.entries(byMonth).map(([ym, codes]) => [ym, new Map(Object.entries(codes))]));

const SALARY = '900-S100';
const RENT = '900-R044';
const SALES = '501-0000';
const EXPENSES = new Set([SALARY, RENT]);

describe('which months are estimated', () => {
  test('the running month and the one before it, across a year end', () => {
    expect(estimateMonths('2026-12-02')).toEqual(['2026-11', '2026-12']);
    expect(estimateMonths('2027-01-05')).toEqual(['2026-12', '2027-01']);
    expect(monthBefore('2027-01')).toBe('2026-12');
    expect(lastDayOf('2026-11')).toBe('2026-11-30');
    expect(lastDayOf('2028-02')).toBe('2028-02-29');
  });

  test('a window shows a month only whole: the month before to its last day, the running month to today', () => {
    const today = '2026-12-02';
    expect(monthsShownIn('2026-11-01', '2026-11-30', today)).toEqual(['2026-11']);
    expect(monthsShownIn('2026-12-01', '2026-12-31', today)).toEqual(['2026-12']);
    expect(monthsShownIn('2026-12-01', '2026-12-02', today)).toEqual(['2026-12']);
    expect(monthsShownIn('2026-01-01', '2026-12-31', today)).toEqual(['2026-11', '2026-12']);
    expect(monthsShownIn('2026-11-01', '2026-11-15', today)).toEqual([]);
    expect(monthsShownIn('2026-11-16', '2026-12-31', today)).toEqual(['2026-12']);
    expect(monthsShownIn('2026-12-01', '2026-12-01', today)).toEqual([]);
    expect(monthsShownIn('2026-10-01', '2026-10-31', today)).toEqual([]);
  });

  test('the reads start three months before the month before', () => {
    expect(lookbackStart('2026-12-02')).toBe('2026-08-01');
  });
});

describe('recurringEstimates', () => {
  test('a cost in each of the three months before, nothing this month: last month\'s amount', () => {
    const out = recurringEstimates({
      sums: months({ '2026-08': { [SALARY]: 20_000 }, '2026-09': { [SALARY]: 25_000 }, '2026-10': { [SALARY]: 29_000 } }),
      months: ['2026-11'], expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([{ code: SALARY, ym: '2026-11', sen: 29_000, fromYm: '2026-10' }]);
  });

  test('anything recorded this month replaces the estimate, even part of it', () => {
    const out = recurringEstimates({
      sums: months({ '2026-08': { [SALARY]: 20_000 }, '2026-09': { [SALARY]: 25_000 }, '2026-10': { [SALARY]: 29_000 }, '2026-11': { [SALARY]: 5_000 } }),
      months: ['2026-11'], expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([]);
  });

  test('a month without the cost in the three before is not estimated, nor a credit, nor a line outside the expenses', () => {
    const out = recurringEstimates({
      sums: months({
        '2026-08': { [SALARY]: 20_000, [RENT]: -800, [SALES]: 1_000 },
        '2026-09': { [RENT]: 700, [SALES]: 1_000 },
        '2026-10': { [SALARY]: 29_000, [RENT]: 900, [SALES]: 1_000 },
      }),
      months: ['2026-11'], expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([]);
  });

  test('the running month carries the month before as shown, its estimate included', () => {
    const out = recurringEstimates({
      sums: months({ '2026-08': { [SALARY]: 20_000 }, '2026-09': { [SALARY]: 25_000 }, '2026-10': { [SALARY]: 29_000 } }),
      months: ['2026-11', '2026-12'], expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([
      { code: SALARY, ym: '2026-11', sen: 29_000, fromYm: '2026-10' },
      { code: SALARY, ym: '2026-12', sen: 29_000, fromYm: '2026-11' },
    ]);
  });

  test('once the month before is keyed, the running month reads its real figure', () => {
    const out = recurringEstimates({
      sums: months({ '2026-09': { [RENT]: 700 }, '2026-10': { [RENT]: 900 }, '2026-11': { [RENT]: 1_100 }, '2026-08': { [RENT]: 600 } }),
      months: ['2026-11', '2026-12'], expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([{ code: RENT, ym: '2026-12', sen: 1_100, fromYm: '2026-11' }]);
  });

  test('books that started less than three months before count every month since the start', () => {
    const sums = months({ '2026-08': {}, '2026-09': { [SALARY]: 22_800 }, '2026-10': { [SALARY]: 24_000 } });
    expect(recurringEstimates({ sums, months: ['2026-11'], expenseCodes: EXPENSES, booksStartYm: '2026-09' }))
      .toEqual([{ code: SALARY, ym: '2026-11', sen: 24_000, fromYm: '2026-10' }]);
    expect(recurringEstimates({ sums, months: ['2026-11'], expenseCodes: EXPENSES, booksStartYm: null })).toEqual([]);
    expect(recurringEstimates({ sums, months: ['2026-09'], expenseCodes: EXPENSES, booksStartYm: '2026-09' })).toEqual([]);
  });
});

describe('monthSumsOf', () => {
  test('per month and account as the books count them: no draft, neither side of a reversal pair', () => {
    const sums = monthSumsOf([
      { account_code: SALARY, entry_date: '2026-10-31', debit_sen: 29_000, credit_sen: 0, posted: true, reversed: false, reversed_by_je: null },
      { account_code: SALARY, entry_date: '2026-10-05', debit_sen: 0, credit_sen: 1_000, posted: true, reversed: false, reversed_by_je: null },
      { account_code: SALARY, entry_date: '2026-11-03', debit_sen: 7_000, credit_sen: 0, posted: false, reversed: false, reversed_by_je: null },
      { account_code: SALARY, entry_date: '2026-11-04', debit_sen: 9_000, credit_sen: 0, posted: true, reversed: true, reversed_by_je: 'je-2' },
      { account_code: SALARY, entry_date: '2026-11-09', debit_sen: 0, credit_sen: 9_000, posted: true, reversed: false, reversed_by_je: 'je-1' },
    ]);
    expect(sums.get('2026-10')?.get(SALARY)).toBe(28_000);
    expect(sums.get('2026-11')).toBeUndefined();
  });
});

describe('an estimate read line by line (the Department P&L)', () => {
  const nov = { code: SALARY, ym: '2026-11', sen: 29_000, fromYm: '2026-10' };
  const decOfNov = { code: SALARY, ym: '2026-12', sen: 29_000, fromYm: '2026-11' };
  const rentDec = { code: RENT, ym: '2026-12', sen: 1_100, fromYm: '2026-11' };
  const all = [nov, decOfNov, rentDec];

  test("the month it copies: the month it reads, or that month's own estimate's", () => {
    expect(copiedMonthOf(all, nov)).toBe('2026-10');
    expect(copiedMonthOf(all, decOfNov)).toBe('2026-10');
    expect(copiedMonthOf(all, rentDec)).toBe('2026-11');
  });

  test("its lines are that month's own on its account, moved in on the same day or the month's last, adding up to it", () => {
    const line = (lineId: string, accountCode: string, day: string, debitSen: number, notes: string) => ({ lineId, accountCode, day, debitSen, creditSen: 0, notes });
    const copied = [
      line('a', SALARY, '2026-10-31', 20_000, 'FINANCE - SALARY - OCT2026'),
      line('b', SALARY, '2026-10-31', 9_000, 'WAREHOUSE OPERATIONS SALARY - OCT26'),
      line('c', SALARY, '2026-09-30', 7_000, 'FINANCE - SALARY - SEP2026'),
      line('d', RENT, '2026-11-30', 1_100, 'RENT NOV'),
      line('e', SALES, '2026-10-31', 5_000, 'SALES'),
    ];
    const out = estimateLines({ estimates: [nov, decOfNov, rentDec], all, copied });
    expect(out.map((l) => [l.lineId, l.day, l.debitSen, l.notes])).toEqual([
      ['est:2026-11:a', '2026-11-30', 20_000, 'FINANCE - SALARY - OCT2026'],
      ['est:2026-11:b', '2026-11-30', 9_000, 'WAREHOUSE OPERATIONS SALARY - OCT26'],
      ['est:2026-12:a', '2026-12-31', 20_000, 'FINANCE - SALARY - OCT2026'],
      ['est:2026-12:b', '2026-12-31', 9_000, 'WAREHOUSE OPERATIONS SALARY - OCT26'],
      ['est:2026-12:d', '2026-12-30', 1_100, 'RENT NOV'],
    ]);
    expect(out.filter((l) => l.lineId.startsWith('est:2026-11:')).reduce((a, l) => a + l.debitSen, 0)).toBe(nov.sen);
  });

  test("a copy says so and names its original; a value kept per line goes with the copy", () => {
    expect(isEstimateLine('est:2026-11:g42')).toBe(true);
    expect(isEstimateLine('g42')).toBe(false);
    expect(copiedLineOf('est:2026-12:9f1c:7')).toBe('9f1c:7');
    expect(copiedLineOf('g42')).toBeNull();
    expect([...withCopiesOf(new Map([['g42', 6]]), [{ lineId: 'est:2026-11:g42' }, { lineId: 'est:2026-11:g43' }, { lineId: 'g44' }])])
      .toEqual([['g42', 6], ['est:2026-11:g42', 6]]);
  });
});
