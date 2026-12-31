
import { fmtDate } from '../../../../shared/src/vendor/shared/format';
import { monthEnd } from '../../lib/dateRangePresets';
import type { BoothSetup, ChargeRates, DeptBasis, DeptBlock, OperatingRate, OrdersFrom } from '../../vendor/scm/lib/department-queries';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { chargesOpex } from '../../vendor/shared/opex-rate';
import type { GridRow } from './reports/FinanceGrid';
import { BOOTH_ESTIMATE_META, ESTIMATE_META } from './reports/pnlEstimates';
import type { ReportTile } from './reports/reportParts';
import { monthName } from './reports/statementColumns';

export type Mode = 'single' | 'months';
export const MODES: ReadonlyArray<{ value: Mode; label: string }> = [{ value: 'single', label: 'Whole range' }, { value: 'months', label: 'By month' }];

/** A tile's money: whole ringgit, a negative in brackets. */
export const whole = (sen: number | null): string => {
  if (sen == null) return '—';
  const text = Math.round(Math.abs(sen) / 100).toLocaleString('en-US');
  return sen < 0 ? `(${text})` : text;
};
export const pctText = (part: number, base: number) => (base !== 0 ? `${((part / base) * 100).toFixed(1)}%` : '—');
export const short = (m: string) => monthName(`${m}-01`);
export const rateText = (bp: number) => (bp / 100).toFixed(2).replace(/\.?0+$/, '');
/** A column's months as words, and as the dates its lines are read between. */
export const spanText = (months: readonly string[]) => (months.length === 1 ? short(months[0]!) : `${short(months[0]!)} – ${short(months[months.length - 1]!)}`);
export const datesOf = (months: readonly string[]) => ({ from: `${months[0]}-01`, to: monthEnd(`${months[months.length - 1]}-01`) });

/** What the sales are, in words: the orders (Performance) or the invoices (Actual). */
export const BASIS_WORDS: Record<DeptBasis, { name: string; sales: string }> = {
  performance: { name: 'Performance', sales: 'sales orders by SO date' },
  actual: { name: 'Actual', sales: 'sales invoices, as booked' },
};

/** Which orders count, in words, for a company whose books start on a day (owner 2026-12-30); nothing where every one does. */
export const ordersFromWords = (day: OrdersFrom): string => (day
  ? `Only orders sold from ${fmtDate(day)}, the day the books start, are counted: an old order keyed in again after it is left out once marked as old, under Sales on the Department P&L.`
  : '');

/** What a department's page calls its blocks and their totals. */
export const departmentBlockWords = (name: string): Record<DeptBlock, { label: string; totalLabel: string }> => ({
  tradingIncome: { label: 'SALES', totalLabel: 'Total sales' },
  costOfSales: { label: 'COST OF SALES', totalLabel: 'Total cost of sales' },
  otherIncome: { label: 'OTHER INCOME', totalLabel: 'Total other income' },
  expenses: { label: `${name.toUpperCase()} EXPENSES`, totalLabel: `Total ${name} expenses` },
  taxation: { label: 'TAXATION', totalLabel: 'Total taxation' },
});
export const CHARGES_WORDS = { label: 'CHARGES BETWEEN DEPARTMENTS', totalLabel: 'Total charges between departments' } as const;

/** A department's page in the order it is read: one the others pay has the charges between departments first, as the income
    they are (owner 2026-12-07: 「应该是income - 那些expense」; 2026-12-21, the forecast: 「G&A income不是应该在上面吗」), the one
    that pays them has them under its expenses. Null for a row the page does not show. */
export function departmentRows(at: Record<DeptBlock, GridRow | null> & { gross: GridRow | null; between: GridRow | null; net: GridRow; paidByOthers: boolean }): GridRow[] {
  return [
    at.tradingIncome, at.costOfSales, at.gross, at.paidByOthers ? at.between : null, at.otherIncome, at.expenses, at.paidByOthers ? null : at.between, at.taxation, at.net,
  ].filter((r): r is GridRow => r !== null);
}

/** A department's figures over its page: its own sales and gross profit where it sells, else the sales its charges are worked
    on and its expenses; the charges, on the side its page has them; its profit. */
export function departmentTiles(at: {
  name: string; hasSales: boolean; paidByOthers: boolean; salesSub: string; baseSub: string;
  salesSen: number; grossSen: number; baseSen: number; expensesSen: number; betweenSen: number; netSen: number;
}): ReportTile[] {
  const of = at.hasSales ? { sen: at.salesSen, word: 'sales' } : { sen: at.baseSen, word: 'sales excluding service' };
  const charges: ReportTile = {
    key: 'between', label: 'Charges between departments', value: whole(at.betweenSen), sub: at.betweenSen < 0 ? 'paid to the other departments' : 'paid to it by the others',
  };
  return [
    ...(at.hasSales ? [
      { key: 'sales', label: 'Sales', value: whole(at.salesSen), sub: at.salesSub },
      { key: 'gross', label: 'Gross profit', value: whole(at.grossSen), sub: `${pctText(at.grossSen, at.salesSen)} of sales` },
    ] : [{ key: 'base', label: 'Sales excluding service', value: whole(at.baseSen), sub: at.baseSub }]),
    ...(at.paidByOthers ? [charges] : []),
    ...(at.hasSales ? [] : [{ key: 'expenses', label: `${at.name} expenses`, value: whole(at.expensesSen), sub: `${pctText(at.expensesSen, at.baseSen)} of sales excluding service` }]),
    ...(at.paidByOthers ? [] : [charges]),
    { key: 'net', label: `${at.name} profit`, value: whole(at.netSen), tone: at.netSen < 0 ? 'late' : 'good', sub: `${pctText(at.netSen, of.sen)} of ${of.word}` },
  ];
}

/** The months as their columns stand: the newest leftmost, as the company P&L shows them (owner 2026-12-07). */
export const newestFirst = (months: readonly string[]): string[] => [...months].sort((a, b) => b.localeCompare(a));

/** An exported sheet that names the estimates it holds (owner 2026-12-02). `booth`: its booth setup is each fair's. */
export const withEstimateMeta = (sheet: ReportSheet, estimates: boolean, booth: boolean): ReportSheet =>
  (estimates ? { ...sheet, meta: [...sheet.meta, booth ? BOOTH_ESTIMATE_META : ESTIMATE_META] } : sheet);
/** What Performance counts at another figure than the booked one, as the note under the table says it: the
    commission at its bills, merchandise, operating and logistics at their rate, the booth setup at each fair's. Empty for a
    company that has none. */
export const notAsBooked = (p: { commissionBills: boolean; rates: ChargeRates; boothSetup: BoothSetup | null; operating: OperatingRate | null }): string => {
  const words = [
    p.commissionBills ? "its commission at the month's commission bills (a month with no bill keyed yet at its orders' Event Commission amounts, an estimate)" : '',
    p.rates.merchandiseBp > 0 ? 'merchandise at its rate in place of the terminal charges' : '',
    p.operating && chargesOpex(p.operating) ? "operating and logistics at the month's rate of sales excluding service in place of their bills" : '',
    p.boothSetup ? "its booth setup at Project Overview's Setup, each fair in the month it starts (one with no cost recorded yet at its typed Forecast, else at the last same fair's amount, an estimate)" : '',
  ].filter((w) => w !== '');
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
};
