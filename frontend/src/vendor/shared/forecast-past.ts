import { isStockLine, type AutoInputs, type LineProfile } from './forecast-auto';
import { actualDepartmentMonth, monthWithDepartments, toldApart, type DepartmentShares } from './forecast-departments';
import {
  isSalesAccount, ownOf,
  type DepartmentGrid, type DepartmentLines, type DepartmentMonth, type ForecastAccount, type ForecastGrid, type ForecastLine, type ForecastLines,
  type SupplierGrid, type SupplierLines, type SupplierPurchases, type TypedMark,
} from './forecast-pnl';

/** What is typed on the months gone by (owner 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」), by month: the company's lines, its
    purchase lines' suppliers, single departments' parts. Stored apart from the forecast kept for the month, which stays as it
    was, and from what was typed while the month ran, which the kept one already has in it. */
export type PastForecast = { months: ForecastGrid; suppliers: SupplierGrid; departments: DepartmentGrid };
/** One month of it. */
export type PastTyped = { lines: ForecastLines; suppliers: SupplierLines; departments: DepartmentLines };

/** What is typed on one month gone by. */
export const pastTyped = (p: PastForecast, month: string): PastTyped =>
  ({ lines: ownOf(p.months, month) ?? {}, suppliers: ownOf(p.suppliers, month) ?? {}, departments: ownOf(p.departments, month) ?? {} });
/** Whether anything is. */
export const anyTyped = (t: PastTyped): boolean => [t.lines, t.suppliers, t.departments].some((x) => Object.keys(x).length > 0);
/** The months with anything typed, in order. */
export const pastMonthsTyped = (p: PastForecast): string[] =>
  [...new Set([p.months, p.suppliers, p.departments].flatMap((g) => Object.keys(g)))].filter((m) => anyTyped(pastTyped(p, m))).sort();

/** The lines that move with the sales, by the forecast's own profile. */
export const followsSales = (inputs: AutoInputs | null): ReadonlySet<string> => new Set(Object.keys(inputs?.profile.bp ?? {}));
/** No way to split a line by department: enough for the company's own lines while none is typed for one department. */
export const NO_SHARES: DepartmentShares = { months: [], columns: [], selling: '', lines: {}, homes: {}, between: [], service: [], places: null };

type Line = ForecastLine & TypedMark;
const BP = 10000;
const KEPT = 'kept';
const ROUNDED = 0.49;
const sumOf = (xs: readonly number[]): number => xs.reduce((s, v) => s + v, 0);

const lineKept = (l: Line): Line => ({
  ...l, keyed: 'amount', typed: null, systemSen: l.amountSen, bySupplier: l.bySupplier.map((s) => ({ ...s, keyed: 'share', shareSen: s.amountSen })),
});
function rateOf(ownSen: number, paidSen: number, usual: number): number {
  if (Math.abs(ownSen * usual - paidSen) >= 1) return paidSen / ownSen;
  const [a, b] = [(paidSen - ROUNDED) / ownSen, (paidSen + ROUNDED) / ownSen];
  return Math.min(Math.max(usual, Math.min(a, b)), Math.max(a, b));
}
const monthKept = (m: DepartmentMonth): DepartmentMonth => ({
  ...m, total: { ...m.total, lines: m.total.lines.map(lineKept) }, departments: m.departments.map((d) => ({ ...d, lines: d.lines.map(lineKept) })),
});

/** A kept month as what a month is worked out from: its sales lines, its other lines at their share of those sales (the ones
    that move with them) or at their amount, a supplier's rebates in it as kept, each line's parts by department and by
    supplier, the charges between departments at the rate they were of its sales. An account the forecast has since dropped
    keeps its line. */
export type KeptInputs = { accounts: ForecastAccount[]; sales: ForecastLines; salesSen: number; profile: LineProfile; shares: DepartmentShares; purchases: SupplierPurchases };
export function keptInputs(kept: DepartmentMonth, at: Pick<PastAt, 'accounts' | 'follows' | 'shares'>): KeptInputs {
  const { lines } = kept.total;
  const listed = new Set(at.accounts.map((a) => a.code));
  const accounts = [...at.accounts, ...lines.filter((l) => !listed.has(l.code))
    .map((l): ForecastAccount => ({ code: l.code, name: l.name, section: l.section, type: '', ...(l.bySupplier.length > 0 ? { purchase: true } : {}) }))];
  const income = new Set(accounts.filter(isSalesAccount).map((a) => a.code));
  const sales = lines.filter((l) => income.has(l.code));
  const others = lines.filter((l) => !income.has(l.code));
  const salesSen = sumOf(sales.map((l) => l.amountSen));
  const moves = (l: Line): boolean => salesSen > 0 && !isStockLine(l) && (l.block === 'costOfSales' || at.follows.has(l.code));

  const { places } = at.shares;
  const inside = places ? [...places.sell, places.others] : [];
  const departmentOf = (key: string): string => (places && inside.includes(key) ? places.department : key);
  const parts: DepartmentShares['lines'] = {};
  const atPlaces: DepartmentShares['lines'] = {};
  for (const d of kept.departments) {
    for (const l of d.lines) {
      const by = (parts[l.code] ??= {});
      const key = departmentOf(d.key);
      by[key] = (by[key] ?? 0) + l.amountSen;
      if (key !== d.key) (atPlaces[l.code] ??= {})[d.key] = l.amountSen;
    }
  }
  const service = new Set(at.shares.service);
  const baseOf = new Map((places ? inside : [at.shares.selling]).map((key) => [
    key, sumOf(kept.departments.filter((d) => d.key === key).flatMap((d) => d.lines).filter((l) => l.block === 'tradingIncome' && !service.has(l.code)).map((l) => l.amountSen)),
  ] as const));
  const baseSen = sumOf([...baseOf.values()]);
  const sides = kept.departments.flatMap((d) => d.between.map((b) => ({ ...b, dept: d.key })));
  const charged = [...new Set(sides.map((b) => b.id))].flatMap((id): DepartmentShares['between'] => {
    const its = sides.filter((b) => b.id === id);
    const apart = places ? its.filter((b) => !baseOf.has(b.dept)) : its;
    const payee = apart.find((b) => b.amountSen > 0) ?? (apart.length < its.length ? apart.at(0) : undefined);
    const paid = new Map(its.filter((b) => b !== payee).map((b) => [b.dept, -b.amountSen] as const));
    if (!payee || paid.size === 0 || (!payee.averaged && baseSen === 0)) return [];
    const charge = { id, label: payee.label, payee: payee.dept };
    if (payee.averaged) return [...paid].map(([payer, sen]) => ({ ...charge, payer, bp: null, averageSen: sen }));
    const paying = [...paid.keys()].some((dept) => baseOf.has(dept)) ? [...baseOf.keys()] : [...paid.keys()];
    const usual = payee.amountSen / baseSen;
    return paying.map((payer) => {
      const own = baseOf.get(payer) ?? 0;
      const sen = paid.get(payer);
      return { ...charge, payer, bp: (own !== 0 && sen !== undefined ? rateOf(own, sen, usual) : usual) * BP, averageSen: 0 };
    });
  });
  const keptColumns = kept.departments.filter((d) => !inside.includes(d.key)).map((d) => ({ key: d.key, label: d.label }));
  const [first, then] = places ? [at.shares.columns, keptColumns] : [keptColumns, at.shares.columns];

  return {
    accounts,
    sales: Object.fromEntries(sales.map((l) => [l.code, { amtSen: l.amountSen }])),
    salesSen,
    profile: {
      salesWeights: {},
      bp: Object.fromEntries(others.filter(moves).map((l) => [l.code, (l.amountSen / salesSen) * BP])),
      averageSen: Object.fromEntries(others.filter((l) => !moves(l)).map((l) => [l.code, l.amountSen])),
      rebates: [],
    },
    shares: {
      ...at.shares, lines: parts, places: places && { ...places, lines: atPlaces },
      columns: [...first, ...then.filter((c) => !first.some((x) => x.key === c.key))],
      between: baseSen === 0 ? [...charged, ...at.shares.between.filter((b) => b.bp !== null)] : charged,
    },
    purchases: {
      months: [KEPT],
      lines: Object.fromEntries(lines.filter((l) => l.bySupplier.length > 0).map((l) => [l.code, Object.fromEntries(l.bySupplier.map((s) => [s.supplierId, { [KEPT]: s.amountSen }]))])),
    },
  };
}

/** What a month gone by is counted with besides what was kept for it: the forecast's accounts, the lines that move with the
    sales (followsSales), and today's shares and purchases, which a month nothing was kept for is split by. */
export type PastAt = { accounts: ForecastAccount[]; follows: ReadonlySet<string>; shares: DepartmentShares; purchases: SupplierPurchases };

/** A month gone by as its forecast counts: as kept, with what is typed on it in place of what it had, for the company, a
    department or a supplier. Every line not typed keeps its own figure, a sales line beside a typed one too; the cost of goods,
    the commission and the merchandise move with typed sales at the share of them they had. Where nothing was kept (`stored`
    null) what is typed is the whole forecast. One kept while the company's places were one department is told apart (toldApart). */
export function pastMonth(stored: DepartmentMonth | null, typed: PastTyped, at: PastAt): DepartmentMonth {
  const kept = stored && toldApart(stored, at.shares, at.accounts);
  if (kept && !anyTyped(typed)) return monthKept(kept);
  const from = kept && keptInputs(monthKept(kept), at);
  const accounts = from?.accounts ?? at.accounts;
  const shares = from?.shares ?? at.shares;
  const purchases = from?.purchases ?? at.purchases;
  const { lines, usual } = monthWithDepartments({
    typed: { ...from?.sales, ...typed.lines }, cells: typed.departments, suppliers: typed.suppliers,
    worked: from && { salesSen: from.salesSen, profile: from.profile }, salesAlone: null, accounts, purchases, d: shares,
  });
  return actualDepartmentMonth(lines, typed.suppliers, typed.departments, usual, accounts, purchases, shares);
}
