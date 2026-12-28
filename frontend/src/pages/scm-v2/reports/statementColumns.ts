
import { monthEnd, monthStart } from '../../../lib/dateRangePresets';
import { fmtDate } from '../../../../../shared/src/vendor/shared/format';
import type { FlatLine, MonthlyLine } from '../../../vendor/scm/lib/report-monthly';
import { mergeColumns } from '../../../vendor/scm/lib/report-monthly';

export type StatementView = 'single' | 'month';

/** What a column holds where actual and forecast figures stand side by side, washed in its own colour down
    the whole column (owner 2026-12-22, 「帮我用颜色区分吧，pnl 那边也是，不然看了很乱」): what a month has still to
    come amber, a month whole green and bold, the orders and bills in hand blue, a forecast purple, a difference
    grey; Actual stays plain. The same colours on the Cash Flow and the Forecast P&L, and a legend above each
    table names them. */
export type ColumnTint = 'upcoming' | 'total' | 'orders' | 'forecast' | 'difference';

/** A heading over columns that share it. */
export type ColumnHeading = { key: string; label: string; sub?: string };

export type StatementColumn = {
  key: string;
  label: string;
  sub?: string;
  kind: 'total' | 'period' | 'change';
  from: string;
  to: string;
  pct: boolean;
  group?: ColumnHeading;
  /** The heading over `group`'s: the Cash Flow's month over its Actual | Upcoming | Month total | P&L forecast, each over
      Settlement | Deposit (owner 2026-12-28 「帮我把月份这样放，我比较容易看的出哪里一些是12月的」). On paper its columns
      stay on one sheet. */
  over?: ColumnHeading;
  /** A small coloured mark before the column's name, so two columns of one heading tell
      apart at a glance (the Cash Flow's Settlement petrol, Deposit gold — owner 2026-11-10;
      the forecast's Actual petrol, Upcoming gold, Month total dark, Orders & bills blue, P&L forecast purple). */
  mark?: 'petrol' | 'gold' | 'ink' | 'blue' | 'violet';
  tint?: ColumnTint;
  noDrill?: boolean;
};

export type StatementLine = MonthlyLine;

/** The headings over a column, outermost first. */
export const headingsOver = (c: StatementColumn): ColumnHeading[] => [c.over, c.group].filter((h) => h !== undefined);
/** The same in words: "Dec 2026 · Actual". */
export const headingWords = (c: StatementColumn): string => headingsOver(c).map((h) => h.label).join(' · ');

/** "Oct 2026" — a month as a column names it. */
export const monthName = (iso: string): string =>
  new Date(`${iso.slice(0, 7)}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "October 2026" when the range is one whole month, else its two days. */
export function periodLabel(from: string, to: string): string {
  if (from === monthStart(from) && to === monthEnd(from)) {
    return new Date(`${from}T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  return from === to ? fmtDate(from) : `${fmtDate(from)} – ${fmtDate(to)}`;
}

/** Whole months a range spans, counting both ends' months. */
export const monthsSpanned = (from: string, to: string): number =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;

export const MONTH_COUNTS = [3, 6, 12] as const;

/** A P&L's columns for the view: the range, or `months` months to its end with their Total. */
export function pnlColumns(view: StatementView, from: string, to: string, today: string, months: number): StatementColumn[] {
  if (view === 'month') return monthColumns(to, months, today, true);
  return [{ key: 'cur', label: periodLabel(from, to), kind: 'period', from, to, pct: true }];
}

/** A balance sheet's columns: the day, or each month-end, newest first. */
export function balanceColumns(view: StatementView, asAt: string, today: string, months: number): StatementColumn[] {
  if (view === 'month') return monthColumns(asAt, months, today, false);
  return [{ key: 'cur', label: `As at ${fmtDate(asAt)}`, kind: 'period', from: monthStart(asAt), to: asAt, pct: true }];
}

/** `count` months ending with the month `latest` falls in, newest first; a
 *  Total over them leftmost when the report adds months up. The month still
 *  running says so under its name. */
export function monthColumns(latest: string, count: number, today: string, withTotal: boolean): StatementColumn[] {
  const n = Math.max(1, count);
  const months = Array.from({ length: n }, (_, i) => monthStart(latest, -i));
  const cols: StatementColumn[] = months.map((m) => {
    const running = m <= today && today < monthEnd(m);
    return {
      key: m.slice(0, 7),
      label: monthName(m),
      ...(running ? { sub: `to ${fmtDate(today)} *` } : {}),
      kind: 'period',
      from: m,
      to: monthEnd(m),
      pct: true,
    };
  });
  if (withTotal) {
    const oldest = months[months.length - 1]!;
    cols.unshift({ key: 'total', label: 'Total', sub: `${n} months`, kind: 'total', from: oldest, to: monthEnd(months[0]!), pct: true });
  }
  return cols;
}

/** The columns' lines merged by id (the union, each line where its column
 *  first had it). */
export function statementLines(columns: StatementColumn[], linesByKey: Partial<Record<string, FlatLine[]>>): StatementLine[] {
  const read = columns.filter((c) => c.kind !== 'change' && linesByKey[c.key]);
  return mergeColumns(read.map((c) => ({ key: c.key, lines: linesByKey[c.key]! })));
}

/** The span every column with lines covers — what an account's name opens. */
export function columnsSpan(columns: StatementColumn[]): { from: string; to: string } {
  const read = columns.filter((c) => c.kind !== 'change');
  return {
    from: read.reduce((a, c) => (c.from < a ? c.from : a), read[0]?.from ?? ''),
    to: read.reduce((a, c) => (c.to > a ? c.to : a), read[0]?.to ?? ''),
  };
}
