// ----------------------------------------------------------------------------
// acc/expense-estimates — a monthly cost nothing is recorded for yet, shown at
// last month's amount (owner 2026-12-02: 「如果没有amount的话可以自动拿上个月
// 的amount吗？像hookka这样」, then 「要，11 月也补」).
//
// Hookka's rule (its src/lib/expense-estimates.ts), with one change for how
// Houzs books: a month's salaries, EPF, director pay and petrol are keyed in
// the NEXT month, so the month just ended is estimated too, not only the
// running one.
//
// - Months: the running month (Malaysia today) and the one before it. An older
//   month is never estimated; it shows what the books hold.
// - An account qualifies in such a month when it sits in the EXPENSES section,
//   nets to nothing so far that month, and had a positive amount in each of
//   the three months before (each month since the books started, when they
//   started less than three months before). The estimate is last month's
//   amount.
// - The month before is read as shown, its own estimate included, so the
//   running month carries the last month's estimate while that is not keyed.
// - Anything recorded on the account that month replaces the estimate with the
//   real figure, even when only part of the month is keyed.
// - Display only: nothing is posted, so the ledger, trial balance, balance
//   sheet and Cash Flow never carry it.
// - The Department P&L reads an estimate as the lines of the month it copies,
//   moved in (estimateLines), so its payroll lands on the same teams.
// ----------------------------------------------------------------------------

import { countsInTheBooks } from './reversal-pairs';

export const ESTIMATE_LOOKBACK = 3;

/** Per month (YYYY-MM), per account: the books' DR − CR in sen. */
export type MonthSums = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** One account's estimate for one month, and the month it was read from. */
export type Estimate = { code: string; ym: string; sen: number; fromYm: string };

const NONE: ReadonlyMap<string, number> = new Map();

/** The month (YYYY-MM) before `ym`. */
export function monthBefore(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** The last day (YYYY-MM-DD) of the month `ym`. */
export function lastDayOf(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

/** The months estimated on `today` (YYYY-MM-DD, Malaysia): the one before, then the running one. */
export function estimateMonths(today: string): [string, string] {
  const running = today.slice(0, 7);
  return [monthBefore(running), running];
}

/** The estimate months a statement window shows whole: it starts on or before the
    month's first day and runs to its last day, or to today in the running month. */
export function monthsShownIn(from: string, to: string, today: string): string[] {
  return estimateMonths(today).filter((ym) => {
    const end = lastDayOf(ym);
    return from <= `${ym}-01` && to >= (end < today ? end : today);
  });
}

/** The first day of the oldest month the estimates on `today` read. */
export function lookbackStart(today: string): string {
  let ym = estimateMonths(today)[0];
  for (let i = 0; i < ESTIMATE_LOOKBACK; i += 1) ym = monthBefore(ym);
  return `${ym}-01`;
}

/** GL rows folded per month and account the way the books count them. */
export function monthSumsOf(rows: ReadonlyArray<Record<string, unknown>>): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!countsInTheBooks(r as { posted?: boolean | null; reversed?: boolean | null; reversed_by_je?: string | null })) continue;
    const ym = String(r.entry_date ?? '').slice(0, 7);
    const code = String(r.account_code ?? '');
    const month = out.get(ym) ?? new Map<string, number>();
    month.set(code, (month.get(code) ?? 0) + Number(r.debit_sen ?? 0) - Number(r.credit_sen ?? 0));
    out.set(ym, month);
  }
  return out;
}

const lookbackOf = (ym: string, booksStartYm: string | null): string[] => {
  const out: string[] = [];
  let m = ym;
  for (let i = 0; i < ESTIMATE_LOOKBACK; i += 1) {
    m = monthBefore(m);
    if (booksStartYm !== null && m < booksStartYm) break;
    out.push(m);
  }
  return out;
};

/** The month whose books an estimate copies: the month it reads, or, when that month shows an
    estimate of its own for the account, the month that one copies. */
export function copiedMonthOf(all: readonly Estimate[], e: Estimate): string {
  const seen = new Set<string>();
  let ym = e.fromYm;
  while (!seen.has(ym)) {
    seen.add(ym);
    const prior = all.find((x) => x.code === e.code && x.ym === ym);
    if (!prior) return ym;
    ym = prior.fromYm;
  }
  return ym;
}

const COPY = /^est:(\d{4}-\d{2}):(.+)$/;
/** Whether a ledger line is an estimate's copy (never posted): `est:<its month>:<the line it copies>`. */
export const isEstimateLine = (lineId: string): boolean => COPY.test(lineId);
/** The ledger line an estimate's copy was made from, else null. */
export const copiedLineOf = (lineId: string): string | null => COPY.exec(lineId)?.[2] ?? null;
/** Values kept per ledger line (a bill's spread), each estimate copy taking its original's. */
export function withCopiesOf<T>(byLine: ReadonlyMap<string, T>, lines: ReadonlyArray<{ lineId: string }>): Map<string, T> {
  const out = new Map(byLine);
  for (const l of lines) {
    const from = copiedLineOf(l.lineId);
    const v = from === null ? undefined : byLine.get(from);
    if (v !== undefined) out.set(l.lineId, v);
  }
  return out;
}

const dayIn = (ym: string, day: string): string => {
  const moved = `${ym}-${day.slice(8, 10)}`;
  const last = lastDayOf(ym);
  return moved > last ? last : moved;
};

/** Each estimate's lines (owner 2026-12-02, the Department P&L): the lines its account booked in the
    month it copies, moved into its own month (same day, or the month's last), so a reader that splits
    an account line by line, the payroll by team, splits the estimate as that month was split. They add
    up to the estimate; never posted. `copied` holds those months' lines, `all` every estimate on the day. */
export function estimateLines<L extends { lineId: string; accountCode: string; day: string }>(input: {
  estimates: readonly Estimate[]; all: readonly Estimate[]; copied: readonly L[];
}): L[] {
  const out: L[] = [];
  for (const e of input.estimates) {
    const ym = copiedMonthOf(input.all, e);
    for (const l of input.copied) {
      if (l.accountCode !== e.code || l.day.slice(0, 7) !== ym) continue;
      out.push({ ...l, lineId: `est:${e.ym}:${l.lineId}`, day: dayIn(e.ym, l.day) });
    }
  }
  return out;
}

/** The estimates for `months` (oldest first), each month reading the one before as shown. */
export function recurringEstimates(input: {
  sums: MonthSums;
  months: readonly string[];
  expenseCodes: ReadonlySet<string>;
  booksStartYm: string | null;
}): Estimate[] {
  const shown = new Map<string, ReadonlyMap<string, number>>();
  const shownOf = (ym: string): ReadonlyMap<string, number> => shown.get(ym) ?? input.sums.get(ym) ?? NONE;
  const out: Estimate[] = [];
  for (const ym of input.months) {
    const before = lookbackOf(ym, input.booksStartYm);
    if (before.length === 0) continue;
    const last = before[0];
    const own = input.sums.get(ym) ?? NONE;
    const asShown = new Map(own);
    for (const [code, sen] of shownOf(last)) {
      if (!input.expenseCodes.has(code)) continue;
      if (Math.round(own.get(code) ?? 0) !== 0) continue;
      if (!before.every((m) => Math.round(shownOf(m).get(code) ?? 0) > 0)) continue;
      const est = Math.round(sen);
      out.push({ code, ym, sen: est, fromYm: last });
      asShown.set(code, est);
    }
    shown.set(ym, asShown);
  }
  return out;
}
