/* A monthly cost nothing is recorded for yet, shown at last month's amount (owner
   2026-12-02: 「如果没有amount的话可以自动拿上个月的amount吗？像hookka这样」, then
   「要，11 月也补」): the running month AND the month before it, made-up figures; payroll team by
   team (owner 2026-12-07: 「要，照这样做」, after four advance vouchers had switched off a month's
   salaries), but not a team its salary bill came in without (owner 2026-12-10: 「改」). */
import { describe, expect, test } from 'vitest';
import {
  copiedLineOf, copiedMonthOf, estimateLines, estimateMonths, estimatesByAccount, isEstimateLine, lastDayOf, lookbackStart, monthBefore, monthSumsOf,
  monthsShownIn, recurringEstimates, teamBillsOf, teamSumsOf, withCopiesOf, type Estimate, type TeamBills, type TeamSums,
} from '../src/acc/expense-estimates';
import { payTeamKey } from '../src/scm/lib/department-rows';

const months = (byMonth: Record<string, Record<string, number>>) =>
  new Map(Object.entries(byMonth).map(([ym, codes]) => [ym, new Map(Object.entries(codes))]));

const NO_TEAMS: TeamSums = new Map();
const NO_BILLS: TeamBills = new Map();
const teamMonths = (byMonth: Record<string, Record<string, Record<string, number>>>): TeamSums =>
  new Map(Object.entries(byMonth).map(([ym, codes]) => [ym, new Map(Object.entries(codes).map(([code, teams]) => [code, new Map(Object.entries(teams))]))]));
const whole = (code: string, ym: string, sen: number, fromYm: string): Estimate => ({ code, team: null, ym, sen, fromYm, partly: false, release: null });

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
      teams: NO_TEAMS, months: ['2026-11'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([whole(SALARY, '2026-11', 29_000, '2026-10')]);
  });

  test('on an account not paid by team, anything recorded this month replaces the estimate, even part of it', () => {
    const out = recurringEstimates({
      sums: months({ '2026-08': { [SALARY]: 20_000 }, '2026-09': { [SALARY]: 25_000 }, '2026-10': { [SALARY]: 29_000 }, '2026-11': { [SALARY]: 5_000 } }),
      teams: NO_TEAMS, months: ['2026-11'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: null,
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
      teams: NO_TEAMS, months: ['2026-11'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([]);
  });

  test('the running month carries the month before as shown, its estimate included', () => {
    const out = recurringEstimates({
      sums: months({ '2026-08': { [SALARY]: 20_000 }, '2026-09': { [SALARY]: 25_000 }, '2026-10': { [SALARY]: 29_000 } }),
      teams: NO_TEAMS, months: ['2026-11', '2026-12'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([
      whole(SALARY, '2026-11', 29_000, '2026-10'),
      whole(SALARY, '2026-12', 29_000, '2026-11'),
    ]);
  });

  test('once the month before is keyed, the running month reads its real figure', () => {
    const out = recurringEstimates({
      sums: months({ '2026-09': { [RENT]: 700 }, '2026-10': { [RENT]: 900 }, '2026-11': { [RENT]: 1_100 }, '2026-08': { [RENT]: 600 } }),
      teams: NO_TEAMS, months: ['2026-11', '2026-12'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: null,
    });
    expect(out).toEqual([whole(RENT, '2026-12', 1_100, '2026-11')]);
  });

  test('books that started less than three months before count every month since the start', () => {
    const sums = months({ '2026-08': {}, '2026-09': { [SALARY]: 22_800 }, '2026-10': { [SALARY]: 24_000 } });
    expect(recurringEstimates({ sums, teams: NO_TEAMS, months: ['2026-11'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: '2026-09' }))
      .toEqual([whole(SALARY, '2026-11', 24_000, '2026-10')]);
    expect(recurringEstimates({ sums, teams: NO_TEAMS, months: ['2026-11'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: null })).toEqual([]);
    expect(recurringEstimates({ sums, teams: NO_TEAMS, months: ['2026-09'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: '2026-09' })).toEqual([]);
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
  const nov = whole(SALARY, '2026-11', 29_000, '2026-10');
  const decOfNov = whole(SALARY, '2026-12', 29_000, '2026-11');
  const rentDec = whole(RENT, '2026-12', 1_100, '2026-11');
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
    const out = estimateLines({ estimates: [nov, decOfNov, rentDec], all, copied, teamOf: () => null });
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

describe('payroll, team by team (owner 2026-12-07: 要，照这样做)', () => {
  const WH = 'operation:manpower_operation';
  const FIN = 'ga:FINANCE';
  const HR = 'ga:HR';
  const teamOf = (code: string, notes: string | null) => (code === SALARY ? payTeamKey(notes) : null);
  const team = (t: string, ym: string, sen: number, fromYm: string, partly: boolean): Estimate => ({ code: SALARY, team: t, ym, sen, fromYm, partly, release: null });
  const SUMS = { '2026-09': { [SALARY]: 29_000 }, '2026-10': { [SALARY]: 30_500 } };
  const TEAMS = { '2026-09': { [SALARY]: { [WH]: 9_000, [FIN]: 20_000 } }, '2026-10': { [SALARY]: { [WH]: 9_500, [FIN]: 20_000, [HR]: 1_000 } } };

  test('an advance recorded this month leaves every other team at last month\'s amount; a one-off team and the advance itself are not estimated', () => {
    const out = recurringEstimates({
      sums: months({ ...SUMS, '2026-11': { [SALARY]: 1_200 } }),
      teams: teamMonths({ ...TEAMS, '2026-11': { [SALARY]: { '': 1_200 } } }),
      months: ['2026-11'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: '2026-09',
    });
    expect(out).toEqual([team(WH, '2026-11', 9_500, '2026-10', true), team(FIN, '2026-11', 20_000, '2026-10', true)]);
    expect(estimatesByAccount(out)).toEqual([{ code: SALARY, ym: '2026-11', sen: 29_500, fromYm: '2026-10', partly: true, release: null }]);
  });

  test('the running month reads each team as shown: carried on where it was estimated, left alone where it is recorded', () => {
    const out = recurringEstimates({
      sums: months({ ...SUMS, '2026-11': { [SALARY]: 1_200 }, '2026-12': { [SALARY]: 21_000 } }),
      teams: teamMonths({ ...TEAMS, '2026-11': { [SALARY]: { '': 1_200 } }, '2026-12': { [SALARY]: { [FIN]: 21_000 } } }),
      months: ['2026-11', '2026-12'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: '2026-09',
    });
    const decWh = team(WH, '2026-12', 9_500, '2026-11', true);
    expect(out).toEqual([team(WH, '2026-11', 9_500, '2026-10', true), team(FIN, '2026-11', 20_000, '2026-10', true), decWh]);
    expect(copiedMonthOf(out, decWh)).toBe('2026-10');
  });

  test('nothing recorded: the whole account at last month\'s amount as before, one estimate per team adding up to it', () => {
    const out = recurringEstimates({
      sums: months(SUMS), teams: teamMonths(TEAMS), months: ['2026-11'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: '2026-09',
    });
    expect(out).toEqual([team(WH, '2026-11', 9_500, '2026-10', false), team(FIN, '2026-11', 20_000, '2026-10', false), team(HR, '2026-11', 1_000, '2026-10', false)]);
    expect(estimatesByAccount(out)).toEqual([{ code: SALARY, ym: '2026-11', sen: 30_500, fromYm: '2026-10', partly: false, release: null }]);
  });

  test('every team recorded: nothing is estimated', () => {
    const out = recurringEstimates({
      sums: months({ ...SUMS, '2026-11': { [SALARY]: 30_000 } }),
      teams: teamMonths({ ...TEAMS, '2026-11': { [SALARY]: { [WH]: 9_600, [FIN]: 20_400 } } }),
      months: ['2026-11'], bills: NO_BILLS, expenseCodes: EXPENSES, booksStartYm: '2026-09',
    });
    expect(out).toEqual([]);
  });

  test('the ledger folded by team: the payroll accounts only, as the books count them', () => {
    const row = (code: string, date: string, dr: number, notes: string, over: Record<string, unknown> = {}) =>
      ({ account_code: code, entry_date: date, debit_sen: dr, credit_sen: 0, notes, posted: true, reversed: false, reversed_by_je: null, ...over });
    const teams = teamSumsOf([
      row(SALARY, '2026-10-31', 9_500, "WAREHOUSE OPERATIONS SALARY - OCT'26"),
      row(SALARY, '2026-10-31', 500, "WAREHOUSE OPERATION PG SALARY - OCT'26"),
      row(SALARY, '2026-10-31', 20_000, 'FINANCE - SALARY - OCT2026'),
      row(SALARY, '2026-10-20', 1_200, 'STAFF ADVANCED PAYMENT'),
      row(SALARY, '2026-10-21', 7_000, 'FINANCE - SALARY - OCT2026', { posted: false }),
      row(RENT, '2026-10-01', 900, 'FINANCE OFFICE RENT'),
    ], teamOf);
    expect([...(teams.get('2026-10')?.get(SALARY) ?? [])]).toEqual([[WH, 10_000], [FIN, 20_000], ['', 1_200]]);
    expect(teams.get('2026-10')?.has(RENT)).toBe(false);
  });

  test("a team's estimate copies that team's lines of the month it copies, and no other's", () => {
    const line = (lineId: string, day: string, debitSen: number, notes: string) => ({ lineId, accountCode: SALARY, day, debitSen, creditSen: 0, notes });
    const all = [team(WH, '2026-11', 9_500, '2026-10', true), team(FIN, '2026-11', 20_000, '2026-10', true), team(WH, '2026-12', 9_500, '2026-11', true)];
    const out = estimateLines({
      estimates: all, all, teamOf,
      copied: [
        line('a', '2026-10-31', 20_000, 'FINANCE - SALARY - OCT2026'),
        line('b', '2026-10-31', 9_500, "WAREHOUSE OPERATIONS SALARY - OCT'26"),
        line('h', '2026-10-02', 1_000, "HR SALARY ADJUSTMENT - AUG'26"),
        line('n', '2026-11-20', 1_200, 'STAFF ADVANCED PAYMENT'),
      ],
    });
    expect(out.map((l) => [l.lineId, l.day, l.debitSen])).toEqual([
      ['est:2026-11:b', '2026-11-30', 9_500],
      ['est:2026-11:a', '2026-11-30', 20_000],
      ['est:2026-12:b', '2026-12-31', 9_500],
    ]);
  });

  test("a payroll line's team: the region left out, each of Logistics' two teams its own, '' when none is named", () => {
    expect(payTeamKey("OPERATION STOREKEEPER PG SALARY - SEPT'26")).toBe(payTeamKey("OPERATION STOREKEEPER SALARY - OCT'26"));
    expect(payTeamKey("OPERATION DELIVERY SALARY - OCT'26")).toBe('logistics:DELIVERY');
    expect(payTeamKey("OPERATION HELPER EPF - OCT'26")).toBe('logistics:HELPER');
    expect(payTeamKey("LOGISTIC (ADMIN) SALARY - OCT'26")).toBe('operation:manpower_logistic');
    expect(payTeamKey("OTHERS EPF -  OCT'26")).toBe('ga:OTHER');
    expect(payTeamKey('ADVANCE & SALARY NOV 2026')).toBe('');
    expect(payTeamKey(null)).toBe('');
  });
});

describe('payroll: a team its salary bill came in without is not estimated (owner 2026-12-10: 改)', () => {
  const ALLOWANCE = '900-S500';
  const DIR_EPF = '900-D200';
  const PAYROLL = new Set([SALARY, ALLOWANCE, DIR_EPF]);
  const payOf = (code: string, notes: string | null) => (PAYROLL.has(code) ? payTeamKey(notes) : null);
  const row = (je: string, code: string, date: string, dr: number, notes: string) =>
    ({ je_no: je, account_code: code, entry_date: date, debit_sen: dr, credit_sen: 0, notes, posted: true, reversed: false, reversed_by_je: null });
  const headOffice = (je: string, date: string, mon: string, teams: readonly string[]) => teams.flatMap((t) => [
    row(je, SALARY, date, t === 'IT' ? 8_000 : 20_000, `${t} - SALARY - ${mon}`),
    row(je, ALLOWANCE, date, 500, `${t} - ALLOWANCE - ${mon}`),
  ]);
  const estimatesOf = (rows: ReadonlyArray<Record<string, unknown>>, ms: readonly string[]) => recurringEstimates({
    sums: monthSumsOf(rows), teams: teamSumsOf(rows, payOf), bills: teamBillsOf(rows, payOf),
    months: ms, expenseCodes: PAYROLL, booksStartYm: '2026-09',
  });
  const SEP_OCT = [
    ...headOffice('JE-0901', '2026-09-30', "SEP'26", ['FINANCE', 'HR', 'IT']),
    ...headOffice('JE-1001', '2026-10-31', "OCT'26", ['FINANCE', 'HR', 'IT']),
  ];

  test('the bill came in without IT: IT is estimated neither that month nor the next', () => {
    const rows = [...SEP_OCT, ...headOffice('JE-1101', '2026-11-30', "NOV'26", ['FINANCE', 'HR'])];
    expect(estimatesOf(rows, ['2026-11'])).toEqual([]);
    const both = estimatesOf(rows, ['2026-11', '2026-12']);
    expect(both.map((e) => [e.ym, e.code, e.team, e.sen])).toEqual([
      ['2026-12', SALARY, 'ga:FINANCE', 20_000], ['2026-12', SALARY, 'ga:HR', 20_000],
      ['2026-12', ALLOWANCE, 'ga:FINANCE', 500], ['2026-12', ALLOWANCE, 'ga:HR', 500],
    ]);
  });

  test('only an advance came in: the bill has not, so every team is still estimated', () => {
    const rows = [...SEP_OCT, row('JE-1102', SALARY, '2026-11-20', 1_200, 'STAFF ADVANCED PAYMENT')];
    expect(estimatesOf(rows, ['2026-11']).map((e) => [e.code, e.team, e.sen, e.partly])).toEqual([
      [SALARY, 'ga:FINANCE', 20_000, true], [SALARY, 'ga:HR', 20_000, true], [SALARY, 'ga:IT', 8_000, true],
      [ALLOWANCE, 'ga:FINANCE', 500, false], [ALLOWANCE, 'ga:HR', 500, false], [ALLOWANCE, 'ga:IT', 500, false],
    ]);
  });

  test('the bill came in with no allowance at all: the allowance account is not estimated, nor carried to the next month', () => {
    const rows = [...SEP_OCT, ...headOffice('JE-1101', '2026-11-30', "NOV'26", ['FINANCE', 'HR', 'IT']).filter((r) => r.account_code === SALARY)];
    const out = estimatesOf(rows, ['2026-11', '2026-12']);
    expect(out.filter((e) => e.code === ALLOWANCE)).toEqual([]);
    expect(estimatesByAccount(out)).toEqual([{ code: SALARY, ym: '2026-12', sen: 48_000, fromYm: '2026-11', partly: false, release: null }]);
  });

  test('a bill whose words changed is known by the same figures on the same accounts; other figures are still estimated', () => {
    const sepOct = [row('JE-0902', DIR_EPF, '2026-09-30', 3_000, "EPF - SEP'26"), row('JE-1002', DIR_EPF, '2026-10-31', 3_000, "EPF - OCT'26")];
    const nov = (sen: number) => row('JE-1103', DIR_EPF, '2026-11-30', sen, "DIRECTOR OFFICE - EPF - NOV'26");
    expect(estimatesOf([...sepOct, nov(3_000)], ['2026-11'])).toEqual([]);
    expect(estimatesOf([...sepOct, nov(3_100)], ['2026-11']))
      .toEqual([{ code: DIR_EPF, team: '', ym: '2026-11', sen: 3_000, fromYm: '2026-10', partly: true, release: null }]);
  });

  test('the ledger folded by journal: the payroll accounts only, as the books count them', () => {
    const bills = teamBillsOf([
      row('JE-1001', SALARY, '2026-10-31', 20_000, "FINANCE - SALARY - OCT'26"),
      row('JE-1001', SALARY, '2026-10-31', 8_000, "IT - SALARY - OCT'26"),
      row('JE-1001', ALLOWANCE, '2026-10-31', 500, "FINANCE - ALLOWANCE - OCT'26"),
      row('JE-1001', RENT, '2026-10-31', 900, 'FINANCE OFFICE RENT'),
      { ...row('JE-1004', SALARY, '2026-10-31', 7_000, "HR - SALARY - OCT'26"), posted: false },
    ], payOf);
    expect([...(bills.get('2026-10') ?? [])].map(([je, lines]) => [je, [...lines].map(([code, l]) => [code, [...l.teams], l.sen])])).toEqual([
      ['JE-1001', [[SALARY, ['ga:FINANCE', 'ga:IT'], 28_000], [ALLOWANCE, ['ga:FINANCE'], 500]]],
    ]);
  });
});
