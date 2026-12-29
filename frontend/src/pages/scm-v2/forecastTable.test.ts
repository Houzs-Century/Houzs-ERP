/* How the Forecast P&L's table is laid, for both its views (owner 2026-12-21), with made-up figures. Pinned: the months
   the dates keep, and the columns they make; a department the others pay has what they pay it on top and one that sells
   under its expenses, as its page on the Department P&L; All departments as the company P&L; a group of one line says its
   total once; G&A's teams are under the payroll they are part of, not added to it again, and add up to it exactly; a figure
   that is no account's stands where the layout puts it, in its group's total (owner 2026-12-28); a line the layout has in
   another block is in that one's total, its own shown while it holds nothing (owner 2026-12-29: 「PNL 大组拖着大组分类可以做了」). */
import { describe, expect, test } from 'vitest';
import { ownOf, type ForecastAccount, type ForecastTeam } from '../../vendor/shared/forecast-pnl';
import type { MonthView } from './forecastPerformanceView';
import { printingOf } from './forecastPrinted';
import { forecastBlocks, type ForecastBlock } from './forecastRows';
import { figuresOver, forecastColumns, forecastTableRows, groupsOver, levelsOf, monthsWithin, teamParts, type ForecastTablePart } from './forecastTable';
import type { GridRow } from './reports/FinanceGrid';

const MONTHS = ['2026-12', '2027-01', '2027-02'];
const ACCOUNTS: ForecastAccount[] = [
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
  { code: '599-0001', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-E001', name: 'EPF', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-W001', name: 'WATER', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const placed = (...codes: string[]) => codes.map((code) => ({ kind: 'account' as const, code }));
const BLOCKS = forecastBlocks(ACCOUNTS, [], {
  tradingIncome: placed('500-0003'), costOfSales: placed('601-0003'), otherIncome: placed('599-0001'), taxation: placed('950-0000'),
  expenses: [{ kind: 'category', id: 'pay', label: 'Pay', children: placed('900-S001', '900-E001') }, { kind: 'category', id: 'office', label: 'Office', children: placed('900-W001') }],
}, 1);
const BLOCK_OF: Record<string, MonthView['lines'][number]['block']> = {
  '500-0003': 'tradingIncome', '601-0003': 'costOfSales', '599-0001': 'otherIncome', '900-E001': 'expenses', '900-S001': 'expenses', '900-W001': 'expenses', '950-0000': 'taxation',
};
const viewWith = (amounts: Record<string, number>, betweenSen: number): MonthView => {
  const of = (block: string) => Object.entries(amounts).reduce((sum, [code, sen]) => (BLOCK_OF[code] === block ? sum + sen : sum), 0);
  const gross = of('tradingIncome') - of('costOfSales');
  const before = gross + of('otherIncome') - of('expenses') + betweenSen;
  return {
    salesSen: 100_000, baseSen: 100_000, events: 0, estimated: 0, fairs: [], figures: [],
    lines: Object.entries(amounts).map(([code, amountSen]) => ({
      code, name: code, section: '', block: BLOCK_OF[code]!, amountSen, bp: null, basisSen: 100_000, keyed: 'amount' as const, bySupplier: [], typed: null, systemSen: amountSen,
    })),
    between: betweenSen === 0 ? [] : [{ id: 'charge:ga', label: 'G&A share', amountSen: betweenSen, averaged: false }],
    totals: {
      tradingIncomeSen: of('tradingIncome'), costOfSalesSen: of('costOfSales'), grossProfitSen: gross, otherIncomeSen: of('otherIncome'), expensesSen: of('expenses'), betweenSen,
      profitBeforeTaxSen: before, taxationSen: of('taxation'), netProfitSen: before - of('taxation'),
    },
  };
};
const printed = (view: MonthView, blocks: readonly ForecastBlock[] = BLOCKS) => printingOf(blocks, null).month(view);
const rowsOf = ({ views: months, ...at }: Partial<Omit<ForecastTablePart, 'views'>> & { views: Record<string, MonthView> }): GridRow[] => {
  const views = Object.fromEntries(Object.entries(months).map(([m, v]) => [m, printed(v, at.blocks)]));
  const { scopes } = forecastColumns({ months: Object.keys(views), mode: 'months', showPct: true, typing: false, tools: () => null });
  const has = (code: string) => Object.values(views).some((v) => v.lines.some((l) => l.code === code));
  const sen = (code: string) => (m: string) => ownOf(views, m)?.lines.find((l) => l.code === code)?.amountSen ?? 0;
  return forecastTableRows({
    dept: null, scopes, views, blocks: BLOCKS, showCodes: false, shows: has, line: (a) => figuresOver(scopes, sen(a.code), () => 100_000), figure: () => null, apart: () => ({ first: [], last: [] }),
    teams: { list: [], usual: () => 0, detail: () => () => null, parts: () => ({}) }, source: { id: 'source', label: 'Where the sales come from', cells: {} }, averaged: 'an average',
    groupDetail: () => () => null, chargeDetail: () => () => null, ...at,
  });
};
const flat = (rows: readonly GridRow[], depth = 0): string[] => rows.flatMap((r) => [`${'  '.repeat(depth)}${r.label}`, ...flat(r.kids ?? [], depth + 1), ...(r.kids && r.totalLabel !== null ? [`${'  '.repeat(depth)}= ${r.totalLabel ?? `Total ${r.label}`}`] : [])]);

describe('the columns', () => {
  test('whole months inside the dates, an end left open', () => {
    expect([monthsWithin(MONTHS, '', ''), monthsWithin(MONTHS, '2027-01-15', ''), monthsWithin(MONTHS, '', '2027-01-01'), monthsWithin(MONTHS, '2028-01-01', '2028-12-31')])
      .toEqual([MONTHS, ['2027-01', '2027-02'], ['2026-12', '2027-01'], []]);
  });

  test('the Total, then the months the nearest first; the whole range is the Total alone; one month is its own', () => {
    const at = (months: readonly string[], mode: 'single' | 'months') => forecastColumns({ months, mode, showPct: true, typing: true, tools: (m) => `tools ${m}` });
    const { columns, scopes } = at(MONTHS, 'months');
    expect(columns.map((c) => [c.key, c.label, c.sub ?? '', c.tools ?? ''])).toEqual([
      ['T', 'Total', 'Dec 2026 – Feb 2027', ''], ['2026-12', 'Dec 2026', '', 'tools 2026-12'], ['2027-01', 'Jan 2027', '', 'tools 2027-01'], ['2027-02', 'Feb 2027', '', 'tools 2027-02'],
    ]);
    expect(Object.fromEntries(scopes)).toEqual({ T: MONTHS, '2026-12': ['2026-12'], '2027-01': ['2027-01'], '2027-02': ['2027-02'] });
    expect(at(MONTHS, 'single').columns.map((c) => c.key)).toEqual(['T']);
    for (const mode of ['single', 'months'] as const) expect(at(['2027-01'], mode).columns.map((c) => c.key), mode).toEqual(['2027-01']);
  });

  test('a figure and its % over every column, the % of what stands beside it over the same months', () => {
    const { scopes } = forecastColumns({ months: MONTHS, mode: 'months', showPct: true, typing: false, tools: () => null });
    expect(figuresOver(scopes, (m) => (m === '2026-12' ? 100 : 50), (m) => (m === '2027-02' ? 0 : 1_000)))
      .toEqual({ cells: { T: 200, '2026-12': 100, '2027-01': 50, '2027-02': 50 }, pct: { T: 10, '2026-12': 10, '2027-01': 5, '2027-02': null } });
  });
});

describe('the rows', () => {
  const GA = viewWith({ '599-0001': 1_000, '900-S001': 9_000, '900-E001': 1_000, '900-W001': 500 }, 6_000);
  const SELLS = viewWith({ '500-0003': 100_000, '601-0003': 60_000, '900-W001': 500 }, -6_000);

  test('a department the others pay: what they pay it, its other income, its expenses, its profit; then where the sales come from', () => {
    const rows = rowsOf({ views: { '2026-12': GA }, dept: { name: 'G&A', selling: false } });
    expect(flat(rows)).toEqual([
      'CHARGES BETWEEN DEPARTMENTS', '  G&A share', '= Total charges between departments', 'OTHER INCOME', '  RENT RECEIVED', '= Total other income',
      'G&A EXPENSES', '  Pay', '    SALARY', '    EPF', '  = Total Pay', '  Office', '    WATER', '= Total G&A expenses', 'G&A PROFIT / (LOSS)', 'Where the sales come from',
    ]);
    expect(rows.at(-2)!.cells).toEqual({ '2026-12': -3_500 });
    expect(levelsOf(rows)).toBe(2);
  });

  test('whoever sells: where the sales come from, its sales, cost and gross profit, its expenses, then what it pays the others', () => {
    expect(rowsOf({ views: { '2026-12': SELLS }, dept: { name: 'Exhibition', selling: true } }).map((r) => r.label))
      .toEqual(['Where the sales come from', 'SALES', 'COST OF SALES', 'GROSS PROFIT', 'EXHIBITION EXPENSES', 'CHARGES BETWEEN DEPARTMENTS', 'EXHIBITION PROFIT / (LOSS)']);
  });

  test('All departments as the company P&L, a profit before tax only where there is tax; codes when asked for', () => {
    const views = { '2026-12': viewWith({ '500-0003': 100_000, '601-0003': 60_000, '900-W001': 500 }, 0) };
    expect(rowsOf({ views }).map((r) => r.label)).toEqual(['Where the sales come from', 'Trading income', 'Cost of sales', 'GROSS PROFIT', 'Expenses', 'NET PROFIT']);
    const taxed = rowsOf({ views: { '2026-12': viewWith({ '500-0003': 100_000, '950-0000': 700 }, 0) }, showCodes: true });
    expect(taxed.map((r) => r.label)).toEqual(['Where the sales come from', 'Trading income', 'GROSS PROFIT', 'PROFIT BEFORE TAX', 'Taxation', 'NET PROFIT']);
    expect(flat(taxed)).toContain('  500-0003 · SALES OF SOFA');
  });

  test('what stands open for a line to show', () => {
    expect([groupsOver(BLOCKS, '900-E001'), groupsOver(BLOCKS, '500-0003'), groupsOver(BLOCKS, '999-9999')]).toEqual([['expenses', 'expenses:pay'], ['tradingIncome'], []]);
  });
});

describe("a view's figure that is no account's", () => {
  const [SPONSOR, SALES] = ['rebate:400-R001:sponsor', 'rebate:400-R001:sales'] as const;
  const FIGURES = [{ id: SPONSOR, label: 'Sponsor rebate', block: 'otherIncome' as const }, { id: SALES, label: 'Sales rebate', block: 'otherIncome' as const }];
  const onLayout = forecastBlocks(ACCOUNTS, FIGURES, { otherIncome: [{ kind: 'category', id: 'reb', label: 'Rebates', children: placed(SPONSOR, '599-0001') }] }, 1);
  const view = (amounts: Record<string, number>, own: Record<string, number>): MonthView => {
    const v = viewWith(amounts, 0);
    const figures = FIGURES.filter((x) => x.id in own).map((x) => ({ ...x, amountSen: own[x.id]!, typed: null, systemSen: own[x.id]!, bp: null }));
    return { ...v, figures, totals: { ...v.totals, otherIncomeSen: v.totals.otherIncomeSen + figures.reduce((s, x) => s + x.amountSen, 0) } };
  };
  const otherIncome = (blocks: ReturnType<typeof forecastBlocks>, v: MonthView): GridRow | undefined => {
    const row = (id: string): GridRow | null => {
      const x = v.figures.find((y) => y.id === id);
      return x ? { id: `fig:${id}`, label: x.label, cells: { '2026-12': x.amountSen } } : null;
    };
    return rowsOf({ views: { '2026-12': v }, blocks, figure: row }).find((r) => r.id === 'otherIncome');
  };

  test('placed, it stands in its group and is in the group’s total; not placed, under Unassigned after the accounts', () => {
    const v = view({ '599-0001': 1_000 }, { [SPONSOR]: 300, [SALES]: 40 });
    const laid = otherIncome(onLayout, v)!;
    expect(flat([laid])).toEqual(['Other income', '  Rebates', '    Sponsor rebate', '    RENT RECEIVED', '  = Total Rebates', '  Unassigned', '    Sales rebate', '= Total other income']);
    expect([laid.kids![0]!.cells, laid.kids![1]!.cells, laid.cells]).toEqual([{ '2026-12': 1_300 }, { '2026-12': 40 }, { '2026-12': 1_340 }]);
    const loose = otherIncome(forecastBlocks(ACCOUNTS, FIGURES, {}, 1), v)!;
    expect(flat([loose])).toEqual(['Other income', '  Unassigned', '    RENT RECEIVED', '    Sponsor rebate', '    Sales rebate', '  = Total Unassigned', '= Total other income']);
    expect(loose.cells).toEqual(laid.cells);
  });

  test('a group with a figure alone shows; with neither it does not; a group this company does not show gives it back to Unassigned', () => {
    expect(flat([otherIncome(onLayout, view({}, { [SPONSOR]: 300 }))!])).toEqual(['Other income', '  Rebates', '    Sponsor rebate', '= Total other income']);
    expect(otherIncome(onLayout, view({}, {}))).toBeUndefined();
    const hidden = forecastBlocks(ACCOUNTS, FIGURES, { otherIncome: [{ kind: 'category', id: 'reb', label: 'Rebates', hiddenFor: [1], children: placed(SPONSOR) }] }, 1);
    expect(flat([otherIncome(hidden, view({}, { [SPONSOR]: 300 }))!])).toEqual(['Other income', '  Unassigned', '    Sponsor rebate', '= Total other income']);
  });

  test('what stands open for it to show; the layout says it twice, it stands once; a figure of another block stays there', () => {
    expect([groupsOver(onLayout, SPONSOR), groupsOver(onLayout, SALES)]).toEqual([['otherIncome', 'otherIncome:reb'], ['otherIncome', 'otherIncome:unassigned']]);
    const [twice, elsewhere] = [placed(SPONSOR, SPONSOR), placed(SPONSOR)];
    const blocks = forecastBlocks(ACCOUNTS, FIGURES, { otherIncome: twice, expenses: elsewhere }, 1);
    expect(blocks.flatMap((b) => b.rows.filter((r) => r.kind === 'figure').map((r) => [b.key, r.id]))).toEqual([['otherIncome', SPONSOR], ['otherIncome', SALES]]);
  });
});

describe('a line the layout has in another block', () => {
  const COMPANY = viewWith({ '500-0003': 100_000, '601-0003': 60_000, '599-0001': 1_000, '900-S001': 9_000, '900-W001': 500 }, 0);
  const moved = forecastBlocks(ACCOUNTS, [], {
    tradingIncome: placed('500-0003'), costOfSales: placed('601-0003', '900-W001', '599-0001'), otherIncome: [], expenses: [{ kind: 'category', id: 'pay', label: 'Pay', children: placed('900-S001') }], taxation: [],
  }, 1);
  const sen = (rows: readonly GridRow[], id: string) => rows.find((r) => r.id === id)?.cells['2026-12'];

  test('is in the total it stands under, a rebate or an income taking from a cost; the gross profit follows, the net profit stays', () => {
    const [before, after] = [rowsOf({ views: { '2026-12': COMPANY } }), rowsOf({ views: { '2026-12': COMPANY }, blocks: moved })];
    const all = ['tradingIncome', 'costOfSales', 'gross', 'otherIncome', 'expenses', 'net'];
    expect(all.map((id) => sen(before, id))).toEqual([100_000, 60_000, 40_000, 1_000, 9_500, 31_500]);
    expect(all.map((id) => sen(after, id))).toEqual([100_000, 59_500, 40_500, 0, 9_000, 31_500]);
    expect(flat(after)).toEqual([
      'Where the sales come from', 'Trading income', '  SALES OF SOFA', '= Total income', 'Cost of sales', '  PURCHASE OF SOFA', '  WATER', '  RENT RECEIVED', '= Total cost of sales', 'GROSS PROFIT',
      'Other income', '= Total other income', 'Expenses', '  Pay', '    SALARY', '= Total expenses', 'NET PROFIT',
    ]);
    expect(after.find((r) => r.id === 'costOfSales')!.kids!.map((r) => r.cells['2026-12'])).toEqual([60_000, 500, -1_000]);
  });

  test("on a department's page too: it still sells where its sales stand elsewhere, and one with none of a block does not show it", () => {
    const sold = forecastBlocks(ACCOUNTS, [], { tradingIncome: [], costOfSales: [], otherIncome: placed('500-0003', '601-0003', '599-0001'), expenses: placed('900-S001', '900-W001'), taxation: [] }, 1);
    const rows = rowsOf({ views: { '2026-12': COMPANY }, blocks: sold, dept: { name: 'Exhibition', selling: true } });
    expect(rows.map((r) => r.id)).toEqual(['source', 'tradingIncome', 'costOfSales', 'gross', 'otherIncome', 'expenses', 'net']);
    expect(['gross', 'otherIncome', 'net'].map((id) => sen(rows, id))).toEqual([0, 41_000, 31_500]);
    const pays = rowsOf({ views: { '2026-12': viewWith({ '900-S001': 9_000 }, 0) }, blocks: sold, dept: { name: 'G&A', selling: false }, source: null });
    expect(pays.map((r) => r.id)).toEqual(['expenses', 'net']);
  });

  test('a department that sells nothing has a gross profit once a line of it stands over one', () => {
    const rows = rowsOf({ views: { '2026-12': viewWith({ '900-S001': 9_000, '900-W001': 500 }, 0) }, blocks: moved, dept: { name: 'G&A', selling: false }, source: null });
    expect(rows.map((r) => [r.id, r.cells['2026-12']])).toEqual([['costOfSales', 500], ['gross', -500], ['expenses', 9_000], ['net', -9_500]]);
  });

  test('every % is of the same sales, wherever the sales stand', () => {
    const sold = forecastBlocks(ACCOUNTS, [], { tradingIncome: [], otherIncome: placed('500-0003') }, 1);
    const row = rowsOf({ views: { '2026-12': COMPANY }, blocks: sold }).find((r) => r.id === 'otherIncome')!;
    expect(row.pct).toEqual({ '2026-12': 101 });
  });
});

describe('G&A’s payroll by HQ team', () => {
  const team = (key: string, code: string, averageSen: number): ForecastTeam => ({ key: `team:${key}`, label: `${key} team · salary, EPF`, code, averageSen });
  const LIST = [team('Finance', '900-S001', 3_333), team('HR', '900-S001', 3_333), team('Director', '900-S001', 3_333), team('Finance', '900-E001', 100), team('HR', '900-E001', 200)];
  const usual = (code: string) => ({ '900-S001': 10_000, '900-E001': 300 })[code] ?? 0;
  const VIEW = viewWith({ '900-S001': 20_000, '900-E001': 600, '900-W001': 500 }, 0);

  test('every payroll account shared by the teams’ own averages; a sen of rounding is nobody’s part, so they add up exactly', () => {
    const parts = teamParts(LIST, usual, printed(VIEW));
    expect(Object.values(parts).reduce((a, b) => a + b, 0)).toBe(20_600);
    expect(parts['team:HR']! - parts['team:Finance']!).toBe(200);
  });

  test('pay no team is named on is left out of the teams, and said by none', () => {
    const parts = teamParts([team('Finance', '900-S001', 4_000)], usual, printed(VIEW));
    expect(parts).toEqual({ 'team:Finance': 8_000, '': 12_000 });
  });

  test('their rows stand under the payroll group’s lines, with their own names, and its total counts them once', () => {
    const rows = rowsOf({ views: { '2026-12': VIEW }, dept: { name: 'G&A', selling: false }, teams: { list: LIST, usual, detail: () => () => null, parts: () => teamParts(LIST, usual, printed(VIEW)) }, source: null });
    expect(flat(rows)).toEqual([
      'G&A EXPENSES', '  Pay', '    SALARY', '    EPF', '    of which Finance team', '    of which HR team', '    of which Director team', '  = Total Pay', '  Office', '    WATER', '= Total G&A expenses', 'G&A PROFIT / (LOSS)',
    ]);
    const pay = rows[0]!.kids![0]!;
    expect(pay.cells).toEqual({ '2026-12': 20_600 });
    expect(pay.kids!.filter((r) => r.kind === 'ratio').map((r) => r.id)).toEqual(['team:Finance', 'team:HR', 'team:Director']);
  });
});
