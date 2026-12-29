// ----------------------------------------------------------------------------
// forecast-places — the Performance view of a company that sells in its
// showrooms and at fairs (owner 2026-12-28: 「performance 要by each showroom +
// exhibition， 每个地方的sales 不一样，each showroom 类似each event」). Its rows are
// the P&L's own accounts, each place a column of its own beside what names no
// place, G&A and no department; All departments is the columns added up.
//
// Sales are typed for a place, an amount on each product's line, and count as a
// fair's do at Houzs: a place with any typed in the month sells what is typed
// alone, any other its 3-month average of the orders taken there (placeSales).
// The cost of goods is each place's own: what is typed on Actual (a % of the
// product's sales, or its creditors), given out by the places' sales of the
// product, else the cost share the place had over those months, the company's
// where it sold none. Every other line is Finance's as typed on Actual (a % of
// all the sales), given out by the places' usual shares, else each one's own
// average. Operating and logistics (`places.opex`, owner 2026-12-29: 「应该是用
// percentage的16%， above 400k 14%」) go by the month's own sales excluding service
// instead: what is typed is given out by them, else each place pays the month's
// rate of its own, and what is typed on Actual for an account the rate covers
// (transport is inside it, owner 2026-10-06) is left out there. A month with sales
// typed whose fairs sell nothing (0 typed for them, say) has no fair: their
// averages stay out. A month kept to what is typed (Auto off on Actual) takes no
// average nor rate, but for the sales while no place's are typed.
//
// Over that stands what is typed on this view: for one column, its own figure, a
// % of the place's own sales (a purchase line: of the product's there); on All
// departments, the company's figure, kept as typed (WHOLE_COMPANY) and given
// out as above, so it holds while the places' sales move. What is charged at a
// rate between departments is charged each place on its own sales excluding
// service.
//
// The orders' averages stand on the accounts their product groups sell and cost
// on (`places.groups`), so no figure is without an account here.
// ----------------------------------------------------------------------------

import {
  LINE_ID, NO_DEPARTMENT, addedUp, blockOfSection, departmentBook, isAmountCell, isSalesAccount, ownOf, splitByWeights, withSuppliers, workOut,
  type BetweenFigure, type DepartmentLines, type DepartmentMonth, type DepartmentPart, type ForecastAccount, type ForecastCell, type ForecastDepartments, type ForecastLine,
  type ForecastLines, type ForecastPlaces, type SupplierLines, type SupplierPurchases, type TypedAs, type TypedLine, type TypedMark, type TypedMonth,
} from './forecast-pnl';
import { opexRateBp } from './opex-rate';

/** The key of a figure typed on All departments. */
export const WHOLE_COMPANY = 'all';

/** A figure by column: column → sen. */
export type Parts = Record<string, number>;
/** What a % typed for a column is of; null asks for the whole company's. */
export type BasisOf = (columnOrWhole: string | null) => number;

const round = (v: number): number => Math.sign(v) * Math.round(Math.abs(v));
/** Every column's part added up. */
export const sumOf = (p: Parts): number => Object.values(p).reduce((s, v) => s + v, 0);
/** Whether any column has a part. */
export const anyIn = (p: Parts): boolean => Object.values(p).some((v) => v !== 0);
/** The columns to keep. */
export const only = <T>(p: Readonly<Record<string, T>>, keep: (key: string, v: T) => boolean): Record<string, T> => Object.fromEntries(Object.entries(p).filter(([key, v]) => keep(key, v)));
/** Several figures added up, column by column. */
export function added(parts: readonly Parts[]): Parts {
  const out: Parts = {};
  for (const p of parts) for (const [key, sen] of Object.entries(p)) out[key] = (ownOf(out, key) ?? 0) + sen;
  return out;
}
/** A charge given out by the sales it is on, adding up to it: a place whose sales are below nothing gets its part back. */
export function chargeParts(amountSen: number, base: Parts, home: string): Parts {
  const whole = sumOf(base);
  if (whole === 0) return splitByWeights(amountSen, base, home);
  let sales = 0;
  let given = 0;
  const parts = Object.entries(base).map(([key, sen]) => {
    sales += sen;
    const upTo = round(amountSen * (sales / whole));
    const part = upTo - given;
    given = upTo;
    return [key, part] as const;
  });
  return Object.fromEntries(parts.filter(([, sen]) => sen !== 0));
}
/** What is typed by line, for the columns there are: what was typed for a showroom closed since counts no more. */
export const typedForOpen = (typed: Readonly<Record<string, TypedLine>>, columns: ReadonlySet<string>): Record<string, TypedLine> =>
  Object.fromEntries(Object.entries(typed).map(([line, cells]) => [line, only(cells, (key) => columns.has(key))] as const).filter(([, cells]) => Object.keys(cells).length > 0));

const amountsOn = (typed: TypedMonth | undefined, code: string): Parts =>
  Object.fromEntries(Object.entries(ownOf(typed, LINE_ID.account(code)) ?? {}).flatMap(([key, c]) => (isAmountCell(c) ? [[key, c.amtSen] as const] : [])));

/** The sales typed for the places in a month, added up on each sales account that has any; none while no place's are. */
export function typedPlaceSales(typed: TypedMonth | undefined, accounts: readonly ForecastAccount[]): Parts {
  return Object.fromEntries(accounts.filter(isSalesAccount).flatMap((a) => {
    const at = amountsOn(typed, a.code);
    return Object.keys(at).length > 0 ? [[a.code, sumOf(at)] as const] : [];
  }));
}

/** The places with sales typed in a month. */
export const typedPlaces = (typed: TypedMonth | undefined, accounts: readonly ForecastAccount[]): Set<string> =>
  new Set(accounts.filter(isSalesAccount).flatMap((a) => Object.keys(amountsOn(typed, a.code))));

/** What each place sells in a month, by sales account: a place with any sales typed, what is typed for it alone; any other its
    average (`averages`: sales account → place → sen), which a month kept to what is typed (`auto` false) takes only while no
    place's are typed. */
export function placeSales({ typed, averages, accounts, auto }: {
  typed: TypedMonth | undefined; averages: Readonly<Record<string, Parts>>; accounts: readonly ForecastAccount[]; auto: boolean;
}): Map<string, Parts> {
  const own = typedPlaces(typed, accounts);
  const averaged = auto || own.size === 0;
  return new Map(accounts.filter(isSalesAccount).map((a) => [
    a.code, { ...(averaged ? only(ownOf(averages, a.code) ?? {}, (key) => !own.has(key)) : {}), ...amountsOn(typed, a.code) },
  ] as const));
}

/** The accounts the places' sales are typed on, one for each product. */
export const placeSalesCodes = (places: ForecastPlaces): Set<string> => new Set(Object.values(places.groups).map((g) => g.sales));

/** A line by column where each may have a basis of its own: where it `stands`, or what is typed for one in its place, with
    the figure it `goesBackTo` once that is cleared. */
export const partsAt = (stands: Parts, goesBackTo: Parts, typed: TypedLine, basisOf: BasisOf): Map<string, DepartmentPart> =>
  new Map([...new Set([...Object.keys(stands).filter((key) => stands[key] !== 0), ...Object.keys(typed)])].map((key): [string, DepartmentPart] => {
    const cell = ownOf(typed, key);
    const got = workOut(cell ?? { amtSen: ownOf(stands, key) ?? 0 }, basisOf(key));
    return [key, { sen: got.amountSen, bp: got.bp, typed: cell ? got.keyed : null, systemSen: ownOf(goesBackTo, key) ?? 0 }];
  }));

/** The company's figure on that line: its columns added up, or as typed for the company, with how it was typed. */
export function wholeAt(parts: ReadonlyMap<string, DepartmentPart>, typedForCompany: ForecastCell | undefined, systemSen: number, basisSen: number): DepartmentPart {
  const sen = [...parts.values()].reduce((s, p) => s + p.sen, 0);
  const own = [...parts.values()].flatMap((p) => p.typed ?? []);
  const asTyped = typedForCompany ? workOut(typedForCompany, basisSen) : null;
  const kinds = [...new Set<TypedAs>([...own, ...(asTyped ? [asTyped.keyed] : [])])];
  return {
    sen, systemSen,
    bp: (asTyped && own.length === 0 ? asTyped : workOut({ amtSen: sen }, basisSen)).bp,
    typed: kinds.length > 1 ? 'mixed' : kinds[0] ?? null,
  };
}

/** Charges added up, one of each. */
export const onceEach = (between: readonly BetweenFigure[]): BetweenFigure[] => {
  const by = new Map<string, BetweenFigure>();
  for (const b of between) by.set(b.id, { ...b, amountSen: (by.get(b.id)?.amountSen ?? 0) + b.amountSen });
  return [...by.values()];
};

/** A month's departments with the charges between them, each place charged on its own sales excluding service (`base`), and
    what each place's % is of: its own sales, the whole of them (`all`) for what names no place. */
export function chargedByPlace(
  close: ReturnType<typeof departmentBook>['close'], between: ForecastDepartments['between'], { sell, others }: Pick<ForecastPlaces, 'sell' | 'others'>, all: Parts, base: Parts,
): Pick<DepartmentMonth, 'departments' | 'baseSen' | 'ownSales'> {
  const inside = [others, ...sell];
  const paysOn = (payer: string): number => (inside.includes(payer) ? ownOf(base, payer) ?? 0 : sumOf(base));
  return {
    departments: close(between, paysOn).map((x) => ({ ...x, between: onceEach(x.between) })),
    baseSen: sumOf(base),
    ownSales: Object.fromEntries(inside.map((key) => [key, { salesSen: sell.includes(key) ? ownOf(all, key) ?? 0 : sumOf(all), baseSen: paysOn(key) }])),
  };
}

/** A month to split by place: `lines`, `suppliers` and `own`, what Actual has typed on it for the company, for its creditors
    and for one department; `typed`, what is typed on the view itself; `auto`, whether it takes the averages. */
export type PlaceMonthIn = {
  lines: ForecastLines; suppliers: SupplierLines; own: DepartmentLines; typed: TypedMonth; auto: boolean;
  accounts: ForecastAccount[]; purchases: SupplierPurchases; d: ForecastDepartments; places: ForecastPlaces;
};

/** One month of the view, the company's and each column's. The columns add up to the company's figure on every line and
    the charges between them come out even. */
export function placeMonthFigures({ lines, suppliers, own: allOwn, typed: allTyped, auto, accounts, purchases, d, places }: PlaceMonthIn): DepartmentMonth {
  const columns = new Set([...d.columns.map((c) => c.key), places.department, WHOLE_COMPANY]);
  const own = typedForOpen(allOwn, columns);
  const typed = typedForOpen(allTyped, columns);
  const averages = (code: string): Parts => ownOf(d.lines, code) ?? {};
  const typedAt = typedPlaces(typed, accounts);
  const soldOn = placeSales({ typed, averages: d.lines, accounts, auto });
  const sold = (codes: readonly string[]): Parts => added(codes.map((code) => soldOn.get(code) ?? {}));
  const sales = [...soldOn.keys()];
  const all = sold(sales);
  const base = sold(sales.filter((code) => !places.service.includes(code)));

  const selling = new Set(places.sell);
  const inDepartment = (key: string): boolean => selling.has(key) || key === places.others;
  const soldOfIts = (a: ForecastAccount): Parts | null => (a.basis && a.basis.length > 0 ? sold(a.basis) : null);
  const basisOf = (a: ForecastAccount): BasisOf => {
    const of = soldOfIts(a) ?? all;
    return (key) => (key !== null && selling.has(key) ? ownOf(of, key) ?? 0 : sumOf(of));
  };

  const noFair = typedAt.size > 0 && (ownOf(all, places.fairs) ?? 0) === 0;
  const usual = (code: string): Parts => (noFair ? only(averages(code), (key) => key !== places.fairs) : averages(code));
  const costOfSold = (a: ForecastAccount, now: Parts): Parts => {
    const cost = averages(a.code);
    const before = added((a.basis ?? []).map(averages));
    const shareOf = (costSen: number, soldSen: number): number | null => (soldSen > 0 ? costSen / soldSen : null);
    const company = shareOf(sumOf(cost), sumOf(before)) ?? 0;
    return Object.fromEntries(Object.entries(now).map(([key, sen]) => [key, round(sen * (shareOf(ownOf(cost, key) ?? 0, ownOf(before, key) ?? 0) ?? company))]));
  };
  const { opex } = places;
  const opexTyped = opex ? ownOf(own, opex.code) ?? {} : {};
  const paysRate = (key: string): boolean => opex !== null && auto && ownOf(lines, opex.code) === undefined
    && ownOf(opexTyped, key) === undefined && (!inDepartment(key) || ownOf(opexTyped, places.department) === undefined);
  const averaged = (a: ForecastAccount): Parts => {
    if (opex && a.code === opex.code) return chargeParts(round((sumOf(base) * opexRateBp(opex, sumOf(base))) / 10000), base, places.others);
    const now = soldOfIts(a);
    if (!now) return usual(a.code);
    return { ...only(usual(a.code), (key) => !typedAt.has(key)), ...costOfSold(a, only(now, (key) => typedAt.has(key))) };
  };
  const weightsOf = (a: ForecastAccount): Parts => [soldOfIts(a) ?? (a.code === opex?.code ? base : {}), usual(a.code), averages(a.code)].find(anyIn) ?? {};
  const giveOut = (a: ForecastAccount, sen: number): Parts => splitByWeights(sen, weightsOf(a), ownOf(d.homes, a.code) ?? NO_DEPARTMENT);
  const withDepartments = (a: ForecastAccount, given: Parts, cells: TypedLine, basisSen: number): Parts => {
    let out = given;
    for (const [key, cell] of Object.entries(cells)) {
      const sen = workOut(cell, basisSen).amountSen;
      const theirs = [only(out, inDepartment), only(weightsOf(a), inDepartment)].find(anyIn);
      out = key === places.department ? { ...only(out, (k) => !inDepartment(k)), ...splitByWeights(sen, theirs, places.others) } : { ...out, [key]: sen };
    }
    return out;
  };

  const { at, close } = departmentBook(d.columns, []);
  const company: Array<ForecastLine & TypedMark> = [];
  for (const a of accounts) {
    const block = blockOfSection(a.section);
    if (!block) continue;
    const basis = basisOf(a);
    const wholeSen = basis(null);
    const put = (parts: ReadonlyMap<string, DepartmentPart>, whole: DepartmentPart, as: Pick<ForecastLine, 'keyed' | 'bySupplier'>): void => {
      const line = { code: a.code, name: a.name, section: a.section, block, keyed: as.keyed };
      for (const [key, p] of parts) at(key).lines.push({ ...line, bySupplier: [], amountSen: p.sen, bp: p.bp, basisSen: basis(key), typed: p.typed, systemSen: p.systemSen });
      company.push({ ...line, bySupplier: as.bySupplier, amountSen: whole.sen, bp: whole.bp, basisSen: wholeSen, typed: whole.typed, systemSen: whole.systemSen });
    };
    const cells = ownOf(typed, LINE_ID.account(a.code)) ?? {};
    if (isSalesAccount(a)) {
      const before = averages(a.code);
      const parts = partsAt(soldOn.get(a.code) ?? {}, before, only(cells, (_, c) => isAmountCell(c)), basis);
      const keyed = auto || typedAt.size === 0 ? 'average' : 'amount';
      if (parts.size > 0) put(parts, wholeAt(parts, undefined, sumOf(before), wholeSen), { keyed, bySupplier: [] });
      continue;
    }
    const cell = ownOf(lines, a.code);
    const byItself = auto ? averaged(a) : {};
    const asUsual = anyIn(byItself) ? { ...workOut({ amtSen: sumOf(byItself) }, wholeSen), keyed: 'average' as const } : null;
    const onActual = withSuppliers(cell ? workOut(cell, wholeSen) : asUsual, suppliers, a, wholeSen, purchases);
    const given = !onActual ? {} : onActual.keyed === 'average' ? byItself : giveOut(a, onActual.amountSen);
    const forOne = onActual?.keyed === 'suppliers' ? undefined : ownOf(own, a.code);
    const asGiven = forOne ? withDepartments(a, given, forOne, wholeSen) : given;
    const covered = opex?.covers.includes(a.code) === true;
    const system = covered ? only(asGiven, (key) => !paysRate(key)) : asGiven;
    const whole = ownOf(cells, WHOLE_COMPANY);
    const stands = whole ? giveOut(a, workOut(whole, wholeSen).amountSen) : system;
    const parts = partsAt(stands, stands, only(cells, (key) => key !== WHOLE_COMPANY), basis);
    if (parts.size === 0 && (!onActual || (covered && anyIn(asGiven))) && !whole) continue;
    put(parts, wholeAt(parts, whole, sumOf(system), wholeSen), { keyed: forOne ? 'amount' : onActual?.keyed ?? 'average', bySupplier: onActual?.bySupplier ?? [] });
  }

  const inAll = { fairs: [], lines: company, figures: [] };
  return { total: { salesSen: sumOf(all), ...inAll, totals: addedUp(inAll), events: 0, estimated: 0 }, ...chargedByPlace(close, d.between, places, all, base) };
}
