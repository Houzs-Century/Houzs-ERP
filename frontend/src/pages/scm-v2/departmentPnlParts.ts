
import { monthEnd } from '../../lib/dateRangePresets';
import type { BoothSetup, ChargeRates, DeptBasis } from '../../vendor/scm/lib/department-queries';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { BOOTH_ESTIMATE_META, ESTIMATE_META } from './reports/pnlEstimates';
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

/** The months as their columns stand: the newest leftmost, as the company P&L shows them (owner 2026-12-07). */
export const newestFirst = (months: readonly string[]): string[] => [...months].sort((a, b) => b.localeCompare(a));

/** An exported sheet that names the estimates it holds (owner 2026-12-02). `booth`: its booth setup is each fair's. */
export const withEstimateMeta = (sheet: ReportSheet, estimates: boolean, booth: boolean): ReportSheet =>
  (estimates ? { ...sheet, meta: [...sheet.meta, booth ? BOOTH_ESTIMATE_META : ESTIMATE_META] } : sheet);
/** What Performance counts at another figure than the booked one, as the note under the table says it: the
    commission at its bills, merchandise at its rate, the booth setup at each fair's. Empty for a company that has none. */
export const notAsBooked = (p: { commissionBills: boolean; rates: ChargeRates; boothSetup: BoothSetup | null }): string => {
  const words = [
    p.commissionBills ? "its commission at the month's commission bills (a month with no bill keyed yet at its orders' Event Commission amounts, an estimate)" : '',
    p.rates.merchandiseBp > 0 ? 'merchandise at its rate in place of the terminal charges' : '',
    p.boothSetup ? "its booth setup at Project Overview's Setup, each fair in the month it starts (one with no cost recorded yet at its typed Forecast, else at the last same fair's amount, an estimate)" : '',
  ].filter((w) => w !== '');
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
};
