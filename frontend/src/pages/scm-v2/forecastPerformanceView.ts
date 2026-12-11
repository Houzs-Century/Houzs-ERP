// ----------------------------------------------------------------------------
// forecastPerformanceView — what the Forecast P&L's Performance view shows for
// one choice of department (owner 2026-12-11: 「是不是可以用这数据算回forecast
// performance 的每个department的pnl？」, then 「做」): All departments — the company,
// the departments added up — or one department's part of every line with the
// charges between departments. Pure; the arithmetic is
// vendor/shared/forecast-pnl.ts (performanceMonthFigures, departmentMonthFigures).
// ----------------------------------------------------------------------------

import {
  departmentMonthFigures, performanceMonthFigures,
  type AverageFigure, type BetweenFigure, type DepartmentFigures, type DepartmentMonth, type DepartmentTotals, type FairFigure, type FairMonth,
  type ForecastAccount, type ForecastDepartments, type ForecastGrid, type ForecastLine, type SupplierGrid,
} from '../../vendor/shared/forecast-pnl';

export const ALL_DEPARTMENTS = 'all';

/** One month as the view shows it; `salesSen` is the company's, what every % is of. */
export type MonthView = {
  salesSen: number;
  fairs: FairFigure[];
  lines: ForecastLine[];
  figures: AverageFigure[];
  between: BetweenFigure[];
  totals: DepartmentTotals;
  events: number;
  estimated: number;
};

/** Each month's figures, the company's and each department's; with no departments read, the
    company's alone on Finance's keyed lines. */
export function departmentMonths(
  months: readonly string[], grid: ForecastGrid, sup: SupplierGrid, accounts: ForecastAccount[], fairs: readonly FairMonth[],
  replaced: ReadonlySet<string>, depts: ForecastDepartments | null,
): Record<string, DepartmentMonth> {
  const fairOf = new Map(fairs.map((m) => [m.month, m] as const));
  return Object.fromEntries(months.map((m) => {
    const fair = fairOf.get(m) ?? null;
    const got: DepartmentMonth = depts
      ? departmentMonthFigures(grid[m] ?? {}, sup[m] ?? {}, accounts, fair, replaced, depts)
      : { total: performanceMonthFigures(grid[m] ?? {}, sup[m] ?? {}, accounts, fair, replaced, null), departments: [] };
    return [m, got] as const;
  }));
}

const hasAnything = (d: DepartmentFigures): boolean =>
  d.fairs.some((x) => x.amountSen !== 0) || d.lines.length > 0 || d.figures.length > 0 || d.between.length > 0;

/** The choices: All departments, then each department with anything in any month, in the
    Department P&L's order. */
export function departmentChoices(months: readonly DepartmentMonth[]): Array<{ value: string; label: string }> {
  const seen = new Map<string, { label: string; any: boolean }>();
  for (const m of months) {
    for (const d of m.departments) {
      const cur = seen.get(d.key) ?? { label: d.label, any: false };
      cur.any = cur.any || hasAnything(d);
      seen.set(d.key, cur);
    }
  }
  return [{ value: ALL_DEPARTMENTS, label: 'All departments' }, ...[...seen].filter(([, x]) => x.any).map(([value, x]) => ({ value, label: x.label }))];
}

const NO_TOTALS: DepartmentTotals = {
  tradingIncomeSen: 0, costOfSalesSen: 0, grossProfitSen: 0, otherIncomeSen: 0, expensesSen: 0, betweenSen: 0, profitBeforeTaxSen: 0, taxationSen: 0, netProfitSen: 0,
};

/** One month for the choice: the company's, or the department's (empty in a month it has no column). */
export function viewOf(m: DepartmentMonth, dept: string): MonthView {
  const t = m.total;
  const common = { salesSen: t.salesSen, events: t.events, estimated: t.estimated };
  if (dept === ALL_DEPARTMENTS) return { ...common, fairs: t.fairs, lines: t.lines, figures: t.figures, between: [], totals: { ...t.totals, betweenSen: 0 } };
  const d = m.departments.find((x) => x.key === dept);
  if (!d) return { ...common, fairs: t.fairs.map((x) => ({ ...x, amountSen: 0 })), lines: [], figures: [], between: [], totals: NO_TOTALS };
  return { ...common, fairs: d.fairs, lines: d.lines, figures: d.figures, between: d.between, totals: d.totals };
}
