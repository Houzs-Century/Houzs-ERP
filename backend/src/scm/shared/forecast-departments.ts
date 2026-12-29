import {
  NO_DEPARTMENT, basisSalesSen, departmentBook, forecastSalesSen, isAmountCell, isSalesAccount, monthFigures, ownOf, partsOf, splitByWeights, typedSuppliers, wholeOf, withTotals, workOut,
  type DepartmentGrid, type DepartmentLines, type DepartmentMonth, type DepartmentPart, type ForecastAccount, type ForecastDepartments, type ForecastGrid, type ForecastLine, type ForecastLines,
  type SupplierFigure, type SupplierGrid, type SupplierLines, type SupplierPurchases, type TypedLine, type TypedMark,
} from './forecast-pnl';
import { effectiveMonth, salesHome, salesTyped, splitSales, withRebates, type AutoInputs, type EffectiveForecast, type LineProfile, type MonthRebate } from './forecast-auto';
import { sharesByMonth, type ActualPlaces } from './forecast-place-sold';
import { added, anyIn, chargeParts, chargedByPlace, onceEach, only, partsAt, sumOf, typedForOpen, wholeAt, type BasisOf } from './forecast-places';

/** How Actual is split by department (owner 2026-12-21: 「然后actual P&L 也要有department P&L」): the Department P&L's
    Actual over the last 3 whole months. Per account a month's average in sen by department, the department an account
    with no average goes to, the charges between departments (each a rate of the selling department's sales excluding
    service, or its average) and the service's sales accounts those rates leave out. `places`: where a company that sells in
    its showrooms sells, the selling department told apart into them (sharesByMonth); null for any other. */
export type DepartmentShares = Pick<ForecastDepartments, 'months' | 'columns' | 'selling' | 'lines' | 'homes' | 'between'> & { service: string[]; places: ActualPlaces | null };

/** A figure by department: department → sen. */
export type PartsSen = Record<string, number>;
/** The forecast as it counts with each department's own figures in it; `usual`: in a month that has any, each such line by
    department before what is typed for one (account code → department → sen). */
export type DepartmentForecast = EffectiveForecast & { usual: Record<string, Record<string, PartsSen>> };

/** A line's figure by department: each one's own average, and what the figure is above or below them all shared out by
    their size. They add up to it exactly; with no average it is all `home`'s. */
export function departmentParts(amountSen: number, averages: PartsSen | undefined, home: string): PartsSen {
  if (amountSen === 0) return {};
  const usual = Object.entries(averages ?? {}).filter(([, v]) => v !== 0);
  if (usual.length === 0) return { [home]: amountSen };
  const rest = splitByWeights(amountSen - sumOf(averages ?? {}), averages, home);
  return Object.fromEntries(usual.map(([k, v]): [string, number] => [k, v + (ownOf(rest, k) ?? 0)]).filter(([, v]) => v !== 0));
}

type Line = Pick<ForecastAccount, 'code' | 'basis'>;
type Sold = ReadonlyMap<string, PartsSen>;
const NOT_BY_PLACE: Sold = new Map();
const insideOf = (places: ActualPlaces): string[] => [...places.sell, places.others];
const columnsOf = (d: DepartmentShares): DepartmentShares['columns'] => d.columns.flatMap((c) => (d.places && c.key === d.places.department ? d.places.columns : [c]));
const openCells = (d: DepartmentShares, cells: DepartmentLines): DepartmentLines =>
  (d.places ? typedForOpen(cells, new Set([d.places.department, ...columnsOf(d).map((c) => c.key)])) : cells);
const senOf = (parts: ReadonlyMap<string, DepartmentPart>): PartsSen => Object.fromEntries([...parts].map(([key, p]) => [key, p.sen]));
const soldOf = (a: Line, sold: Sold): PartsSen => added((a.basis ?? []).map((code) => sold.get(code) ?? {}));

function averagesAt(places: ActualPlaces, a: Line, sold: Sold): PartsSen | undefined {
  const own = ownOf(places.lines, a.code);
  const now = only(soldOf(a, sold), (key) => insideOf(places).includes(key));
  if (!anyIn(now)) return own;
  const before = added((a.basis ?? []).map((code) => ownOf(places.lines, code) ?? {}));
  if (!own || !anyIn(own) || !anyIn(before)) return now;
  const share = (costSen: number, soldSen: number): number | null => (soldSen > 0 ? costSen / soldSen : null);
  const company = share(sumOf(own), sumOf(before)) ?? 1;
  return Object.fromEntries(Object.keys({ ...now, ...own }).map((key) => {
    const [cost, was, is] = [ownOf(own, key) ?? 0, ownOf(before, key) ?? 0, ownOf(now, key) ?? 0];
    return [key, is === was ? cost : Math.round(is * (share(cost, was) ?? company))];
  }));
}
const atPlaces = (places: ActualPlaces, a: Line, sen: number, averages: PartsSen | undefined): PartsSen =>
  departmentParts(sen, averages, ownOf(places.homes, a.code) ?? places.others);
function usualParts(d: DepartmentShares, a: Line, amountSen: number, sold: Sold): PartsSen {
  const parts = departmentParts(amountSen, ownOf(d.lines, a.code), ownOf(d.homes, a.code) ?? NO_DEPARTMENT);
  const { places } = d;
  if (!places) return parts;
  return { ...atPlaces(places, a, ownOf(parts, places.department) ?? 0, averagesAt(places, a, sold)), ...only(parts, (key) => key !== places.department) };
}

function cellsOn(d: DepartmentShares, cells: TypedLine | undefined, parts: PartsSen, wholeSen: number): TypedLine | undefined {
  const { places } = d;
  const forThemAll = places && ownOf(cells, places.department);
  if (!cells || !places || !forThemAll) return cells;
  const theirs = only(parts, (key) => insideOf(places).includes(key));
  const given = splitByWeights(workOut(forThemAll, wholeSen).amountSen, theirs, places.others);
  return {
    ...Object.fromEntries(Object.keys({ ...theirs, ...given }).map((key) => [key, { amtSen: ownOf(given, key) ?? 0 }])),
    ...only(cells, (key) => key !== places.department),
  };
}
function basisOf(d: DepartmentShares, a: Line, sold: Sold, wholeSen: number): BasisOf {
  const { places } = d;
  if (!places) return () => wholeSen;
  const its = a.basis && a.basis.length > 0 ? soldOf(a, sold) : added([...sold.values()]);
  return (key) => (key !== null && places.sell.includes(key) ? ownOf(its, key) ?? 0 : wholeSen);
}
const typedOver = (d: DepartmentShares, system: PartsSen, cells: TypedLine | undefined, basis: BasisOf): Map<string, DepartmentPart> =>
  (d.places ? partsAt(system, system, cells ?? {}, basis) : partsOf(system, cells, basis(null)));

function soldIn(
  d: DepartmentShares, accounts: readonly ForecastAccount[], amountOf: (code: string) => number, cells: DepartmentLines, usual: Record<string, PartsSen>,
): Sold {
  if (!d.places) return NOT_BY_PLACE;
  return new Map(accounts.filter(isSalesAccount).map((a) => {
    const system = ownOf(usual, a.code) ?? usualParts(d, a, amountOf(a.code), NOT_BY_PLACE);
    return [a.code, senOf(typedOver(d, system, cellsOn(d, ownOf(cells, a.code), system, 0), () => 0))] as const;
  }));
}

function salesOf(sold: Sold, service: ReadonlySet<string>, inside: readonly string[]): { all: PartsSen; base: PartsSen } {
  return { all: added([...sold.values()]), base: only(added([...sold].flatMap(([code, parts]) => (service.has(code) ? [] : [parts]))), (key) => inside.includes(key)) };
}
type Charge = DepartmentShares['between'][number];
function paidBy(b: Charge, payers: readonly string[], base: PartsSen): Charge[] {
  const parts = b.bp === null ? splitByWeights(b.averageSen, base, payers.at(-1) ?? b.payer) : {};
  return payers.map((payer) => ({ ...b, payer, averageSen: ownOf(parts, payer) ?? 0 }));
}

const amountIn = (lines: ForecastLines | undefined, code: string): number => {
  const cell = ownOf(lines, code);
  return cell && isAmountCell(cell) ? cell.amtSen : 0;
};

/** A month to count: what is typed on it for the company, for single departments and for suppliers, the sales and the profile
    it is worked out from (null: it is not), the worked-out sales by account of a month that takes them alone (null for any
    other), what was bought from each supplier, and how a line is split by department. */
export type MonthIn = {
  typed: ForecastLines; cells: DepartmentLines; suppliers: SupplierLines;
  worked: { salesSen: number; profile: LineProfile } | null;
  salesAlone: PartsSen | null;
  accounts: ForecastAccount[]; purchases: SupplierPurchases; d: DepartmentShares;
};
/** The month's lines with what is typed for single departments in them, and its suppliers' rebates on the purchase lines as
    they then count; `usual`: each line typed for one, by department before that. */
export function monthWithDepartments({ typed, cells: allCells, suppliers, worked, salesAlone, accounts, purchases, d }: MonthIn): {
  lines: ForecastLines; usual: Record<string, PartsSen>; salesReplaced: boolean; rebates: MonthRebate[];
} {
  const cells = openCells(d, allCells);
  const usual: Record<string, PartsSen> = {};
  const withTyped = (code: string, parts: PartsSen, basis: BasisOf): { amtSen: number } => {
    usual[code] = parts;
    return { amtSen: sumOf(senOf(typedOver(d, parts, cellsOn(d, ownOf(cells, code), parts, basis(null)), basis))) };
  };
  const sales = accounts.filter(isSalesAccount);
  const typers = new Set(sales.flatMap((a) => Object.keys(ownOf(cells, a.code) ?? {})).flatMap((k) => (d.places && k === d.places.department ? insideOf(d.places) : [k])));
  const workedSales = salesTyped(typed, accounts) ? null : salesAlone ?? (worked && splitSales(worked.salesSen, worked.profile.salesWeights, salesHome(accounts)));
  const own: ForecastLines = { ...typed };
  let salesReplaced = false;
  for (const a of typers.size > 0 ? sales : []) {
    const parts = usualParts(d, a, workedSales ? ownOf(workedSales, a.code) ?? 0 : amountIn(typed, a.code), NOT_BY_PLACE);
    const its = cellsOn(d, ownOf(cells, a.code), parts, 0);
    const kept = Object.entries(parts).filter(([k]) => !workedSales || !typers.has(k) || ownOf(its, k) !== undefined);
    if (workedSales && Object.keys(parts).some((k) => typers.has(k))) salesReplaced = true;
    if (kept.length > 0 || ownOf(typed, a.code) || its) own[a.code] = withTyped(a.code, Object.fromEntries(kept), () => 0);
  }
  const lines = worked ? effectiveMonth(own, worked.salesSen, worked.profile, accounts) : own;
  const salesSen = forecastSalesSen(lines, accounts);
  const sold = soldIn(d, accounts, (code) => amountIn(lines, code), cells, usual);
  const typeOver = (into: ForecastLines, a: ForecastAccount): void => {
    if (isSalesAccount(a) || !ownOf(cells, a.code) || Object.keys(typedSuppliers(suppliers, a)).length > 0) return;
    const basisSen = basisSalesSen(into, a, salesSen);
    const cell = ownOf(into, a.code);
    into[a.code] = withTyped(a.code, usualParts(d, a, cell ? workOut(cell, basisSen).amountSen : 0, sold), basisOf(d, a, sold, basisSen));
  };
  const rebated = new Set(worked?.profile.rebates.map((r) => r.account));
  for (const a of accounts) if (!rebated.has(a.code)) typeOver(lines, a);
  if (!worked) return { lines, usual, salesReplaced, rebates: [] };
  const month = withRebates(lines, own, worked.profile, suppliers, accounts, purchases);
  for (const a of accounts) if (rebated.has(a.code)) typeOver(month.lines, a);
  return { lines: month.lines, usual, salesReplaced, rebates: month.rebates };
}

/** The forecast as it counts with what is typed for single departments in it (owner 2026-12-21: a figure typed on a
    department's page is that department's alone and counts in the company's). A department's typed figure stands in place
    of its part of the line, worked out or typed on All departments; the others keep theirs. A department that types a
    sales line has its typed sales alone, as a typed sales line does for the company, and the lines that move with the
    sales follow. In a month that takes its worked-out sales alone (`salesOnly`) they stand until a department types a sales
    line: then what is typed counts, and beside it, where the company is told apart by place, the other places' own. A line
    with a supplier typed that month stays its suppliers' sum. A month with none typed is untouched. */
export function withDepartments(
  base: EffectiveForecast, typed: ForecastGrid, departments: DepartmentGrid, suppliers: SupplierGrid, inputs: AutoInputs | null, accounts: ForecastAccount[],
  purchases: SupplierPurchases, d: DepartmentShares,
): DepartmentForecast {
  const out: DepartmentForecast = { ...base, grid: { ...base.grid }, timedSales: { ...base.timedSales }, rebates: { ...base.rebates }, usual: {} };
  const sharesOf = sharesByMonth(d, base, inputs, accounts);
  for (const [month, allCells] of Object.entries(departments)) {
    const cells = openCells(d, allCells);
    if (Object.keys(cells).length === 0) continue;
    const salesByHand = base.salesOnly.includes(month) && accounts.some((a) => isSalesAccount(a) && ownOf(cells, a.code) !== undefined);
    const kept = base.salesOnly.includes(month) && !salesByHand;
    const revenue = base.autoMonths.includes(month) ? base.revenue?.months.find((r) => r.month === month) : undefined;
    const got = monthWithDepartments({
      typed: ownOf(kept ? base.grid : typed, month) ?? {}, cells, suppliers: ownOf(suppliers, month) ?? {},
      worked: revenue && inputs ? { salesSen: revenue.revenueSen, profile: inputs.profile } : null,
      salesAlone: salesByHand && d.places ? Object.fromEntries(accounts.filter(isSalesAccount).map((a) => [a.code, amountIn(ownOf(base.grid, month), a.code)])) : null,
      accounts, purchases, d: sharesOf(month),
    });
    out.grid[month] = got.lines;
    out.usual[month] = got.usual;
    if (got.rebates.length > 0) out.rebates[month] = got.rebates;
    if (got.salesReplaced || salesByHand) delete out.timedSales[month];
    if (salesByHand) out.salesOnly = out.salesOnly.filter((m) => m !== month);
  }
  return out;
}

const suppliersOf = (l: ForecastLine, partSen: number, basisSen: number): SupplierFigure[] => {
  if (partSen === l.amountSen && basisSen === l.basisSen) return l.bySupplier;
  const weights = Object.fromEntries(l.bySupplier.map((s) => [s.supplierId, Math.sign(l.amountSen) * s.amountSen]));
  const parts = splitSales(partSen, weights, null);
  return l.bySupplier.map((s) => ({ ...s, ...workOut({ amtSen: ownOf(parts, s.supplierId) ?? 0 }, basisSen), keyed: s.keyed }));
};

/** One month of Actual, the company's and each department's: `lines` as they count (withDepartments), every line split as
    its account's averages are (a purchase line's suppliers each at the line's share), what is typed for one department its
    own, the charges between them, down to the profit. The company's figures are the ones every report reads
    (monthFigures); the departments add up to them line by line. Where the selling department is told apart into its places
    (`d`: the month's own shares, sharesByMonth) its purchases go by what each place sells of their product, and a place's % is
    of its own sales and it is charged on them, as on the Performance view. */
export function actualDepartmentMonth(
  lines: ForecastLines, suppliers: SupplierLines, allCells: DepartmentLines, usual: Record<string, PartsSen>, accounts: ForecastAccount[], purchases: SupplierPurchases, d: DepartmentShares,
): DepartmentMonth {
  const cells = openCells(d, allCells);
  const company = monthFigures(lines, suppliers, accounts, purchases);
  const service = new Set(d.service);
  const basisBy = new Map(accounts.map((a) => [a.code, a.basis] as const));
  const amounts = new Map(company.lines.map((l) => [l.code, l.amountSen] as const));
  const sold = soldIn(d, accounts, (code) => amounts.get(code) ?? 0, cells, usual);
  const { at, close } = departmentBook(columnsOf(d), []);
  let baseSen = 0;
  const all = company.lines.map((l): ForecastLine & TypedMark => {
    const a: Line = { code: l.code, basis: basisBy.get(l.code) };
    const system = ownOf(usual, l.code) ?? usualParts(d, a, l.amountSen, sold);
    const own = l.keyed === 'suppliers' ? undefined : cellsOn(d, ownOf(cells, l.code), system, l.basisSen);
    const basis = basisOf(d, a, sold, l.basisSen);
    const parts = typedOver(d, system, own, basis);
    for (const [key, p] of parts) {
      at(key).lines.push({ ...l, amountSen: p.sen, bp: p.bp, basisSen: basis(key), bySupplier: suppliersOf(l, p.sen, basis(key)), typed: p.typed, systemSen: p.systemSen });
      if (l.block === 'tradingIncome' && key === d.selling && !service.has(l.code)) baseSen += p.sen;
    }
    if (!own) return { ...l, typed: null, systemSen: l.amountSen };
    const whole = d.places ? wholeAt(parts, undefined, sumOf(system), l.basisSen) : wholeOf(parts, sumOf(system), l.basisSen);
    return { ...l, bp: whole.bp, typed: whole.typed, systemSen: whole.systemSen };
  });
  const total = { ...company, lines: all, fairs: [], figures: [], events: 0, estimated: 0 };
  const { places } = d;
  if (!places) return { total, departments: close(d.between, () => baseSen), baseSen, ownSales: {} };
  const inside = insideOf(places);
  const { all: sales, base } = salesOf(sold, service, inside);
  return { total, ...chargedByPlace(close, d.between.flatMap((b) => (b.payer === places.department ? paidBy(b, inside, base) : [b])), places, sales, base) };
}

function closedInOthers(kept: DepartmentMonth, places: ActualPlaces): DepartmentMonth {
  const { others } = places;
  const open = insideOf(places);
  const closed = Object.keys(kept.ownSales).filter((key) => !open.includes(key));
  if (closed.length === 0) return kept;
  const its = kept.departments.filter((x) => x.key === others || closed.includes(x.key));
  const amounts = added(its.map((x) => Object.fromEntries(x.lines.map((l) => [l.code, l.amountSen]))));
  const lines = kept.total.lines.flatMap((l) => {
    const sen = ownOf(amounts, l.code);
    return sen === undefined ? [] : [{ ...l, ...workOut({ amtSen: sen }, l.basisSen), keyed: l.keyed, bySupplier: suppliersOf(l, sen, l.basisSen), systemSen: sen }];
  });
  const between = onceEach(its.flatMap((x) => x.between));
  const baseSen = sumOf(Object.fromEntries([others, ...closed].map((key) => [key, ownOf(kept.ownSales, key)?.baseSen ?? 0])));
  return {
    ...kept,
    departments: kept.departments.flatMap((x) => (x.key === others ? [withTotals({ ...x, lines, between })] : closed.includes(x.key) ? [] : [x])),
    ownSales: { ...only(kept.ownSales, (key) => !closed.includes(key)), [others]: { salesSen: kept.total.totals.tradingIncomeSen, baseSen } },
  };
}

/** A kept month as the company's places are now. One kept while they were one department on Actual has that department told
    apart: every line as the places share its account on average (a purchase line they had none of, as they sell its product),
    its charges by the sales they are of, every figure kept the places' added up. One kept by place is as it is, a place closed
    since in Others, as the books have it. */
export function toldApart(kept: DepartmentMonth, d: DepartmentShares, accounts: readonly ForecastAccount[]): DepartmentMonth {
  const { places } = d;
  if (!places) return kept;
  const whole = kept.departments.find((x) => x.key === places.department);
  if (!whole) return closedInOthers(kept, places);
  const inside = insideOf(places);
  const basisBy = new Map(accounts.map((a) => [a.code, a.basis] as const));
  const amounts = new Map(whole.lines.map((l) => [l.code, l.amountSen] as const));
  const given = (a: Line, sen: number, its: Sold): PartsSen => {
    const usual = ownOf(places.lines, a.code) ?? {};
    return atPlaces(places, a, sen, anyIn(usual) ? usual : soldOf(a, its));
  };
  const sold: Sold = new Map(accounts.filter(isSalesAccount).map((a) => [a.code, given(a, amounts.get(a.code) ?? 0, NOT_BY_PLACE)] as const));
  const { all, base } = salesOf(sold, new Set(d.service), inside);
  const { at } = departmentBook(places.columns, []);
  for (const l of whole.lines) {
    const a: Line = { code: l.code, basis: basisBy.get(l.code) };
    const basis = basisOf(d, a, sold, l.basisSen);
    for (const [key, sen] of Object.entries(given(a, l.amountSen, sold))) {
      at(key).lines.push({ ...l, ...workOut({ amtSen: sen }, basis(key)), keyed: l.keyed, basisSen: basis(key), bySupplier: suppliersOf(l, sen, basis(key)), systemSen: sen });
    }
  }
  for (const b of whole.between) for (const [key, sen] of Object.entries(chargeParts(b.amountSen, base, places.others))) at(key).between.push({ ...b, amountSen: sen });
  return {
    ...kept,
    departments: kept.departments.flatMap((x) => (x === whole ? places.columns.map((c) => withTotals(at(c.key))) : [x])),
    ownSales: Object.fromEntries(inside.map((key) => [key, { salesSen: key === places.others ? sumOf(all) : ownOf(all, key) ?? 0, baseSen: ownOf(base, key) ?? 0 }])),
  };
}
