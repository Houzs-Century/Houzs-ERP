// ----------------------------------------------------------------------------
// forecast-place-sold — Actual of a company that sells in its showrooms, place by
// place (owner 2026-12-29: 「Actual forecast 没有each showroom」): how each month's
// lines are told apart. The company's own figures are never moved by it.
//
// SALES. Each place's are worked out as the company's are (autoRevenue) and at its
// rates, from the place's own orders: the deposits of its new ones (typed for it on
// the Performance view, else its 3-month average), what the books took this month of
// its earlier ones and what they still owe, on the products it sells. The company's
// sales on each account are given out so that every place comes to its own, as near as
// the products it sells allow (fitted: by place, then by account, over and over). A month
// that is not worked out goes by the places' 3-month averages.
// PURCHASES go by the sales of their product. EVERY OTHER LINE goes by the places' usual
// shares; in a month kept to what is typed whose fairs take no orders, the fairs have
// none of it, as on the Performance view. What the other departments have stays theirs.
// ----------------------------------------------------------------------------

import { autoRevenue, type AutoHistory, type AutoInputs, type DriverGrid, type EffectiveForecast } from './forecast-auto';
import { added, anyIn, only, placeSales, sumOf, typedForOpen, typedPlaces, type Parts } from './forecast-places';
import { isAmountCell, isSalesAccount, ownOf, splitByWeights, type ForecastAccount, type ForecastPlaces, type TypedGrid } from './forecast-pnl';

/** What a place's orders are in the books: what this month booked of the earlier ones, and what the open ones owe. */
export type PlaceBook = Pick<AutoHistory, 'openBook'> & { bookedSen: number };
/** What the places' worked-out sales are made from: the sales typed for each on the Performance view, each one's monthly
    average of orders over the window (sales account → place → sen) and its earlier orders' books. */
export type PlacesSold = { typed: TypedGrid; averages: Record<string, Parts>; books: Record<string, PlaceBook> };
/** Where a company that sells in its showrooms sells, as Actual tells its selling `department` apart (ForecastPlaces): each
    place's column in the page's order, what names no place last; per account a month's average in sen by place, and the
    showroom it is kept to (`homes`), where it has one; what their worked-out sales are made from, null where no month is
    worked out. */
export type ActualPlaces = Pick<ForecastPlaces, 'sell' | 'fairs' | 'others' | 'department'> & {
  columns: Array<{ key: string; label: string }>; lines: Record<string, Parts>; homes: Record<string, string>; sold: PlacesSold | null;
};

const NO_BOOK: PlaceBook = { bookedSen: 0, openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 } };
const FITS = 60;

const ordersIn = (sold: PlacesSold, month: string, auto: boolean, accounts: readonly ForecastAccount[]): Map<string, Parts> =>
  placeSales({ typed: ownOf(sold.typed, month), averages: sold.averages, accounts, auto });
const productsOf = (place: string, sales: Iterable<readonly [string, Parts]>): Parts =>
  Object.fromEntries([...sales].map(([code, at]) => [code, Math.max(ownOf(at, place) ?? 0, 0)] as const));
const soldOn = (base: EffectiveForecast, month: string, code: string): number => {
  const cell = ownOf(ownOf(base.grid, month), code);
  return cell && isAmountCell(cell) ? cell.amtSen : 0;
};

function fitted(sales: Record<string, Parts>, ofAccount: Parts): Record<string, Parts> {
  const codes = Object.keys(sales).filter((code) => (ownOf(ofAccount, code) ?? 0) > 0 && sumOf(sales[code]!) > 0);
  const ofPlace = added(codes.map((code) => sales[code]!));
  const scale = sumOf(only(ofAccount, (code) => codes.includes(code))) / sumOf(ofPlace);
  let now = Object.fromEntries(codes.map((code) => [code, sales[code]!] as const));
  for (let i = 0; i < FITS; i += 1) {
    const placed = added(Object.values(now));
    now = Object.fromEntries(codes.map((code) => {
      const parts = Object.entries(now[code]!).map(([place, sen]) => [place, sen === 0 ? 0 : (sen * ofPlace[place]! * scale) / placed[place]!] as const);
      const whole = parts.reduce((s, [, sen]) => s + sen, 0);
      return [code, Object.fromEntries(parts.map(([place, sen]) => [place, (sen * ofAccount[code]!) / whole] as const))] as const;
    }));
  }
  return { ...sales, ...now };
}

function soldByPlace(sold: PlacesSold, base: EffectiveForecast, inputs: AutoInputs, accounts: readonly ForecastAccount[]): Map<string, Record<string, Parts>> {
  const months = base.revenue?.months ?? [];
  const codes = accounts.filter(isSalesAccount).map((a) => a.code);
  const company = new Map(months.map((r) => [r.month, Object.fromEntries(codes.map((code) => [code, Math.max(soldOn(base, r.month, code), 0)] as const))] as const));
  const taken = new Map(months.map((r) => [r.month, ordersIn(sold, r.month, base.autoMonths.includes(r.month), accounts)] as const));
  const places = new Set([...Object.keys(sold.books), ...[...taken.values()].flatMap((at) => [...at.values()].flatMap((p) => Object.keys(p)))]);
  const out = new Map(months.map((r) => [r.month, {} as Record<string, Parts>] as const));
  for (const place of places) {
    const partOf = new Map(months.map((r) => {
      const all = added([...taken.get(r.month)!.values()]);
      const whole = sumOf(all);
      return [r.month, whole > 0 ? Math.max(ownOf(all, place) ?? 0, 0) / whole : 0] as const;
    }));
    const book = ownOf(sold.books, place) ?? NO_BOOK;
    const drivers: DriverGrid = Object.fromEntries(months.map((r) => [
      r.month, { newOrdersSen: r.newOrdersSen * partOf.get(r.month)!, depositBp: r.depositBp, undatedBp: r.undatedBp },
    ]));
    const own = autoRevenue({
      ...inputs,
      history: {
        revenueByOrderMonth: [{ month: inputs.current, orderMonth: null, sen: book.bookedSen }],
        ordersByMonth: { [inputs.current]: (ownOf(inputs.history.ordersByMonth, inputs.current) ?? 0) * (partOf.get(inputs.current) ?? 0) },
        poolOwedAtStart: {}, lagSen: inputs.history.lagSen, openBook: book.openBook,
      },
    }, drivers, {});
    for (const { month, revenueSen } of own.months) {
      if (revenueSen <= 0) continue;
      const products = [productsOf(place, taken.get(month)!), productsOf(place, Object.entries(sold.averages)), company.get(month)!].find(anyIn) ?? {};
      const whole = sumOf(products);
      for (const [code, sen] of Object.entries(products)) if (sen > 0) (out.get(month)![code] ??= {})[place] = revenueSen * (sen / whole);
    }
  }
  return new Map([...out].map(([month, sales]) => [month, fitted(sales, company.get(month)!)] as const));
}

/** How each month of Actual is split: the shares as they are for a company not told apart by place, else each month's own way of
    telling its selling department apart. */
export function sharesByMonth<D extends { places: ActualPlaces | null }>(
  d: D, base: EffectiveForecast, inputs: AutoInputs | null, accounts: readonly ForecastAccount[],
): (month: string) => D {
  const { places } = d;
  if (!places) return () => d;
  const open = new Set([...places.sell, places.others]);
  const sold = places.sold && { ...places.sold, typed: Object.fromEntries(Object.entries(places.sold.typed).map(([m, typed]) => [m, typedForOpen(typed, open)] as const)) };
  const sales = sold && inputs ? soldByPlace(sold, base, inputs, accounts) : null;
  const noFairIn = (month: string): boolean => {
    if (!sold || base.autoMonths.includes(month) || typedPlaces(ownOf(sold.typed, month), accounts).size === 0) return false;
    return [...ordersIn(sold, month, false, accounts).values()].every((at) => (ownOf(at, places.fairs) ?? 0) === 0);
  };
  return (month) => {
    const lines = { ...places.lines };
    for (const [code, at] of Object.entries(sales?.get(month) ?? {})) {
      const sen = soldOn(base, month, code);
      if (sen !== 0) lines[code] = splitByWeights(sen, at, places.others);
    }
    const noFair = noFairIn(month);
    for (const a of accounts) {
      if (isSalesAccount(a)) continue;
      const ofProduct = added((a.basis ?? []).map((code) => ownOf(lines, code) ?? {}));
      const others = only(ownOf(lines, a.code) ?? {}, (key) => key !== places.fairs);
      if (anyIn(ofProduct)) lines[a.code] = ofProduct;
      else if (noFair && anyIn(others)) lines[a.code] = others;
    }
    return { ...d, places: { ...places, lines } };
  };
}
