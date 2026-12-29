// ----------------------------------------------------------------------------
// forecastTable — the Forecast P&L's table, laid the same for both its views (owner
// 2026-12-21: 「也要可以有level，总之就是actual PNL 有的function forecast actual ，
// forecast performance 都要有」). Its columns: the range whole, or its Total and then
// each month, the nearest first. Its rows: All departments as the company P&L reads,
// one department as its page on the Department P&L does (departmentRows: a department
// the others pay has what they pay it on top, 「G&A income不是应该在上面吗」). A view
// gives its lines their own dress; every group, total and month together is added up
// here, each month as the layout prints it (forecastPrinted.ts). Every % is of the
// company's sales of its months. Pure.
// ----------------------------------------------------------------------------

import type { ReactNode } from 'react';
import type { GridColumn, GridRow, GridValue } from './reports/FinanceGrid';
import { pctOf } from '../../vendor/scm/lib/report-layout';
import { splitByWeights, type ForecastAccount, type ForecastBlockKey, type ForecastTeam } from '../../vendor/shared/forecast-pnl';
import { CHARGES_WORDS, departmentBlockWords, departmentRows, spanText, type Mode } from './departmentPnlParts';
import { betweenRows, betweenSen } from './forecastPerformanceView';
import type { PrintedMonth } from './forecastPrinted';
import { COMPANY_BLOCKS, type ForecastBlock } from './forecastRows';
import { monthName } from './reports/statementColumns';

export type MonthViews = Readonly<Record<string, PrintedMonth | undefined>>;
/** The months each column adds up. */
export type Scopes = ReadonlyMap<string, readonly string[]>;
/** The key of the column that adds the months up. */
export const TOTAL = 'T';

/** The forecast's months inside the dates picked, in whole months; an end left empty is open. */
export const monthsWithin = (months: readonly string[], from: string, to: string): string[] =>
  months.filter((m) => (from === '' || m >= from.slice(0, 7)) && (to === '' || m <= to.slice(0, 7)));

/** The columns of these months and what each adds up. A month's column may be typed in (`typing`) and has its own tools in
    its heading; every month is as wide as the others. One month alone is its own total. */
export function forecastColumns(at: {
  months: readonly string[]; mode: Mode; showPct: boolean; typing: boolean; tools: (month: string) => ReactNode;
}): { columns: GridColumn[]; scopes: Scopes } {
  const { months, showPct } = at;
  const columns: GridColumn[] = [];
  const scopes = new Map<string, readonly string[]>();
  const several = months.length > 1;
  if (several) {
    columns.push({ key: TOTAL, label: 'Total', sub: spanText(months), kind: 'money', width: showPct ? 172 : 144, total: true, edge: at.mode === 'months' });
    scopes.set(TOTAL, months);
  }
  for (const m of several && at.mode === 'single' ? [] : months) {
    columns.push({ key: m, label: monthName(m), kind: 'money', width: at.typing ? (showPct ? 200 : 140) : showPct ? 172 : 120, widthKey: 'month', tools: at.tools(m) });
    scopes.set(m, [m]);
  }
  return { columns, scopes };
}

const over = (months: readonly string[], sen: (month: string) => number): number => months.reduce((s, m) => s + sen(m), 0);
type Figures = { cells: Record<string, number>; pct: Record<string, number | null> };
/** A figure of each month over every column, with its % of what `base` says of the same months. */
export function figuresOver(scopes: Scopes, sen: (month: string) => number, base: (month: string) => number): Figures {
  const cells = Object.fromEntries([...scopes].map(([key, months]) => [key, over(months, sen)]));
  return { cells, pct: Object.fromEntries([...scopes].map(([key, months]) => [key, pctOf(cells[key]!, over(months, base))])) };
}
/** A line's cells: a month's in the dress the view gives it (`month`), the Total its months added up. */
export function lineCells(scopes: Scopes, sen: (month: string) => number, base: (month: string) => number, month: (m: string) => GridValue): Pick<GridRow, 'cells' | 'pct'> {
  const { cells, pct } = figuresOver(scopes, sen, base);
  return { cells: Object.fromEntries([...scopes.keys()].map((key): [string, GridValue] => [key, key === TOTAL ? cells[key] : month(key)])), pct };
}

/** The groups a line sits in, its block first: what stands open for it to show. */
export const groupsOver = (blocks: readonly ForecastBlock[], code: string): string[] => blocks.flatMap((b) => (b.codes.includes(code)
  ? [b.key, ...b.rows.flatMap((r) => (r.kind === 'category' && r.codes.includes(code) ? [`${b.key}:${r.id}`] : []))]
  : []));

const tiersOf = (rows: readonly GridRow[]): number => rows.reduce((n, r) => Math.max(n, 1 + (r.kids ? tiersOf(r.kids) : 0)), 0);
/** How many levels the table's blocks go down: the L1 … Ln of the level buttons. */
export const levelsOf = (rows: readonly GridRow[]): number => Math.max(0, ...rows.map((r) => tiersOf(r.kids ?? [])));

type Detail = GridRow['detail'];
/** What a view gives the table: the department shown (null: All departments), its months over the columns, its accounts and
    figures laid on the P&L's layout, which accounts show and how each reads (`line`), a figure's row (`figure`; null where it
    does not show), the rows of a block that are on no layout (`apart`, before and after them), G&A's teams with a payroll account's average there (`usual`, what they are part of) and their part
    of a column's month (`parts`), the block the sales come from (`source`: over the page of whoever sells, under the profit of
    the others), what a 3-month average says on hover, and what a group's or a charge's figure opens. A column's month need not
    be the forecast's: Actual beside it (forecastCompare.ts) is a month of its own to the table. */
export type ForecastTablePart = {
  dept: { name: string; selling: boolean } | null;
  scopes: Scopes;
  views: MonthViews;
  blocks: readonly ForecastBlock[];
  showCodes: boolean;
  shows: (code: string) => boolean;
  line: (a: ForecastAccount) => Omit<GridRow, 'id' | 'label'>;
  figure: (id: string) => GridRow | null;
  apart: (block: ForecastBlockKey) => { first: GridRow[]; last: GridRow[] };
  teams: { list: readonly ForecastTeam[]; usual: (code: string) => number; detail: (team: string, label: string) => Detail; parts: (month: string) => Record<string, number> };
  source: GridRow | null;
  averaged: string;
  groupDetail: (block: ForecastBlockKey, title: string, codes: readonly string[] | null) => Detail;
  chargeDetail: (id: string, title: string) => Detail;
};

const lineSen = (v: PrintedMonth | undefined, code: string): number =>
  (v?.lines.find((l) => l.code === code) ?? v?.figures.find((x) => x.id === code))?.amountSen ?? 0;

const hasSales = (views: ReadonlyArray<PrintedMonth | undefined>, at: 'home' | 'block'): boolean =>
  views.some((v) => [...(v?.lines ?? []), ...(v?.fairs ?? []), ...(v?.figures ?? [])].some((x) => (x[at] === 'tradingIncome' || x[at] === 'costOfSales') && (x.amountSen !== 0 || x.typed !== null)));
/** Whether a department sells: it has a figure of its sales or its cost of sales in some month, wherever that stands. */
export const sellsIn = (views: ReadonlyArray<PrintedMonth | undefined>): boolean => hasSales(views, 'home');

/** The HQ teams' part of a month's payroll in G&A, by team: every payroll account's figure shared by the teams' averages, what
    no team is named on left out (`''`; a sen a team is the averages' own rounding, and no part). */
export function teamParts(list: readonly ForecastTeam[], usual: (code: string) => number, view: PrintedMonth | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const code of new Set(list.map((t) => t.code))) {
    const named = Object.fromEntries(list.filter((t) => t.code === code).map((t) => [t.key, t.averageSen] as const));
    const rest = usual(code) - Object.values(named).reduce((s, v) => s + v, 0);
    for (const [key, sen] of Object.entries(splitByWeights(lineSen(view, code), rest > Object.keys(named).length ? { ...named, '': rest } : named, ''))) out[key] = (out[key] ?? 0) + sen;
  }
  return out;
}

/** The table's rows, in the order the P&L of the choice is read. */
export function forecastTableRows(p: ForecastTablePart): GridRow[] {
  const salesOf = (m: string): number => p.views[m]?.salesSen ?? 0;
  const figures = (sen: (m: string) => number): Figures => figuresOver(p.scopes, sen, salesOf);
  const total = (key: keyof PrintedMonth['totals']): Figures => figures((m) => p.views[m]?.totals[key] ?? 0);
  const months = [...new Set([...p.scopes.values()].flat())];
  const views = months.map((m) => p.views[m]);

  const teams = (): GridRow[] => {
    const parts = new Map(months.map((m) => [m, p.teams.parts(m)] as const));
    return [...new Map(p.teams.list.map((t) => [t.key, t.label] as const))]
      .map(([key, label]): GridRow => ({
        id: key, label: `of which ${label.split(' · ')[0]!}`, kind: 'ratio', ...figures((m) => parts.get(m)?.[key] ?? 0), detail: p.teams.detail(key, label),
      }))
      .filter((r) => Object.values(r.cells).some((v) => v !== 0));
  };
  const oneRowNoTotal = (rows: GridRow[]): GridRow[] => rows.map((r) => (r.kids
    ? { ...r, kids: oneRowNoTotal(r.kids), ...(r.kids.filter((k) => k.kind !== 'ratio').length === 1 ? { totalLabel: null } : {}) }
    : r));
  const laid = (b: ForecastBlock): GridRow[] => {
    const top: GridRow[] = [];
    const open = [{ depth: 0, kids: top }];
    let payroll: GridRow[] | null = null;
    const figureRow = new Map(b.rows.filter((r) => r.kind === 'figure').map((r) => [r.id, p.figure(r.id)] as const));
    const shows = (code: string): boolean => (figureRow.has(code) ? figureRow.get(code) !== null : p.shows(code));
    for (const r of b.rows) {
      while (open.at(-1)!.depth >= r.depth) open.pop();
      const { kids } = open.at(-1)!;
      if (r.kind === 'figure') {
        const row = figureRow.get(r.id);
        if (row) kids.push(row);
        continue;
      }
      if (r.kind === 'account') {
        const { code, name } = r.account;
        if (!p.shows(code)) continue;
        kids.push({ id: r.id, label: p.showCodes ? `${code} · ${name}` : name, ...p.line(r.account) });
        if (!payroll && p.teams.list.some((t) => t.code === code)) payroll = kids;
        continue;
      }
      if (!r.codes.some(shows)) continue;
      const kidsOfGroup: GridRow[] = [];
      kids.push({
        id: `${b.key}:${r.id}`, label: r.label, kids: kidsOfGroup, ...figures((m) => r.codes.reduce((s, c) => s + lineSen(p.views[m], c), 0)), detail: p.groupDetail(b.key, r.label, r.codes),
      });
      open.push({ depth: r.depth, kids: kidsOfGroup });
    }
    payroll?.push(...teams());
    const { first, last } = p.apart(b.key);
    return oneRowNoTotal([...first, ...top, ...last]);
  };
  const elsewhere = new Set(p.blocks.flatMap((b) => b.rows.flatMap((r) => {
    if (r.kind === 'category' || r.home === b.key) return [];
    return (r.kind === 'account' ? p.shows(r.account.code) : p.figure(r.id) !== null) ? [r.home] : [];
  })));
  const block = (key: ForecastBlockKey, words: { label: string; totalLabel: string }): GridRow | null => {
    const b = p.blocks.find((x) => x.key === key);
    const kids = b ? laid(b) : [];
    if (kids.length === 0 && !elsewhere.has(key)) return null;
    return { id: key, ...words, kind: 'block', kids, ...total(COMPANY_BLOCKS[key].sum), detail: p.groupDetail(key, words.totalLabel, null) };
  };
  const profit = (id: string, label: string, key: keyof PrintedMonth['totals'], kind: 'strong' | 'final'): GridRow => ({ id, label, kind, ...total(key) });

  if (p.dept === null) {
    const at = (key: ForecastBlockKey): GridRow | null => block(key, { label: COMPANY_BLOCKS[key].title, totalLabel: COMPANY_BLOCKS[key].total });
    const taxation = at('taxation');
    return [
      p.source, at('tradingIncome'), at('costOfSales'), profit('gross', 'GROSS PROFIT', 'grossProfitSen', 'strong'), at('otherIncome'), at('expenses'),
      ...(taxation ? [profit('before-tax', 'PROFIT BEFORE TAX', 'profitBeforeTaxSen', 'strong'), taxation] : []), profit('net', 'NET PROFIT', 'netProfitSen', 'final'),
    ].filter((r): r is GridRow => r !== null);
  }
  const { name, selling } = p.dept;
  const words = departmentBlockWords(name);
  const sells = sellsIn(views);
  const averagedIn = (key: string, id: string): boolean => (p.scopes.get(key) ?? []).some((m) => p.views[m]?.between.some((b) => b.id === id && b.averaged));
  const averaged = (cells: Record<string, number>, id: string): Record<string, GridValue> =>
    Object.fromEntries(Object.entries(cells).map(([k, sen]) => [k, averagedIn(k, id) ? { sen, look: 'average', title: sen !== 0 ? p.averaged : null, boxes: null } : sen]));
  const charges = betweenRows(views).map((x): GridRow => {
    const { cells, pct } = figures((m) => betweenSen(p.views[m], x.id));
    return { id: `between:${x.id}`, label: x.label, cells: x.averaged ? averaged(cells, x.id) : cells, pct, detail: p.chargeDetail(x.id, x.label) };
  });
  const page = departmentRows({
    tradingIncome: block('tradingIncome', words.tradingIncome),
    costOfSales: block('costOfSales', words.costOfSales),
    gross: sells || hasSales(views, 'block') ? profit('gross', 'GROSS PROFIT', 'grossProfitSen', 'strong') : null,
    between: charges.length > 0 ? { id: 'between', ...CHARGES_WORDS, kind: 'block', ...total('betweenSen'), kids: charges } : null,
    otherIncome: block('otherIncome', words.otherIncome),
    expenses: block('expenses', words.expenses),
    taxation: block('taxation', words.taxation),
    net: profit('net', `${name.toUpperCase()} PROFIT / (LOSS)`, 'netProfitSen', 'final'),
    paidByOthers: !selling,
  });
  if (!p.source) return page;
  return sells ? [p.source, ...page] : [...page, p.source];
}
