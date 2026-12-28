// ----------------------------------------------------------------------------
// forecast-averages — the Forecast P&L's 3-month averages (owner 2026-12-11:
// 「是不是可以用这数据算回forecast performance 的每个department的pnl？」, his A —
// what the fairs do not carry at its last 3 months' average, a keyed line
// wins — then 「做」).
//
// From the Department P&L's Performance over the 3 whole months before this one,
// every column as All shows it: each account line and each figure that is no
// account's, a month's share — the months' sum over their number, to the sen.
// Left out, because the fairs' lines stand in for them: the accounts the fairs
// cover, the selling department's orders (its sales and cost by product group),
// the account its commission bills and its merchandise sit on. An account the
// forecast carries no line for is left out too, so the departments add up to the
// forecast's own lines.
//
// What moves with the sales (salesShares): the selling department's cost of goods by
// product group, its commission and its merchandise over the same months, as a share of
// its sales excluding service — for a Sales typed in a month whose fairs have none.
//
// A supplier's rebates follow the month's mattress and sofa cost instead (owner
// 2026-12-28, rebatesOnCost): what was bought from it over the same months, against
// the cost of those groups on their orders, and what each of its rebates was given on.
//
// The charges between departments: each rate as the Department P&L charges it
// (from `rated`, the rows at a nominal base); the in-house setup and dismantle
// trips Setup & dismantle pays Logistics, which have no rate, at their average
// (from `read`, the window's own rows).
//
// Pure. The route reads (acc-departments.ts performanceColumnsOver); each
// month's arithmetic is scm/shared/forecast-pnl.ts departmentMonthFigures.
// ----------------------------------------------------------------------------

import { gaTeamRow, type DeptLines, type GaTeams } from './department-pnl';
import type { BetweenRow, DeptColumn } from './department-columns';
import { goodsBought, rebateLines, rebateTerms, type RebateMonth, type SupplierRebateRule } from './supplier-rebates';
import { fairLineOfGroup, type CostRebate, type FairLineKey, type ForecastDepartments, type ForecastTeam } from '../shared/forecast-pnl';

const roundSen = (v: number): number => Math.sign(v) * Math.round(Math.abs(v));
const overWindow = (months: readonly string[], cells: Record<string, number> | undefined): number =>
  Object.entries(cells ?? {}).reduce((s, [m, v]) => (months.includes(m) ? s + v : s), 0);

/** The 3 whole months before `today`'s month (YYYY-MM-DD), oldest first, and the days they span. */
export function averageWindow(today: string): { from: string; to: string; months: string[] } {
  const [y, m] = today.slice(0, 7).split('-').map(Number) as [number, number];
  const months: string[] = [];
  for (let back = 3; back >= 1; back -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - back, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const last = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
  return { from: `${months[0]}-01`, to: last, months };
}

/** One column as read for the averages: its lines (All's) and the codes in it the fairs'
    lines stand in for besides the stand-in accounts (the commission bills, merchandise). */
export type AveragedColumn = { key: DeptColumn; lines: DeptLines; skip: ReadonlySet<string> };

/** Each column's month-average of what the fairs do not carry: per account and per figure. */
export function forecastAverages(input: {
  months: readonly string[];
  columns: readonly AveragedColumn[];
  carried: ReadonlySet<string>;
  replaced: ReadonlySet<string>;
}): Pick<ForecastDepartments, 'lines' | 'figures'> {
  const n = input.months.length;
  const lines: Record<string, Record<string, number>> = {};
  const figures: ForecastDepartments['figures'] = [];
  if (n === 0) return { lines, figures };
  for (const col of input.columns) {
    for (const [block, b] of Object.entries(col.lines.blocks) as Array<[keyof DeptLines['blocks'], DeptLines['blocks'][keyof DeptLines['blocks']]]>) {
      for (const l of b.lines) {
        if (l.key || input.replaced.has(l.code) || col.skip.has(l.code) || !input.carried.has(l.code)) continue;
        const avg = roundSen(overWindow(input.months, l.cells) / n);
        if (avg === 0) continue;
        const at = (lines[l.code] ??= {});
        at[col.key] = (at[col.key] ?? 0) + avg;
      }
      for (const f of b.figures) {
        if (f.id.startsWith('order:')) continue;
        const avg = roundSen(overWindow(input.months, f.cells) / n);
        if (avg !== 0) figures.push({ id: f.id, label: f.label, block, column: col.key, averageSen: avg });
      }
    }
  }
  return { lines, figures };
}

/** The selling department's cost of goods (by the fairs' line its product group belongs to), commission and
    merchandise over the window, each in basis points of its sales excluding service; none without sales. */
export function salesShares(months: readonly string[], selling: Pick<AveragedColumn, 'lines'> & { commission: string | null; merchandise: string | null }): ForecastDepartments['salesShares'] {
  const sums: Partial<Record<FairLineKey, number>> = {};
  const add = (key: FairLineKey | null, cells: Record<string, number> | undefined) => {
    if (key) sums[key] = (sums[key] ?? 0) + overWindow(months, cells);
  };
  const { tradingIncome, costOfSales, expenses } = selling.lines.blocks;
  for (const f of tradingIncome.figures) if (f.id.startsWith('order:')) add(fairLineOfGroup('tradingIncome', f.id.slice('order:'.length)), f.cells);
  for (const f of costOfSales.figures) if (f.id.startsWith('order:')) add(fairLineOfGroup('costOfSales', f.id.slice('order:'.length)), f.cells);
  for (const l of expenses.lines) add(l.code === selling.commission ? 'commission' : l.code === selling.merchandise ? 'merchandise' : null, l.cells);
  const { sales = 0, service: _service, ...moving } = sums;
  if (sales <= 0) return {};
  return Object.fromEntries(Object.entries(moving).flatMap(([key, sen]) => (sen ? [[key, Math.round((sen / sales) * 1e8) / 1e4]] : [])));
}

/** Each supplier's rebates against the selling department's mattress & sofa cost over the window; none without such a cost. */
export function rebatesOnCost(
  months: readonly string[], selling: Pick<AveragedColumn, 'lines'>, reads: ReadonlyArray<{ rule: SupplierRebateRule; months: readonly RebateMonth[] }>,
): CostRebate[] {
  const costSen = selling.lines.blocks.costOfSales.figures
    .filter((f) => f.id.startsWith('order:') && fairLineOfGroup('costOfSales', f.id.slice('order:'.length)) === 'cogs_matt_sofa')
    .reduce((s, f) => s + overWindow(months, f.cells), 0);
  return reads.map(({ rule, months: read }) => {
    const goodsSen = goodsBought(read);
    const displaySen = read.reduce((s, m) => s + m.poDisplaySen, 0);
    return {
      ...rebateTerms(rule, read), lines: rebateLines(rule),
      costBp: costSen > 0 ? (goodsSen / costSen) * 10_000 : 0, displayBp: goodsSen > 0 ? (displaySen / goodsSen) * 10_000 : 0,
    };
  });
}

/** The HQ teams' month-average of each payroll account G&A carries for them, over the window (`parts`: gaTeams'). */
export function teamAverages(parts: GaTeams['parts'], months: readonly string[]): ForecastTeam[] {
  const sums = new Map<string, ForecastTeam>();
  for (const p of parts) {
    if (!months.includes(p.month)) continue;
    const row = gaTeamRow(p.team);
    const at = `${row.key}|${p.code}`;
    const cur = sums.get(at) ?? { ...row, code: p.code, averageSen: 0 };
    cur.averageSen += p.sen;
    sums.set(at, cur);
  }
  return [...sums.values()].map((t) => ({ ...t, averageSen: roundSen(t.averageSen / months.length) })).filter((t) => t.averageSen !== 0)
    .sort((a, b) => a.key.localeCompare(b.key) || a.code.localeCompare(b.code));
}

/** The charges between departments for the forecast: every rated row (`rated`, read at a
    nominal base so none is missing), and each row with no rate at its average over the
    window (`read`). */
export function forecastBetween(rated: readonly BetweenRow[], read: readonly BetweenRow[], months: readonly string[]): ForecastDepartments['between'] {
  const out: ForecastDepartments['between'] = rated.filter((r) => r.bp !== null)
    .map((r) => ({ id: r.id, label: r.label, payer: r.payer, payee: r.payee, bp: r.bp, averageSen: 0 }));
  if (months.length === 0) return out;
  for (const r of read) {
    if (r.bp !== null) continue;
    const sum = months.reduce((s, m) => s + (r.months[m] ?? 0), 0);
    const averageSen = roundSen(sum / months.length);
    if (averageSen !== 0) out.push({ id: r.id, label: r.label, payer: r.payer, payee: r.payee, bp: null, averageSen });
  }
  return out;
}
