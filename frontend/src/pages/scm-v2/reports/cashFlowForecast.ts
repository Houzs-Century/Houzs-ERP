// ----------------------------------------------------------------------------
// cashFlowForecast — the Cash Flow's By month view with the forecasts (steps 2
// and 4 of the forecast port, owner 2026-11-24 「开始做第 2 步」「开始做第 4 步」;
// Hookka's three columns). Total leftmost as it is; every month after the
// current one, newest first, as its forecasts alone; then each month of the
// range as Actual | Orders & bills | P&L forecast under the month's name — the
// Orders & bills column from the current month on. A forecast column IS the
// server's report for that month on the same tree, so its lines merge with the
// actual by id. Balance b/f and c/f run through each forecast on its own: a
// month of the range starts from its own actual b/f; a later month from the
// same forecast's c/f the month before. Each column has its own % of the side's
// total, and the same columns stand in the Settlement / Deposit view and by
// debtor / creditor (owner 2026-12-21 「做」: whatever the Actual has).
// From the current month on the P&L forecast brings the customers' money in by
// the collection rates and pays the fairs' costs by the Forecast Performance
// (owner 2026-12-22, his model); the note says so, with the rates it used.
// ----------------------------------------------------------------------------

import { monthEnd } from '../../../lib/dateRangePresets';
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import type { CashFlowForecast } from '../../../vendor/scm/lib/cash-flow-forecast-queries';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import type { LegendItem } from './ColumnLegend';
import { monthName, type StatementColumn, type StatementLine } from './statementColumns';

export const ACTUAL_LABEL = 'Actual';
export const DOCS_LABEL = 'Orders & bills';
export const FORECAST_LABEL = 'P&L forecast';
/** A month's P&L forecast column. */
export const fpKey = (ym: string): string => `fp:${ym}`;
/** A month's Orders & bills column. */
export const fcKey = (ym: string): string => `fc:${ym}`;
export const isForecastKey = (key: string): boolean => key.startsWith('fp:') || key.startsWith('fc:');

const DOCS_LOOK = { mark: 'blue', tint: 'orders' } as const satisfies Pick<StatementColumn, 'mark' | 'tint'>;
const FORECAST_LOOK = { mark: 'violet', tint: 'forecast' } as const satisfies Pick<StatementColumn, 'mark' | 'tint'>;

/** The legend above the table while the forecasts show (owner 2026-12-22 「帮我用颜色区分吧」): each column's colour and,
    in a few words, where its money comes from. */
export const FORECAST_LEGEND: readonly LegendItem[] = [
  { tint: null, label: ACTUAL_LABEL, says: 'money really received and paid' },
  { tint: 'orders', label: DOCS_LABEL, says: 'orders already taken and bills already in' },
  { tint: 'forecast', label: FORECAST_LABEL, says: 'by the Forecast P&L' },
];

/** The By month columns with the forecasts beside each month, each forecast in its colour. */
export function forecastColumns(months: StatementColumn[], forecast: CashFlowForecast): StatementColumn[] {
  const out: StatementColumn[] = months.filter((c) => c.kind !== 'period');
  const inRange = new Set(months.filter((c) => c.kind === 'period').map((c) => c.key));
  const docs = new Set((forecast.docs?.months ?? []).map((m) => m.month));
  const pnl = new Set(forecast.months.map((m) => m.month));
  const later = [...new Set([...forecast.months, ...(forecast.docs?.months ?? [])].filter((m) => m.future && !inRange.has(m.month)).map((m) => m.month))].sort().reverse();
  for (const ym of later) {
    const at = { kind: 'period' as const, from: `${ym}-01`, to: monthEnd(`${ym}-01`), pct: true, group: { key: ym, label: monthName(`${ym}-01`), sub: 'Forecast only' } };
    if (docs.has(ym)) out.push({ key: fcKey(ym), label: DOCS_LABEL, ...at, ...DOCS_LOOK });
    if (pnl.has(ym)) out.push({ key: fpKey(ym), label: FORECAST_LABEL, ...at, ...FORECAST_LOOK });
  }
  for (const c of months) {
    if (c.kind !== 'period') continue;
    const group = { key: c.key, label: c.label, ...(c.sub ? { sub: c.sub } : {}) };
    out.push({ ...c, label: ACTUAL_LABEL, group, mark: 'petrol' });
    if (docs.has(c.key)) out.push({ key: fcKey(c.key), label: DOCS_LABEL, kind: 'period', from: c.from, to: c.to, pct: true, group, ...DOCS_LOOK });
    out.push({ key: fpKey(c.key), label: FORECAST_LABEL, kind: 'period', from: c.from, to: c.to, pct: true, group, ...FORECAST_LOOK });
  }
  return out;
}

type ForecastMonth = { month: string; future: boolean; report: RpReport };

/** Each forecast month's report keyed by its column, its balances run through:
    a month of the range from its actual b/f (when that month's actual is read),
    a later month from the same forecast's c/f the month before. */
export function rollForecast(forecast: CashFlowForecast, actual: Partial<Record<string, RpReport>>): Record<string, RpReport> {
  const out: Record<string, RpReport> = {};
  const roll = (list: readonly ForecastMonth[], keyOf: (ym: string) => string): void => {
    let carry = 0;
    for (const m of [...list].sort((a, b) => a.month.localeCompare(b.month))) {
      const own = m.future ? undefined : actual[m.month];
      const opening = own ? own.totals.openingTotalSen : carry;
      const t = m.report.totals;
      const closing = opening + t.receiptsTotalSen - t.paymentsTotalSen;
      const col = m.report.columns[0]?.code ?? 'FORECAST';
      out[keyOf(m.month)] = {
        ...m.report,
        opening: { [col]: opening },
        totals: { ...t, openingTotalSen: opening, closingTotalSen: closing, closing: { [col]: closing } },
      };
      carry = closing;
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

function docsNote(d: NonNullable<CashFlowForecast['docs']>, byParty: boolean): string[] {
  const month = monthName(d.asAt);
  const parts = [
    `Orders & bills: the money already in hand. An open order's unpaid balance comes in its delivery month; one whose delivery date had passed is in ${month}${onItsOwnRow(byParty)}.`,
    `A supplier is paid what the books say it is owed — its newest bills — each on its planned day, else its due date, else its payment term; a bill already past that is in ${month}${onItsOwnRow(byParty)}.`,
    `Last month's payroll as the books hold it; later salaries and the other Forecast P&L costs as in the P&L forecast, less the bills already counted. Capex & financing as keyed, and each loan, hire-purchase and tax instalment where nothing is keyed. ${month} is as it stood on its 1st; a later month is from today's orders and bills.`,
  ];
  if (d.undated.length > 0) {
    const n = d.undated.reduce((s, u) => s + u.orders, 0);
    parts.push(`Open orders with no delivery date, in no month (${n}): ${d.undated.map((u) => `${u.orders} ordered in ${u.year}, ${rm(u.sen)}`).join('; ')}.`);
  }
  const { orders, orderSen, bills, billSen } = d.beyond;
  if (orders > 0) parts.push(`Delivery after the last month shown: ${orders} open order${orders === 1 ? '' : 's'}, ${rm(orderSen)}.`);
  if (bills > 0) parts.push(`Due after the last month shown: ${bills} bill${bills === 1 ? '' : 's'}, ${rm(billSen)}.`);
  if (d.flagged.length > 0) parts.push(`Bills timed a month later for want of a payment term (${d.flagged.length}): ${named(d.flagged)}.`);
  return parts;
}

function booksNote(b: NonNullable<CashFlowForecast['books']>, measured: CashFlowForecast['measured'], byParty: boolean): string[] {
  const month = monthName(b.asAt);
  const parts = [
    `From the books: the supplier bills owed when ${month} began (${b.bills}, ${rm(b.billSen)}), each on its planned day, else its due date, else its payment term, one already past that in ${month}${onItsOwnRow(byParty)}, a month's other costs less the bills already counted on the same account; ${monthName(`${b.payrollMonth}-01`)}'s payroll (${rm(b.payrollSen)}) in ${month}.`,
  ];
  if (b.instalments > 0) {
    parts.push(`Loan, hire-purchase and tax instalments (${b.instalments} account${b.instalments === 1 ? '' : 's'}, ${rm(b.instalmentSen)} a month): a third of what the bank paid from ${monthName(measured.from)} to ${monthName(measured.to)}, in every month Capex & financing keys nothing for them.`);
  }
  return parts;
}

function tfNote(t: NonNullable<CashFlowForecast['tf']>): string[] {
  const parts = t.facilities.map((x) => {
    const n = Math.round(x.tenorDays / 30);
    const plan = x.suppliers.length > 0 ? `; its planned draws pay ${named(x.suppliers)}` : '';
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
    ...(forecast.docs ? docsNote(forecast.docs, byParty) : []),
    ...salesNote(forecast),
    'Each supplier’s part of a purchase line is paid after its payment term; Other, a supplier without a term and a line no supplier billed lately, a month later.',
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
