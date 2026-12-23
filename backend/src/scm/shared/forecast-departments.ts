import {
  NO_DEPARTMENT, basisSalesSen, departmentBook, forecastSalesSen, isAmountCell, isSalesAccount, monthFigures, ownOf, partsOf, splitByWeights, typedSuppliers, wholeOf, workOut,
  type DepartmentGrid, type DepartmentLines, type DepartmentMonth, type ForecastAccount, type ForecastDepartments, type ForecastGrid, type ForecastLine, type ForecastLines,
  type SupplierFigure, type SupplierGrid, type SupplierLines, type SupplierPurchases, type TypedMark,
} from './forecast-pnl';
import { effectiveMonth, salesHome, salesTyped, splitSales, type AutoInputs, type EffectiveForecast, type LineProfile } from './forecast-auto';

/** How Actual is split by department (owner 2026-12-21: 「然后actual P&L 也要有department P&L」): the Department P&L's
    Actual over the last 3 whole months. Per account a month's average in sen by department, the department an account
    with no average goes to, the charges between departments (each a rate of the selling department's sales excluding
    service, or its average) and the service's sales accounts those rates leave out. */
export type DepartmentShares = Pick<ForecastDepartments, 'months' | 'columns' | 'selling' | 'lines' | 'homes' | 'between'> & { service: string[] };

/** A figure by department: department → sen. */
export type PartsSen = Record<string, number>;
/** The forecast as it counts with each department's own figures in it; `usual`: in a month that has any, each such line by
    department before what is typed for one (account code → department → sen). */
export type DepartmentForecast = EffectiveForecast & { usual: Record<string, Record<string, PartsSen>> };

const sumOf = (xs: Iterable<number>): number => [...xs].reduce((s, v) => s + v, 0);

/** A line's figure by department: each one's own average, and what the figure is above or below them all shared out by
    their size. They add up to it exactly; with no average it is all `home`'s. */
export function departmentParts(amountSen: number, averages: PartsSen | undefined, home: string): PartsSen {
  if (amountSen === 0) return {};
  const usual = Object.entries(averages ?? {}).filter(([, v]) => v !== 0);
  if (usual.length === 0) return { [home]: amountSen };
  const rest = splitByWeights(amountSen - sumOf(usual.map(([, v]) => v)), averages, home);
  return Object.fromEntries(usual.map(([k, v]): [string, number] => [k, v + (ownOf(rest, k) ?? 0)]).filter(([, v]) => v !== 0));
}

const usualParts = (d: DepartmentShares, code: string, amountSen: number): PartsSen =>
  departmentParts(amountSen, ownOf(d.lines, code), ownOf(d.homes, code) ?? NO_DEPARTMENT);

/** A month to count: what is typed on it for the company, for single departments and for suppliers, the sales and the profile
    it is worked out from (null: it is not), and how a line is split by department. */
export type MonthIn = {
  typed: ForecastLines; cells: DepartmentLines; suppliers: SupplierLines;
  worked: { salesSen: number; profile: LineProfile } | null;
  accounts: ForecastAccount[]; d: DepartmentShares;
};
/** The month's lines with what is typed for single departments in them; `usual`: each line typed for one, by department before
    that. */
export function monthWithDepartments({ typed, cells, suppliers, worked, accounts, d }: MonthIn): { lines: ForecastLines; usual: Record<string, PartsSen>; salesReplaced: boolean } {
  const usual: Record<string, PartsSen> = {};
  const withTyped = (code: string, parts: PartsSen, basisSen: number): { amtSen: number } => {
    usual[code] = parts;
    return { amtSen: sumOf([...partsOf(parts, ownOf(cells, code), basisSen).values()].map((p) => p.sen)) };
  };
  const sales = accounts.filter(isSalesAccount);
  const typers = new Set(sales.flatMap((a) => Object.keys(ownOf(cells, a.code) ?? {})));
  const workedSales = worked && !salesTyped(typed, accounts) ? splitSales(worked.salesSen, worked.profile.salesWeights, salesHome(accounts)) : null;
  const own: ForecastLines = { ...typed };
  let salesReplaced = false;
  for (const a of typers.size > 0 ? sales : []) {
    const cell = ownOf(typed, a.code);
    const parts = usualParts(d, a.code, workedSales ? ownOf(workedSales, a.code) ?? 0 : cell && isAmountCell(cell) ? cell.amtSen : 0);
    const kept = Object.entries(parts).filter(([k]) => !workedSales || !typers.has(k) || ownOf(ownOf(cells, a.code), k) !== undefined);
    if (workedSales && Object.keys(parts).some((k) => typers.has(k))) salesReplaced = true;
    if (kept.length > 0 || cell || ownOf(cells, a.code)) own[a.code] = withTyped(a.code, Object.fromEntries(kept), 0);
  }
  const lines = worked ? effectiveMonth(own, worked.salesSen, worked.profile, accounts) : own;
  const salesSen = forecastSalesSen(lines, accounts);
  for (const a of accounts) {
    if (isSalesAccount(a) || !ownOf(cells, a.code)) continue;
    if (Object.keys(typedSuppliers(suppliers, a)).length > 0) continue;
    const basisSen = basisSalesSen(lines, a, salesSen);
    const cell = ownOf(lines, a.code);
    lines[a.code] = withTyped(a.code, usualParts(d, a.code, cell ? workOut(cell, basisSen).amountSen : 0), basisSen);
  }
  return { lines, usual, salesReplaced };
}

/** The forecast as it counts with what is typed for single departments in it (owner 2026-12-21: a figure typed on a
    department's page is that department's alone and counts in the company's). A department's typed figure stands in place
    of its part of the line, worked out or typed on All departments; the others keep theirs. A department that types a
    sales line has its typed sales alone, as a typed sales line does for the company, and the lines that move with the
    sales follow. A line with a supplier typed that month stays its suppliers' sum. A month with none typed is untouched. */
export function withDepartments(
  base: EffectiveForecast, typed: ForecastGrid, departments: DepartmentGrid, suppliers: SupplierGrid, inputs: AutoInputs | null, accounts: ForecastAccount[], d: DepartmentShares,
): DepartmentForecast {
  const out: DepartmentForecast = { ...base, grid: { ...base.grid }, timedSales: { ...base.timedSales }, usual: {} };
  for (const [month, cells] of Object.entries(departments)) {
    if (Object.keys(cells).length === 0) continue;
    const revenue = base.autoMonths.includes(month) ? base.revenue?.months.find((r) => r.month === month) : undefined;
    const got = monthWithDepartments({
      typed: ownOf(typed, month) ?? {}, cells, suppliers: ownOf(suppliers, month) ?? {},
      worked: revenue && inputs ? { salesSen: revenue.revenueSen, profile: inputs.profile } : null, accounts, d,
    });
    out.grid[month] = got.lines;
    out.usual[month] = got.usual;
    if (got.salesReplaced) delete out.timedSales[month];
  }
  return out;
}

const suppliersOf = (l: ForecastLine, partSen: number): SupplierFigure[] => {
  if (partSen === l.amountSen) return l.bySupplier;
  const weights = Object.fromEntries(l.bySupplier.map((s) => [s.supplierId, Math.sign(l.amountSen) * s.amountSen]));
  const parts = splitSales(partSen, weights, null);
  return l.bySupplier.map((s) => ({ ...s, ...workOut({ amtSen: ownOf(parts, s.supplierId) ?? 0 }, l.basisSen), keyed: s.keyed }));
};

/** One month of Actual, the company's and each department's: `lines` as they count (withDepartments), every line split as
    its account's averages are (a purchase line's suppliers each at the line's share), what is typed for one department its
    own, the charges between them, down to the profit. The company's figures are the ones every report reads
    (monthFigures); the departments add up to them line by line. */
export function actualDepartmentMonth(
  lines: ForecastLines, suppliers: SupplierLines, cells: DepartmentLines, usual: Record<string, PartsSen>, accounts: ForecastAccount[], purchases: SupplierPurchases, d: DepartmentShares,
): DepartmentMonth {
  const company = monthFigures(lines, suppliers, accounts, purchases);
  const service = new Set(d.service);
  const { at, close } = departmentBook(d.columns, []);
  let baseSen = 0;
  const all = company.lines.map((l): ForecastLine & TypedMark => {
    const own = l.keyed === 'suppliers' ? undefined : ownOf(cells, l.code);
    const system = ownOf(usual, l.code) ?? usualParts(d, l.code, l.amountSen);
    const parts = partsOf(system, own, l.basisSen);
    for (const [key, p] of parts) {
      at(key).lines.push({ ...l, amountSen: p.sen, bp: p.bp, bySupplier: suppliersOf(l, p.sen), typed: p.typed, systemSen: p.systemSen });
      if (l.block === 'tradingIncome' && key === d.selling && !service.has(l.code)) baseSen += p.sen;
    }
    if (!own) return { ...l, typed: null, systemSen: l.amountSen };
    const whole = wholeOf(parts, sumOf(Object.values(system)), l.basisSen);
    return { ...l, bp: whole.bp, typed: whole.typed, systemSen: whole.systemSen };
  });
  return { total: { ...company, lines: all, fairs: [], figures: [], events: 0, estimated: 0 }, departments: close(d.between, baseSen), baseSen };
}
