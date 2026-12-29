// ----------------------------------------------------------------------------
// forecastActualView — what the Forecast P&L's Actual shows for one choice of
// department (owner 2026-12-21: 「然后actual P&L 也要有department P&L，总之forecast
// performance P&L有的actual这里也要有哦」): All departments, the company — the
// departments added up — or one department's part of every line; what its two
// boxes hold and what they say on hover, a line's and its suppliers'. A company
// that sells in its showrooms has them among its departments, each month told
// apart its own way (owner 2026-12-29: 「Actual forecast 没有each showroom」,
// vendor/shared/forecast-place-sold.ts). Pure; the arithmetic is
// vendor/shared/forecast-departments.ts, the server's copy byte for byte.
// ----------------------------------------------------------------------------

import { fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { autoLines, salesHome, splitSales, type AutoInputs, type EffectiveForecast, type LineProfile, type MonthRebate } from '../../vendor/shared/forecast-auto';
import { actualDepartmentMonth, withDepartments, type DepartmentShares } from '../../vendor/shared/forecast-departments';
import { sharesByMonth, type ActualPlaces } from '../../vendor/shared/forecast-place-sold';
import { keptInputs, type PastAt } from '../../vendor/shared/forecast-past';
import {
  boughtFrom, isAmountCell, isSalesAccount, monthFigures, ownOf,
  type DepartmentMonth, type ForecastAccount, type ForecastCell, type SupplierFigure, type SupplierPurchases, type TypedAs, type TypedLine,
} from '../../vendor/shared/forecast-pnl';
import type { ForecastDraft } from './forecastDraft';
import { ALL_DEPARTMENTS, type MonthView } from './forecastPerformanceView';
import { isPlace } from './forecastShowrooms';
import { fmtPctBeside } from './reports/FinanceGrid';
import { monthName } from './reports/statementColumns';

type Typed = Pick<ForecastDraft, 'grid' | 'sup' | 'departments'>;
/** A line of a month as Actual shows it for the choice of department. */
export type ActualLine = MonthView['lines'][number];

/** The months of Actual, the company's and each department's, with what is typed for single departments in them;
    `timedSales`: the months whose sales are still the worked-out ones; `rebates`: the suppliers' in the worked-out months. */
export function actualByDepartment(
  months: readonly string[], base: EffectiveForecast, typed: Typed, inputs: AutoInputs | null, accounts: ForecastAccount[], purchases: SupplierPurchases, shares: DepartmentShares,
): { months: Record<string, DepartmentMonth> } & Pick<EffectiveForecast, 'timedSales' | 'rebates'> {
  const counted = withDepartments(base, typed.grid, typed.departments, typed.sup, inputs, accounts, purchases, shares);
  const sharesOf = sharesByMonth(shares, base, inputs, accounts);
  return {
    months: Object.fromEntries(months.map((m) => [m, actualDepartmentMonth(
      ownOf(counted.grid, m) ?? {}, ownOf(typed.sup, m) ?? {}, ownOf(typed.departments, m) ?? {}, ownOf(counted.usual, m) ?? {}, accounts, purchases, sharesOf(m),
    )] as const)),
    timedSales: counted.timedSales, rebates: counted.rebates,
  };
}

/** The company's month on its own, for as long as how a line is split by department is not read. */
export function companyAlone(m: string, base: EffectiveForecast, typed: Typed, accounts: ForecastAccount[], purchases: SupplierPurchases): MonthView {
  const { salesSen, lines, totals } = monthFigures(ownOf(base.grid, m) ?? {}, ownOf(typed.sup, m) ?? {}, accounts, purchases);
  return {
    salesSen, baseSen: 0, events: 0, estimated: 0, fairs: [], figures: [], between: [],
    lines: lines.map((l) => ({ ...l, typed: null, systemSen: l.amountSen })), totals: { ...totals, betweenSen: 0 },
  };
}

/** Basis points as a box writes them: 1250 is 12.5. */
export const fmtBp = (bp: number): string => (bp / 100).toFixed(2).replace(/\.?0+$/, '');
/** The months averaged, by the first and the last. */
export const windowName = (months: readonly string[]): string => {
  const [first] = months;
  const last = months.at(-1);
  return first && last ? `${monthName(first)} – ${monthName(last)}` : 'the 3 whole months before this one';
};

/** A line's two boxes: how it is typed, what each holds typed, and the figure either shows in its place where it holds none. */
export type LineBoxes = { typed: TypedAs | null; amountSen: number | null; bp: number | null; shownSen: number | null; shownBp: number | null };
/** The boxes of a line; `cell`: what is typed on it for the company, on All departments (null on a department). */
export function lineBoxes(line: ActualLine | undefined, cell: ForecastCell | null): LineBoxes {
  if (!line) return { typed: null, amountSen: null, bp: null, shownSen: null, shownBp: null };
  const typed: TypedAs | null = line.typed ?? (cell ? (isAmountCell(cell) ? 'amount' : 'percent') : null);
  const holds = (as: TypedAs): boolean => typed === as || typed === 'mixed';
  return { typed, amountSen: holds('amount') ? line.amountSen : null, bp: holds('percent') ? line.bp : null, shownSen: line.amountSen, shownBp: line.bp };
}

const rebatePart = (name: string, bp: number, baseSen: number, sen: number): string =>
  (sen === 0 ? `no ${name} rebate on ${fmtSenPlain(baseSen)}` : `${name} rebate ${fmtBp(bp)}% of ${fmtSenPlain(baseSen)}, ${fmtSenPlain(sen)}`);
const rebateSays = (r: MonthRebate, over: string): string => (r.goodsSen === 0
  ? `${r.label}: nothing is bought from it this month, so no rebate.`
  : `${r.label}, on the ${fmtSenPlain(r.goodsSen)} of goods bought from it this month, accessories apart: `
    + `${[...(r.sponsorBp > 0 ? [rebatePart('sponsor', r.sponsorBp, r.sponsorBaseSen, r.sponsorSen)] : []), ...(r.salesTiers.length > 0 ? [rebatePart('sales', r.salesBp, r.salesBaseSen, r.salesSen)] : [])].join('; ')}. `
    + `What each is given on is its share of those goods over ${over}.`);

/** What a worked-out month has for a line with nothing typed on it: `sen`, and how it was got. */
export type WorkedOut = { sen: number; how: string };
/** The same for any line of a month whose sales work out at `revenueSen` and count at `salesSen`, with its suppliers' `rebates`. */
export function workedOut(
  revenueSen: number, salesSen: number, profile: LineProfile, rebates: readonly MonthRebate[], window: readonly string[], accounts: readonly ForecastAccount[],
): (a: ForecastAccount) => WorkedOut {
  const sales = splitSales(revenueSen, profile.salesWeights, salesHome(accounts));
  const lines = autoLines(salesSen, profile, false, null);
  const over = windowName(window);
  return (a) => {
    if (isSalesAccount(a)) return { sen: ownOf(sales, a.code) ?? 0, how: `Its part of the sales worked out above, as the books split them over ${over}.` };
    const on = rebates.filter((r) => r.account === a.code);
    if (on.length > 0) {
      const rest = ownOf(profile.averageSen, a.code) ?? 0;
      const beside = rest === 0 ? [] : [`The line's other bookings add ${fmtSenPlain(rest)}, their monthly average over ${over}.`];
      return { sen: on[0]!.lineSen, how: [...on.map((r) => rebateSays(r, over)), ...beside].join(' ') };
    }
    const c = ownOf(lines, a.code);
    const bp = ownOf(profile.bp, a.code);
    return {
      sen: c && isAmountCell(c) ? c.amtSen : 0,
      how: bp === undefined ? `Its monthly average over ${over}.` : `${fmtBp(bp)}% of the month's sales, as over ${over}.`,
    };
  };
}

/** The same for a month switched off whose places' sales are typed on the Performance view (`placed`, by sales account): its
    sales lines, and no other. */
export function workedSales(revenueSen: number, placed: Readonly<Record<string, number>>, accounts: readonly ForecastAccount[]): (a: ForecastAccount) => WorkedOut | null {
  const sales = splitSales(revenueSen, placed, salesHome(accounts));
  return (a) => (isSalesAccount(a) ? { sen: ownOf(sales, a.code) ?? 0, how: "Its part of the sales worked out above, by the products' sales typed on Performance." } : null);
}

/** A forecast kept before the showrooms had their own pages, on theirs. */
export const keptAsOne = (over: string): string => `The forecast kept has the showrooms and Exhibition as one: each has its usual share of it here, as over ${over}.`;

type Columns = DepartmentShares['columns'];
const typedFor = (columns: Columns, cells: TypedLine): string => `Typed for ${columns.filter((c) => c.key in cells).map((c) => c.label).join(', ')}`;
const averagedOn = (lines: DepartmentShares['lines'] | undefined, code: string): boolean => Object.values(ownOf(lines, code) ?? {}).some((v) => v !== 0);
const placeSays = (places: ActualPlaces, a: ForecastAccount, bySales: boolean, over: string): string => {
  if (isSalesAccount(a) && bySales && places.sold) {
    return 'by its own orders: the deposits of its new ones, as typed for it on Performance or at their 3-month average, and what its earlier ones still owe';
  }
  if (a.basis && a.basis.length > 0) return 'by its own sales of the product';
  return averagedOn(places.lines, a.code)
    ? `by what each place had of the line over ${over}`
    : `as nothing was booked on it for any place over ${over}: it goes to the showroom Finance keeps the account to, else to Others`;
};

/** What a line's figure says on hover: typed, for whom and what stands there otherwise; not typed, where it comes from.
    `cell` and `cells`: what is typed on the line for the company and for single departments, `columns` their names; `companySen`:
    the company's figure the department has its part of; `worked`: the month's worked-out figure for it, null in a month that takes
    none; `bySales`: whether the month's sales are worked out from the orders. */
export function lineTitle(p: {
  line: ActualLine | undefined; account: ForecastAccount; dept: string; cell: ForecastCell | null; cells: TypedLine; columns: Columns; companySen: number;
  worked: WorkedOut | null; bySales: boolean; shares: DepartmentShares | null; canType: boolean;
}): string | null {
  if (!p.line) return null;
  const { typed, systemSen } = p.line;
  const goBack = p.worked && isSalesAccount(p.account) ? "Empty the month's sales lines to go back to it." : 'Empty the box to go back to it.';
  const say = (...parts: Array<string | null>): string => parts.filter(Boolean).join(' ');
  const ifTyping = (text: string): string | null => (p.canType ? text : null);
  if (p.dept !== ALL_DEPARTMENTS) {
    if (typed) return say(`Typed. Its part of the company's figure is ${fmtSenPlain(systemSen)}.`, ifTyping(goBack));
    const over = windowName(p.shares?.months ?? []);
    const places = p.shares?.places ?? null;
    if (isPlace(places, p.dept)) return `Its part of the company's ${fmtSenPlain(p.companySen)}, ${placeSays(places, p.account, p.bySales, over)}.`;
    return averagedOn(p.shares?.lines, p.account.code)
      ? `Its part of the company's ${fmtSenPlain(p.companySen)}, as the Department P&L's Actual split the line over ${over}.`
      : `All of the company's: nothing was booked on the line over ${over}, so it goes to its own department.`;
  }
  if (typed) {
    const whose = typedFor(p.columns, p.cells);
    if (p.cell) return say(`${whose}, over the ${fmtSenPlain(systemSen)} typed for the company.`, ifTyping('Empty the box to take both off.'));
    return p.worked ? say(`${whose}. The system's figure is ${fmtSenPlain(systemSen)}.`, ifTyping(goBack)) : say(`${whose}.`, ifTyping('Empty the box to take it off.'));
  }
  if (!p.worked) return null;
  return p.cell ? say(`Typed. The system's figure is ${fmtSenPlain(p.worked.sen)}.`, ifTyping(goBack)) : p.worked.how;
}

const partSays = (code: string, supplierId: string, purchases: SupplierPurchases): string => {
  const bought = boughtFrom(purchases, code);
  const sen = ownOf(bought, supplierId) ?? 0;
  const whole = Object.values(bought).reduce((s, v) => s + v, 0);
  return `Its part of the line: ${fmtPctBeside((sen / whole) * 100)} of what was bought on it over ${windowName(purchases.months)} (${fmtSenPlain(sen)} of ${fmtSenPlain(whole)}).`;
};

/** What a supplier's figure under a purchase line says on hover: its part, by what was bought from it lately; typed, what
    stands there otherwise (`all`: on All departments, where it is typed). */
export function supplierTitle(p: { figure: SupplierFigure | undefined; code: string; purchases: SupplierPurchases; all: boolean; canType: boolean }): string | null {
  const { figure, code, purchases } = p;
  if (!figure) return null;
  const say = (text: string, ifTyping: string): string => (p.canType ? `${text} ${ifTyping}` : text);
  if (figure.keyed === 'share') return say(partSays(code, figure.supplierId, purchases), 'Type RM or % to replace it.');
  if (!p.all) return 'Its part of what is typed for the supplier on All departments.';
  if (figure.shareSen === 0) return say('Typed.', 'Empty the box to take it off.');
  return say(`Typed. Its part, by what was bought over ${windowName(purchases.months)}, is ${fmtSenPlain(figure.shareSen)}.`, 'Empty the box to go back to it.');
}

/** The same in the panel a figure opens: how it is typed, or its part and what was bought from it month by month. */
export function supplierHow(p: { figure: SupplierFigure; code: string; purchases: SupplierPurchases; all: boolean }): string {
  const { figure, code, purchases, all } = p;
  if (figure.keyed !== 'share') return !all ? 'Typed on All departments.' : figure.keyed === 'percent' && figure.bp !== null ? `Typed as ${fmtBp(figure.bp)}%.` : 'Typed.';
  const byMonth = ownOf(ownOf(purchases.lines, code), figure.supplierId) ?? {};
  return `${partSays(code, figure.supplierId, purchases)} ${purchases.months.map((m) => `${monthName(m)} ${fmtSenPlain(ownOf(byMonth, m) ?? 0)}`).join(', ')}.`;
}

/** What each line of a month gone by is with nothing typed on it: as kept, one that moves with the sales at its kept share of
    `salesSen`, the month's sales with what is typed. */
export function keptAt(kept: DepartmentMonth, salesSen: number, at: PastAt): (code: string) => number {
  const { sales, profile } = keptInputs(kept, at);
  const lines = { ...autoLines(salesSen, profile, false, null), ...sales };
  return (code) => {
    const c = ownOf(lines, code);
    return c && isAmountCell(c) ? c.amtSen : 0;
  };
}

/** What a typed figure says of what it stands over, `sen`. */
export const typedOver = (what: string, sen: number, canType: boolean): string => {
  if (!canType) return sen === 0 ? `${what}.` : `${what}, over ${fmtSenPlain(sen)}.`;
  return sen === 0 ? `${what}. Empty the box to take it off.` : `${what}. Empty the box to go back to ${fmtSenPlain(sen)}.`;
};

/** What a line's figure in a month gone by says on hover (owner 2026-12-23), where a forecast was kept for it: how that came to
    be (`how`), its part of the company's, moved by the sales typed, or typed and what it goes back to. `cell`, `cells` and
    `columns` as in lineTitle; `keptSen` the line as kept, `backSen` with nothing typed on it (keptAt); `apart`: whether it was
    kept with the places as the one department they are. */
export function pastTitle(p: {
  line: ActualLine | undefined; dept: string; cell: ForecastCell | null; cells: TypedLine; columns: Columns; companySen: number; shares: DepartmentShares | null;
  keptSen: number; backSen: number; how: string; apart: boolean; canType: boolean;
}): string | null {
  if (!p.line) return null;
  const { typed, systemSen } = p.line;
  if (p.dept !== ALL_DEPARTMENTS) {
    if (typed) return typedOver('Typed', systemSen, p.canType);
    const part = `Its part of the company's ${fmtSenPlain(p.companySen)}`;
    return p.apart && isPlace(p.shares?.places ?? null, p.dept)
      ? `${part}. ${keptAsOne(windowName(p.shares?.months ?? []))}`
      : `${part}, split as in the forecast kept.`;
  }
  if (typed) {
    const whose = typedFor(p.columns, p.cells);
    if (!p.cell) return typedOver(whose, systemSen, p.canType);
    return `${whose}, over the ${fmtSenPlain(systemSen)} typed for the company.${p.canType ? ' Empty the box to take both off.' : ''}`;
  }
  if (p.cell) return typedOver('Typed', p.backSen, p.canType);
  return p.line.amountSen === p.keptSen ? p.how : `It follows the sales typed on this month, at the share of them it had. The forecast kept had ${fmtSenPlain(p.keptSen)}.`;
}

/** The same for a supplier's figure under a purchase line of such a month. */
export function pastSupplierTitle(p: { figure: SupplierFigure | undefined; all: boolean; canType: boolean }): string | null {
  const { figure } = p;
  if (!figure) return null;
  if (figure.keyed === 'share') return `Its part of the line, shared out as in the forecast kept.${p.canType ? ' Type RM or % to replace it.' : ''}`;
  return p.all ? typedOver('Typed', figure.shareSen, p.canType) : 'Its part of what is typed for the supplier on All departments.';
}
