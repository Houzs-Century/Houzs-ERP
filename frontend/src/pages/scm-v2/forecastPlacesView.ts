// ----------------------------------------------------------------------------
// forecastPlacesView — what the Forecast P&L's Performance view says of a company
// that sells in its showrooms, told apart by place (owner 2026-12-28: 「performance
// 要by each showroom + exhibition， 每个地方的sales 不一样，each showroom 类似each
// event」): where a line may be typed, what each figure says on hover, what its % is
// of. Pure; the arithmetic is vendor/shared/forecast-places.ts, the page
// ForecastPlaces.tsx.
// ----------------------------------------------------------------------------

import { fmtMoneySen } from '../../../../shared/src/vendor/shared/format';
import { isSalesAccount, ownOf, type ForecastAccount, type ForecastDepartments, type ForecastPlaces, type TypedLine } from '../../vendor/shared/forecast-pnl';
import { atSecondRate, opexRateBp, type OpexRate } from '../../vendor/shared/opex-rate';
import type { ShowroomUnit } from '../../vendor/scm/lib/department-queries';
import { namesOf } from './departmentPnlPage';
import { rateText } from './departmentPnlParts';
import { typedOver, type ActualLine } from './forecastActualView';
import { ALL_DEPARTMENTS, departmentHint } from './forecastPerformanceView';
import { isPlace } from './forecastShowrooms';
import { monthName } from './reports/statementColumns';

const byProduct = (a: ForecastAccount): boolean => a.basis !== undefined && a.basis.length > 0;

/** Whether a line may be typed for a column (or All departments): the sales, on a product's line (`products`) for a place that
    sells; any other line anywhere but on showrooms added up, where it is typed for each. */
export const mayType = (a: ForecastAccount, on: string, places: ForecastPlaces, products: ReadonlySet<string>): boolean =>
  on !== places.department && (!isSalesAccount(a) || (products.has(a.code) && places.sell.includes(on)));

type Where = Pick<ForecastPlaces, 'sell' | 'others' | 'department'>;
/** Whether a column's % is of its own sales: a place's that sells, or showrooms' added up; any other's is of the company's. */
export const onItsSales = (on: string, places: Where): boolean => places.sell.includes(on) || on === places.department;

/** What a % on a line is of, where that is not the company's sales. */
export function pctOfWhat(a: ForecastAccount, on: string, places: ForecastPlaces): string | null {
  const here = onItsSales(on, places);
  if (byProduct(a)) return `% of ${here ? 'the sales of the product here' : "the product's sales"}: ${a.basis!.join(' + ')}`;
  return here ? '% of its own sales' : on === ALL_DEPARTMENTS ? null : "% of the company's sales";
}

function salesSay({ on, typed, typedAt, auto, over, columns, canType }: {
  on: string; typed: boolean; typedAt: ReadonlySet<string>; auto: boolean; over: string; columns: ForecastDepartments['columns']; canType: boolean;
}): string {
  if (on === ALL_DEPARTMENTS) {
    if (typedAt.size === 0) return `The places added up: the orders taken at each, averaged over ${over}.`;
    if (!auto) return 'The places added up, as typed for each.';
    return `The places added up: as typed for ${columns.filter((c) => typedAt.has(c.key)).map((c) => c.label).join(', ')}; the orders taken at any other, averaged over ${over}.`;
  }
  if (typed) return `Typed.${canType && auto ? ' With no sales typed here for the month, they are back at their 3-month average.' : ''}`;
  const once = auto ? 'any sales are typed here for the month, only what is typed counts here' : "any place's sales are typed for the month, only what is typed counts: Auto is off on Actual";
  return `The orders taken here, averaged over ${over}.${canType ? ` Once ${once}.` : ''}`;
}

/** Whether a line is the one operating and logistics are on, at the month's rate (owner 2026-12-29). */
export const isOpex = (a: ForecastAccount, places: ForecastPlaces): boolean => a.code === places.opex?.code;

const opexSays = (opex: OpexRate, companySen: number, all: boolean): string => {
  const why = atSecondRate(opex, companySen) ? `, the company selling more than ${fmtMoneySen(opex.above!.sen).replace(/\.00$/, '')} in the month` : '';
  return `Operating and logistics at ${rateText(opexRateBp(opex, companySen))}% of ${all ? "the month's" : 'its own'} sales excluding service${why}: the rate under Settings on the Department P&L's Performance.`;
};

/** What a figure says on hover. `on`: the column it is in, or All departments; `cells`: what is typed on the view on the line
    that month, `onActual` what Actual has typed on it for single departments; `typedAt`: the places with sales typed that
    month; `auto`: whether it takes the averages; `over`: the months averaged; `companySen`: what the company sells in it
    excluding service. */
export function placeSays(p: {
  line: ActualLine; account: ForecastAccount; on: string; cells: TypedLine; onActual: TypedLine; typedAt: ReadonlySet<string>; auto: boolean; over: string;
  columns: ForecastDepartments['columns']; canType: boolean; places: ForecastPlaces; companySen: number;
}): string {
  const { line, account, on, cells, onActual, typedAt, over, columns, canType, places, companySen } = p;
  const all = on === ALL_DEPARTMENTS;
  if (isSalesAccount(account)) return salesSay({ ...p, typed: line.typed !== null });
  if (line.typed) {
    const whose = all ? columns.filter((c) => c.key in cells).map((c) => c.label).join(', ') : '';
    if (whose === '') return typedOver('Typed', line.systemSen, canType);
    if (ownOf(cells, ALL_DEPARTMENTS) === undefined) return typedOver(`Typed for ${whose}`, line.systemSen, canType);
    return `Typed for ${whose}, over the figure typed on All departments.${canType ? ' Empty the box to take both off.' : ''}`;
  }
  if (ownOf(cells, ALL_DEPARTMENTS) !== undefined) return 'Its part of the figure typed on All departments.';
  const opex = isOpex(account, places) ? places.opex : null;
  if (line.keyed === 'average') {
    if (opex) return opexSays(opex, companySen, all);
    if (byProduct(account) && typedAt.has(on)) return `The cost of the sales typed here for the product, at the share of its sales it was over ${over}.`;
    if (byProduct(account) && all && typedAt.size > 0) return `The places added up: the cost of the sales typed, at the share of them it was over ${over}; any other place's monthly average.`;
    return `Its monthly average over ${over}, not keyed on Actual.`;
  }
  if (all) return line.keyed === 'suppliers' ? 'As keyed on Actual, for its suppliers.' : 'As keyed on Actual.';
  if (on in onActual) return 'As keyed on Actual for this department.';
  return `Its part of what is keyed on Actual, by ${opex ? "each place's sales excluding service" : byProduct(account) ? "each place's sales of the product" : `each one's usual share over ${over}`}.`;
}

/** What a figure of showrooms added up says on hover: of these (`of`), whose is typed. */
export function addedSay(of: readonly ShowroomUnit[], typed: (key: string) => boolean): string {
  const own = of.filter((u) => typed(u.key));
  const added = `${namesOf(of, ' + ')}, added up`;
  return own.length === 0 ? `${added}.` : `${added}: as typed for ${namesOf(own, ', ')}${own.length === of.length ? '' : '; any other as it stands'}.`;
}
/** The same on this view, whose sales are the orders' averages where none are typed (`typedAt`: the places with any typed). */
export function showroomsSay({ account, of, cells, typedAt, over }: { account: ForecastAccount; of: readonly ShowroomUnit[]; cells: TypedLine; typedAt: ReadonlySet<string>; over: string }): string {
  if (!isSalesAccount(account)) return addedSay(of, (key) => key in cells);
  const own = of.filter((u) => typedAt.has(u.key));
  const added = `${namesOf(of, ' + ')}, added up`;
  if (own.length === 0) return `${added}: the orders taken at each, averaged over ${over}.`;
  return `${added}: as typed for ${namesOf(own, ', ')}${own.length === of.length ? '' : `; the orders taken at any other, averaged over ${over}`}.`;
}

/** Whether a figure not typed stands at a 3-month average. */
export const isAveraged = (line: ActualLine | undefined, cells: TypedLine): boolean => line?.keyed === 'average' && ownOf(cells, ALL_DEPARTMENTS) === undefined;

/** What the department bar says of the choice on Actual, where a place has its part of the company's figures (owner 2026-12-29). */
export function actualHint(on: string, places: Where | null, canType: boolean): string {
  if (!isPlace(places, on)) return departmentHint(on, canType);
  if (!places.sell.includes(on)) return placeHint(on, places, canType);
  const its = "Its part of the company's figures: its sales follow the orders typed for it on Performance, and every % is of its own sales.";
  return canType ? `Typed for this place only. ${its}` : its;
}

/** What the department bar says of the choice. */
export function placeHint(on: string, places: Where, canType: boolean): string {
  if (on === ALL_DEPARTMENTS) {
    return canType
      ? "All departments is the places and departments added up. Type each place's sales under the product's line; any other figure typed here is the company's, given out to them."
      : 'The company: its places and departments added up.';
  }
  if (places.sell.includes(on)) {
    return canType
      ? 'Typed for this place only: it sells what is typed here, or its 3-month average while nothing is. Every % is of its own sales.'
      : 'Its own sales, its part of every line and what it pays the other departments. Every % is of its own sales.';
  }
  if (on === places.department) {
    return `The showrooms ticked, side by side in every month, then their Total.${canType ? ' Type each one’s figures in its own column; tick one alone for its page.' : ''} A showroom’s % is of its own sales.`;
  }
  if (on === places.others) return `What names no place.${canType ? ' Typed for it only.' : ''} Every % is of the company's sales.`;
  return departmentHint(on, canType);
}

/** Which of the months count only what is typed, by Auto on Actual; null where none does. */
export function keptToTyped(months: readonly string[], autoFill: Readonly<Record<string, boolean>>): string | null {
  const off = months.filter((m) => autoFill[m] === false);
  return off.length === 0 ? null : `Auto is off on Actual for ${off.map(monthName).join(', ')}: only what is typed counts there, on Actual or here. Their sales stand at the averages until any place's are typed.`;
}
