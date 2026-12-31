import type { AgingReportData } from '../../../vendor/scm/lib/aging-queries';
import type { DashboardPeriod } from '../../../vendor/scm/lib/dashboard-queries';
import { pctBaseOf } from '../../../vendor/scm/lib/dashboard-queries';
import type { OnTimeData } from '../../../vendor/scm/lib/on-time-queries';
import { monthBefore, monthLabel, pctOfBase } from '../../../vendor/scm/lib/report-monthly';
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { inBooks, type OwedRow, type Reading, type SalesTable } from './boardReportModel';
import type { BoardBalance, BoardDelivery, BoardPnl, BoardPurchasing, BoardService } from './boardReportSources';

const rm = (sen: number): string => `RM\u00a0${fmtSenPlain(Math.abs(sen))}`;
const result = (sen: number): string => `a net ${sen < 0 ? 'loss' : 'profit'} of ${rm(sen)}`;
const count = (n: number, one: string, many: string): string => `${n.toLocaleString('en-MY')} ${n === 1 ? one : many}`;

const moved = (now: number, then: number, thenLabel: string): string => {
  const pct = pctOfBase(now - then, Math.abs(then));
  if (pct === null) return '';
  return pct === 0 ? `, level with ${thenLabel}` : `, ${Math.abs(pct).toFixed(1)}% ${pct > 0 ? 'more' : 'less'} than ${thenLabel}`;
};

/** A page's sentence, or null while (or because) its figures are not there: a sentence is never made from a figure not read. */
export const sentenceOf = <T>(r: Reading<T>, say: (data: T) => string | null): string | null => (r.state === 'ready' ? say(r.data) : null);

export const resultSentence = (periods: DashboardPeriod[], month: string): string => {
  const now = periods.find((p) => p.key === month);
  const before = periods.find((p) => p.key === monthBefore(month, 1));
  const a = now?.actual;
  if (!inBooks(now) || !a) return `The books hold nothing for ${monthLabel(month)}.`;
  const versus = inBooks(before) && before.actual ? moved(a.salesSen, before.actual.salesSen, monthLabel(before.key)) : '';
  const share = pctOfBase(a.netProfitSen, pctBaseOf(a));
  return `Sales in the books were ${rm(a.salesSen)}${versus}, with ${result(a.netProfitSen)}${share === null ? '' : ` (${share.toFixed(1)}% of sales)`}.`;
};

export const pnlSentence = (r: BoardPnl): string => {
  const t = r.totals;
  const base = r.layout.baseSen;
  if (t.tradingIncomeSen === 0 && t.costOfSalesSen === 0 && t.expensesSen === 0 && t.otherIncomeSen === 0) return 'The books hold nothing for this month.';
  const gross = pctOfBase(t.grossProfitSen, base);
  return `Gross profit was ${rm(t.grossProfitSen)}${t.grossProfitSen < 0 ? ' below zero' : ''}${gross === null ? '' : ` (${gross.toFixed(1)}% of sales)`}; after ${rm(t.expensesSen)} of expenses the month closed with ${result(t.netProfitSen)}.`;
};

export const trendSentence = (periods: DashboardPeriod[]): string => {
  const known = periods.filter(inBooks).flatMap((p) => (p.actual ? [{ key: p.key, sales: p.actual.salesSen, net: p.actual.netProfitSen }] : []));
  if (known.length === 0) return 'None of these months is in the books.';
  if (known.length === 1) return `Only ${monthLabel(known[0]!.key)} is in the books, so there is no trend to read yet.`;
  const best = known.reduce((x, y) => (y.sales > x.sales ? y : x));
  const profitable = known.filter((k) => k.net > 0).length;
  return `${monthLabel(best.key)} had the highest sales of the ${known.length} months in the books, ${rm(best.sales)}; ${profitable} of ${known.length} months made a profit.`;
};

export const balanceSentence = (r: BoardBalance): string => {
  const t = r.totals;
  if (t.checkSen !== 0) return `The balance sheet is out of balance by ${rm(t.checkSen)}; the ledger needs checking before these figures are used.`;
  if (t.assetsSen === 0 && t.liabilitiesSen === 0) return 'The books hold nothing as at this day.';
  const share = pctOfBase(t.liabilitiesSen, t.assetsSen);
  return `The company owned ${rm(t.assetsSen)} and owed ${rm(t.liabilitiesSen)}${share === null ? '' : `, ${share.toFixed(1)}% of what it owned`}.`;
};

export const cashSentence = (periods: DashboardPeriod[], month: string): string => {
  const p = periods.find((x) => x.key === month);
  const c = p?.cashFlow;
  if (!inBooks(p) || !c) return `The books hold no cash movement for ${monthLabel(month)}.`;
  const way = c.netSen === 0 ? 'the same money came in as went out' : `${rm(c.netSen)} more ${c.netSen > 0 ? 'came in than went out' : 'went out than came in'}`;
  return `In the month ${way}, leaving ${c.closingSen < 0 ? 'an overdrawn balance of ' : ''}${rm(c.closingSen)} in cash and bank.`;
};

export const salesSentence = (venues: SalesTable, thenLabel: string): string => {
  const { total, rows } = venues;
  if (total.orders === 0) return 'No sales order is dated in this month.';
  const top = rows.find((r) => r.key !== '' && r.key !== 'other');
  const share = top ? pctOfBase(top.sen, total.sen) : null;
  const versus = total.beforeSen === null ? '' : moved(total.sen, total.beforeSen, thenLabel);
  return `${count(total.orders, 'order', 'orders')} worth ${rm(total.sen)} came in${versus}${top && share !== null ? `; ${top.name} brought ${share.toFixed(1)}%` : ''}.`;
};

export const owedSentence = (toUs: AgingReportData, weOwe: AgingReportData): string => {
  const old = toUs.totals.cells.slice(3).reduce((s, x) => s + x, 0);
  const customers = toUs.totals.balanceSen < 0
    ? `Customers have paid ${rm(toUs.totals.balanceSen)} more than they were billed`
    : `Customers owe ${rm(toUs.totals.balanceSen)}, ${rm(old)} of it billed three months earlier or more`;
  const suppliers = weOwe.totals.balanceSen < 0 ? `we have paid ${rm(weOwe.totals.balanceSen)} more than we were billed` : `we owe ${rm(weOwe.totals.balanceSen)}`;
  return `${customers}; ${suppliers}.`;
};

export const operationsSentence = (p: Reading<BoardPurchasing>, d: Reading<BoardDelivery>, o: Reading<OnTimeData>, s: Reading<BoardService>): string | null => {
  const parts = [
    sentenceOf(d, (x) => `${count(x.period.doCount, 'delivery order', 'delivery orders')} went out`),
    sentenceOf(o, (x) => (x.ratePct === null ? null : `${x.ratePct}% of deliveries were on time`)),
    sentenceOf(p, (x) => `${count(x.total.raised.pos, 'purchase order was', 'purchase orders were')} raised`),
    sentenceOf(s, (x) => `${count(x.opened, 'service case was', 'service cases were')} opened and ${x.closed.toLocaleString('en-MY')} closed`),
  ].filter((x) => x !== null);
  if (parts.length === 0) return null;
  const said = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`;
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
};

/** The largest single debtor or creditor's part of the whole, for a table's foot. */
export const largestShare = (rows: OwedRow[], totalSen: number): string | null => {
  const top = rows.find((r) => r.key !== 'other');
  const share = top && totalSen > 0 ? pctOfBase(top.balanceSen, totalSen) : null;
  return top && share !== null ? `${top.name} is the largest, ${share.toFixed(1)}% of the total.` : null;
};
