// ----------------------------------------------------------------------------
// cashFlowForecast — the Cash Flow's By month view with the forecasts (steps 2
// and 4 of the forecast port, owner 2026-11-24 「开始做第 2 步」「开始做第 4 步」;
// Hookka's three columns). Total leftmost as it is; every month after the
// current one, newest first, as its forecasts alone (Orders & bills | P&L
// forecast); then each month of the range as Actual | P&L forecast under the
// month's name. The running month (owner 2026-12-28 「做」) stands as Actual |
// Upcoming | Month total | P&L forecast: what was received and paid, what is
// still to come before it ends, the two added up (./cashFlowMonthTotal), and
// the forecast as it stood on its 1st. A forecast column IS the server's report
// for that month on the same tree, so its lines merge with the actual by id.
// Balance b/f and c/f: a month of the range starts from its own actual b/f;
// Upcoming from the bank as it stands; the month after the running one from
// Month total's c/f, in both forecasts; each later one from the same forecast's
// c/f the month before. Each column has its own % of the side's total, and the
// same columns stand in the Settlement / Deposit view and by debtor / creditor
// (owner 2026-12-21 「做」: whatever the Actual has).
// From the current month on the P&L forecast brings the customers' money in by
// the collection rates and pays the fairs' costs by the Forecast Performance
// (owner 2026-12-22, his model); the note says so, with the rates it used.
// ----------------------------------------------------------------------------

import { monthEnd } from '../../../lib/dateRangePresets';
import { fmtDate, fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import type { CashFlowForecast } from '../../../vendor/scm/lib/cash-flow-forecast-queries';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import type { LegendItem } from './ColumnLegend';
import { monthTotal } from './cashFlowMonthTotal';
import { monthName, type StatementColumn, type StatementLine } from './statementColumns';

export const ACTUAL_LABEL = 'Actual';
export const UPCOMING_LABEL = 'Upcoming';
export const MONTH_TOTAL_LABEL = 'Month total';
export const DOCS_LABEL = 'Orders & bills';
export const FORECAST_LABEL = 'P&L forecast';
/** A month's P&L forecast column. */
export const fpKey = (ym: string): string => `fp:${ym}`;
/** A month's Orders & bills column. */
export const fcKey = (ym: string): string => `fc:${ym}`;
/** What the running month has still to come. */
export const upKey = (ym: string): string => `up:${ym}`;
/** The running month's Actual and Upcoming added up. */
export const mtKey = (ym: string): string => `mt:${ym}`;
export const isMonthTotalKey = (key: string): boolean => key.startsWith('mt:');
/** A column the Forecast switch adds: its report stands under its own key, not its month's. */
export const isForecastKey = (key: string): boolean => /^(fp|fc|up|mt):/.test(key);

type Look = Pick<StatementColumn, 'mark' | 'tint'>;
const UPCOMING_LOOK: Look = { mark: 'gold', tint: 'upcoming' };
const MONTH_TOTAL_LOOK: Look = { mark: 'ink', tint: 'total' };
const DOCS_LOOK: Look = { mark: 'blue', tint: 'orders' };
const FORECAST_LOOK: Look = { mark: 'violet', tint: 'forecast' };

const LEGEND: readonly LegendItem[] = [
  { tint: null, label: ACTUAL_LABEL, says: 'money really received and paid' },
  { tint: 'upcoming', label: UPCOMING_LABEL, says: 'still to come in and go out before the month ends' },
  { tint: 'total', label: MONTH_TOTAL_LABEL, says: 'Actual + Upcoming; the next month starts from it' },
  { tint: 'orders', label: DOCS_LABEL, says: 'orders already taken and bills already in' },
  { tint: 'forecast', label: FORECAST_LABEL, says: 'by the Forecast P&L' },
];
/** The legend above the table while the forecasts show (owner 2026-12-22 「帮我用颜色区分吧」): the colour of each kind of
    column on it and, in a few words, where its money comes from. */
export const forecastLegend = (columns: readonly StatementColumn[]): LegendItem[] =>
  LEGEND.filter((it) => it.tint === null || columns.some((c) => c.tint === it.tint));

/** The By month columns with the forecasts beside each month, each kind of column in its colour. */
export function forecastColumns(months: StatementColumn[], forecast: CashFlowForecast): StatementColumn[] {
  const out: StatementColumn[] = months.filter((c) => c.kind !== 'period');
  const inRange = new Set(months.filter((c) => c.kind === 'period').map((c) => c.key));
  const docs = new Set((forecast.docs?.months ?? []).map((m) => m.month));
  const pnl = new Set(forecast.months.map((m) => m.month));
  const put = (key: string, label: string, at: Pick<StatementColumn, 'from' | 'to' | 'group'>, look: Look): void => {
    out.push({ key, label, kind: 'period', from: at.from, to: at.to, pct: true, group: at.group, ...look });
  };
  const later = [...new Set([...forecast.months, ...(forecast.docs?.months ?? [])].filter((m) => m.future && !inRange.has(m.month)).map((m) => m.month))].sort().reverse();
  for (const ym of later) {
    const at = { from: `${ym}-01`, to: monthEnd(`${ym}-01`), group: { key: ym, label: monthName(`${ym}-01`), sub: 'Forecast only' } };
    if (docs.has(ym)) put(fcKey(ym), DOCS_LABEL, at, DOCS_LOOK);
    if (pnl.has(ym)) put(fpKey(ym), FORECAST_LABEL, at, FORECAST_LOOK);
  }
  for (const c of months) {
    if (c.kind !== 'period') continue;
    const at = { from: c.from, to: c.to, group: { key: c.key, label: c.label, ...(c.sub ? { sub: c.sub } : {}) } };
    out.push({ ...c, label: ACTUAL_LABEL, group: at.group, mark: 'petrol' });
    if (forecast.current?.month === c.key) {
      put(upKey(c.key), UPCOMING_LABEL, at, UPCOMING_LOOK);
      put(mtKey(c.key), MONTH_TOTAL_LABEL, at, MONTH_TOTAL_LOOK);
    } else if (docs.has(c.key)) put(fcKey(c.key), DOCS_LABEL, at, DOCS_LOOK);
    put(fpKey(c.key), FORECAST_LABEL, at, FORECAST_LOOK);
  }
  return out;
}

function openedAt(r: RpReport, opening: number): RpReport {
  const closing = opening + r.totals.receiptsTotalSen - r.totals.paymentsTotalSen;
  const col = r.columns[0]?.code ?? 'FORECAST';
  return { ...r, opening: { [col]: opening }, totals: { ...r.totals, openingTotalSen: opening, closingTotalSen: closing, closing: { [col]: closing } } };
}

type ForecastMonth = { month: string; future: boolean; report: RpReport };

/** Each forecast column's report under its key, its balances run through: a month of the range from its actual b/f
    (when that month's actual is read); Upcoming from the bank as it stands; the month after the running one from Month
    total's c/f; any other later month from the same forecast's c/f the month before. */
export function rollForecast(forecast: CashFlowForecast, actual: Partial<Record<string, RpReport>>): Record<string, RpReport> {
  const out: Record<string, RpReport> = {};
  const now = forecast.current ?? null;
  let monthEnds: number | null = null;
  if (now) {
    const own = actual[now.month];
    const upcoming = openedAt(now.upcoming, own ? own.totals.closingTotalSen : now.balanceSen);
    monthEnds = upcoming.totals.closingTotalSen;
    out[upKey(now.month)] = upcoming;
    if (own) out[mtKey(now.month)] = monthTotal(own, upcoming);
  }
  const roll = (list: readonly ForecastMonth[], keyOf: (ym: string) => string): void => {
    const inOrder = [...list].sort((a, b) => a.month.localeCompare(b.month));
    let carry = now && monthEnds !== null && inOrder.every((m) => m.month > now.month) ? monthEnds : 0;
    for (const m of inOrder) {
      const own = m.future ? undefined : actual[m.month];
      const report = openedAt(m.report, own ? own.totals.openingTotalSen : carry);
      out[keyOf(m.month)] = report;
      carry = m.month === now?.month && monthEnds !== null ? monthEnds : report.totals.closingTotalSen;
    }
  };
  roll(forecast.months, fpKey);
  roll(forecast.docs?.months ?? [], fcKey);
  return out;
}

const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** The debtors and creditors of each control account in name order, as each column has them: merged, the ones only a
    forecast has would stand wherever their column put them. Every other line keeps its place. */
export function partiesInOrder(lines: StatementLine[]): StatementLine[] {
  const out: StatementLine[] = [];
  for (let i = 0; i < lines.length;) {
    const first = lines[i]!;
    let end = i + 1;
    while (first.kind === 'row' && first.code && end < lines.length && lines[end]!.kind === 'row' && lines[end]!.code === first.code && lines[end]!.depth === first.depth) end += 1;
    out.push(...(end - i > 1 ? lines.slice(i, end).sort((a, b) => byName.compare(a.label, b.label)) : [first]));
    i = end;
  }
  return out;
}

const after = (n: number): string => (n === 0 ? 'in the order month' : n === 1 ? 'a month after' : `${n} months after`);
const NAMES_SHOWN = 12;
const named = (names: string[]): string => `${names.slice(0, NAMES_SHOWN).join(', ')}${names.length > NAMES_SHOWN ? ` and ${names.length - NAMES_SHOWN} more` : ''}`;
const rm = (sen: number): string => `RM ${fmtSenPlain(sen)}`;

const onItsOwnRow = (byParty: boolean): string => (byParty ? '' : ' on its own row');
const howMany = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

function currentNote(c: NonNullable<CashFlowForecast['current']>, byParty: boolean): string[] {
  const month = ymName(c.month);
  const parts = [
    `Upcoming: what ${month} has still to bring in and pay out, as at ${fmtDate(c.asAt)}. Every supplier bill still owed and due by its end is counted as paid in it, one already past due${onItsOwnRow(byParty)}; so are the trade finance draws and repayments still to make, and the balances of the open orders to deliver from today to its end.`,
    `Where the month's forecast is more than what has been received or paid and what is in hand, the rest of it is still to come, and says so as an estimate; where more has moved than forecast, nothing is added.`,
    `Month total is Actual + Upcoming, and the next month opens from it. The month's own P&L forecast stays as it stood on its 1st, to compare with.`,
  ];
  if (c.passed.orders > 0) parts.push(`Not counted: ${howMany(c.passed.orders, 'open order')} whose delivery date has passed, ${rm(c.passed.sen)}.`);
  return parts;
}

function docsNote(d: NonNullable<CashFlowForecast['docs']>): string[] {
  const parts = [
    "Orders & bills: the money already in hand for the months after this one. An open order's unpaid balance comes in its delivery month.",
    'A supplier is paid what the books say it is owed — its newest bills — each on its planned day, else its due date, else its payment term.',
    'Salaries and the other Forecast P&L costs as in the P&L forecast, less the bills already counted. Capex & financing as keyed, and each loan, hire-purchase and tax instalment where nothing is keyed.',
  ];
  if (d.undated.length > 0) {
    const n = d.undated.reduce((s, u) => s + u.orders, 0);
    parts.push(`Open orders with no delivery date, in no month (${n}): ${d.undated.map((u) => `${u.orders} ordered in ${u.year}, ${rm(u.sen)}`).join('; ')}.`);
  }
  const { orders, orderSen, bills, billSen } = d.beyond;
  if (orders > 0) parts.push(`Delivery after the last month shown: ${howMany(orders, 'open order')}, ${rm(orderSen)}.`);
  if (bills > 0) parts.push(`Due after the last month shown: ${howMany(bills, 'bill')}, ${rm(billSen)}.`);
  if (d.flagged.length > 0) parts.push(`Bills timed a month later for want of a payment term (${d.flagged.length}): ${named(d.flagged)}.`);
  return parts;
}

function booksNote(b: NonNullable<CashFlowForecast['books']>, measured: CashFlowForecast['measured'], byParty: boolean): string[] {
  const month = monthName(b.asAt);
  const parts = [
    `From the books: the supplier bills owed, each on its planned day, else its due date, else its payment term — in ${month} those owed when it began (${b.bills}, ${rm(b.billSen)}), one already past that${onItsOwnRow(byParty)}; in a later month those still owed today. A month's other costs are less the bills already counted on the same account; ${ymName(b.payrollMonth)}'s payroll (${rm(b.payrollSen)}) is in ${month}.`,
  ];
  if (b.instalments > 0) {
    parts.push(`Loan, hire-purchase and tax instalments (${howMany(b.instalments, 'account')}, ${rm(b.instalmentSen)} a month): a third of what the bank paid from ${monthName(measured.from)} to ${monthName(measured.to)}, in every month Capex & financing keys nothing for them.`);
  }
  return parts;
}

function tfNote(t: NonNullable<CashFlowForecast['tf']>): string[] {
  const parts = t.facilities.map((x) => {
    const n = Math.round(x.tenorDays / 30);
    const plan = x.suppliers.length > 0 ? `; its planned draws pay ${named(x.suppliers)}, whose bills go by the payment term here, not by their due date` : '';
    return `Trade finance (${x.lender}): ${rm(x.owedNowSen)} owed today, each draw repaid on the due date typed on its payment voucher, else ${n === 1 ? 'a month' : `${n} months`} after it, with the interest typed there, else ${(x.rateBp / 100).toFixed(2)}% of the draw${plan}.`;
  });
  if (t.interestLeftOut.length > 0) parts.push(`The Forecast P&L's ${t.interestLeftOut.map((l) => `${l.code} ${l.name}`).join(', ')} is left out: the interest comes with each repayment.`);
  return parts;
}

/** A rate as the note says it: 63.6%. */
export const ratePct = (bp: number): string => `${(Math.round(bp / 10) / 10).toFixed(1)}%`;
const ymName = (ym: string): string => monthName(`${ym}-01`);
const nextYm = (ym: string): string => {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};
function monthRuns(months: readonly string[]): string {
  const runs: Array<{ first: string; last: string }> = [];
  for (const m of [...months].sort()) {
    const run = runs.at(-1);
    if (run && nextYm(run.last) === m) run.last = m;
    else runs.push({ first: m, last: m });
  }
  return runs.map((r) => (r.first === r.last ? ymName(r.first) : `${ymName(r.first)} to ${ymName(r.last)}`)).join(', ');
}

function salesNote(forecast: CashFlowForecast): string[] {
  const mix = forecast.receiptMix.map((p) => `${p.pct}% ${p.kind === 'DEP' ? 'as deposits' : 'as settlements'} ${after(p.months)}`).join(', ');
  const paid = `as the customers paid from ${monthName(forecast.measured.from)} to ${monthName(forecast.measured.to)}: ${mix}`;
  const c = forecast.collection;
  if (!c || c.months.length === 0) {
    return [`P&L forecast: the Forecast P&L as cash. Sales come in ${paid}.${c?.reason ? ` The collection rates are not used: ${c.reason}.` : ''}`];
  }
  const parts = [
    `P&L forecast: the Forecast P&L as cash. From ${ymName(c.from)} the customers' money comes in the month itself: the deposits are the month's new orders times the deposit rate, the settlements the month's Forecast P&L sales times the settlement rate.`,
  ];
  const onSales = c.months.filter((x) => x.onTypedSales).map((x) => x.month);
  if (onSales.length > 0) parts.push(`Where the Forecast P&L's sales are typed (${monthRuns(onSales)}), those sales stand for the month's new orders.`);
  const typed = c.months.flatMap((m) => [
    ...(m.depositTyped ? [`${ymName(m.month)} deposits ${ratePct(m.depositBp)}`] : []),
    ...(m.settlementTyped ? [`${ymName(m.month)} settlements ${ratePct(m.settlementBp)}`] : []),
  ]);
  const m = c.measured;
  if (m) {
    const dep = m.depositBp === null ? 'deposits not measured (no orders taken)' : `deposits ${ratePct(m.depositBp)} of the orders taken`;
    const bal = m.settlementBp === null ? 'settlements not measured (no sales booked)' : `settlements ${ratePct(m.settlementBp)} of the P&L's sales`;
    parts.push(`The rates are the actual Cash Flow's from ${monthName(m.from)} to ${monthName(m.to)}: ${dep}, ${bal}${typed.length > 0 ? `; typed in Collection rates: ${typed.join(', ')}` : ''}.`);
  }
  const counted = new Set(c.months.map((x) => x.month));
  if (forecast.months.some((x) => !counted.has(x.month))) parts.push(`Any other month's sales come in ${paid}.`);
  if (c.fairs) {
    parts.push("The fairs' costs are the Forecast Performance's, in place of those Forecast P&L lines: the rental and the event expenses paid in the fair month, the commission and the setup & dismantle transport a month later, the booth setup two months later.");
  }
  return parts;
}

/** What the forecast columns are, said under the table; `byParty`: the rows are the debtors and creditors. */
export function forecastNote(forecast: CashFlowForecast, byParty: boolean): string {
  const parts = [
    ...(byParty ? ["By debtor / creditor: an order's balance is on its customer's row, a bill and a supplier's part of a purchase on the supplier's; the forecast sales are one row, and what names no supplier stays on its account."] : []),
    ...(forecast.current ? currentNote(forecast.current, byParty) : []),
    ...(forecast.docs ? docsNote(forecast.docs) : []),
    ...salesNote(forecast),
    'Each supplier’s part of a purchase line is paid after its payment term; Other, a supplier without a term and a line no supplier billed lately, a month later.',
    ...(forecast.rebated.length > 0 ? [`The rebates of ${named(forecast.rebated)}, other income in the Forecast P&L, are not received as money: they come off what the supplier is paid for the month's purchases.`] : []),
    'Salaries are paid the month after; every other line in its month. Capex & financing keyed on this page is in its month, on its own account.',
    ...(forecast.books ? booksNote(forecast.books, forecast.measured, byParty) : []),
    'A month after this one shows the forecasts alone; its Balance b/f runs on from the month before.',
    ...(forecast.tf ? tfNote(forecast.tf) : []),
  ];
  if (forecast.nonCash.length > 0) parts.push(`Left out as moving no cash: ${forecast.nonCash.map((l) => `${l.code} ${l.name}`).join(', ')}.`);
  if (forecast.flagged.length > 0) {
    parts.push(`No payment term on the supplier, counted a month later (${forecast.flagged.length}): ${named(forecast.flagged.map((s) => s.name))}. Set the term on the supplier's page.`);
  }
  return parts.join(' ');
}
