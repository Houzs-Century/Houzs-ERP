// ----------------------------------------------------------------------------
// acc/ledger-reads — how a report reads the ledger (owner 2026-12-21 「一起改」:
// Houzs' Dashboard took 20 seconds, and a read of the whole ledger stops at
// 50,000 lines without a word).
//
// - Totals come added up from the database (scm.acc_gl_sums), never from lines.
// - The Cash Flow asks only for the journals that touch its accounts
//   (scm.acc_gl_cash_lines), several stretches of the range at a time.
// - A read of lines that cannot hold them all is an error with a sentence the
//   page shows, never a figure over a part of them.
//
// Both functions count what the statements count (acc/reversal-pairs.ts): posted
// lines inside the company's books, on neither side of a reversal pair.
// ----------------------------------------------------------------------------

import { mapBounded } from '../scm/lib/concurrency';
import { PAGED_ROWS_MAX, paginateAfter, type PageResult } from '../scm/lib/paginate-all';
import { dayBefore } from './books-opening';
import { lastDayOf } from './expense-estimates';

type ReadError = { message: string; code?: string };
type LedgerDb = {
  rpc(fn: string, args: Record<string, unknown>, options: { get: true }): PromiseLike<{ data: unknown; error: ReadError | null }>;
};
type Fail = { ok: false; reason: string };

/** The most ledger lines one read holds: what a Worker's memory carries (lib/paginate-all.ts). */
export const LEDGER_LINE_LIMIT = PAGED_ROWS_MAX;
/** What a page shows in place of a report whose lines do not all fit. */
export const LEDGER_TOO_LONG = 'This needs more than 50,000 ledger lines, so nothing is shown rather than a part of them. Choose a shorter period or fewer accounts.';

/** The answer's status when a ledger read did not come back: too long is what was asked for, anything else the server's. */
export const ledgerReadStatus = (reason: string): 422 | 500 => (reason === LEDGER_TOO_LONG ? 422 : 500);

/** A paged ledger read, refused when it stopped at the line limit. */
export async function wholeRead<D>(read: PromiseLike<{ data: D; error: ReadError | null; truncated: boolean }>): Promise<{ data: D; error: ReadError | null }> {
  const { data, error, truncated } = await read;
  return { data, error: error ?? (truncated ? { message: LEDGER_TOO_LONG } : null) };
}

/** One account's debit and credit as the books count them, in sen. */
export type LedgerSum = { code: string; name: string; type: string; drSen: number; crSen: number };
export type LedgerMonthSum = LedgerSum & { ym: string };

type SumAnswer = { ym: string | null; code: string; name: string | null; type: string | null; debit_sen: number | string; credit_sen: number | string };

async function askSums(sb: LedgerDb, companyId: number, from: string | null, to: string | null, byMonth: boolean): Promise<{ ok: true; sums: LedgerMonthSum[] } | Fail> {
  const { data, error } = await sb.rpc('acc_gl_sums', {
    p_company_id: companyId, p_by_month: byMonth,
    ...(from === null ? {} : { p_from: from }), ...(to === null ? {} : { p_to: to }),
  }, { get: true });
  if (error) return { ok: false, reason: error.message };
  if (!Array.isArray(data)) return { ok: false, reason: 'the ledger totals did not come back' };
  return {
    ok: true,
    sums: (data as SumAnswer[]).map((r) => ({
      ym: r.ym ?? '', code: String(r.code), name: String(r.name ?? r.code), type: String(r.type ?? ''), drSen: Number(r.debit_sen), crSen: Number(r.credit_sen),
    })),
  };
}

const byCode = (a: LedgerSum, b: LedgerSum): number => a.code.localeCompare(b.code);

/** Every account's debit and credit inside [from, to], null for an open end, by code. */
export async function ledgerSums(sb: LedgerDb, companyId: number, from: string | null, to: string | null): Promise<{ ok: true; sums: LedgerSum[] } | Fail> {
  const r = await askSums(sb, companyId, from, to, false);
  return r.ok ? { ok: true, sums: r.sums.map(({ code, name, type, drSen, crSen }) => ({ code, name, type, drSen, crSen })).sort(byCode) } : r;
}

/** The same per month (`ym`, YYYY-MM), oldest first. */
export const ledgerMonthSums = (sb: LedgerDb, companyId: number, from: string | null, to: string | null): Promise<{ ok: true; sums: LedgerMonthSum[] } | Fail> =>
  askSums(sb, companyId, from, to, true);

/** ledgerSums for [from, to] out of per-month sums already read; a range that cuts a month is refused. */
export function sumsOfWholeMonths(months: readonly LedgerMonthSum[], from: string | null, to: string | null): { ok: true; sums: LedgerSum[] } | Fail {
  if ((from !== null && !from.endsWith('-01')) || (to !== null && to !== lastDayOf(to.slice(0, 7)))) {
    return { ok: false, reason: `the ledger is held by whole months, not from ${from ?? 'the start'} to ${to ?? 'the end'}` };
  }
  const at = new Map<string, LedgerSum>();
  for (const r of months) {
    if ((from !== null && r.ym < from.slice(0, 7)) || (to !== null && r.ym > to.slice(0, 7))) continue;
    const sum = at.get(r.code) ?? { code: r.code, name: r.name, type: r.type, drSen: 0, crSen: 0 };
    sum.drSen += r.drSen;
    sum.crSen += r.crSen;
    at.set(r.code, sum);
  }
  return { ok: true, sums: [...at.values()].sort(byCode) };
}

/** Debit less credit per account, for the accounts that have a line. */
export const netByAccount = (sums: readonly LedgerSum[], codes: ReadonlySet<string>): Map<string, number> =>
  new Map(sums.filter((s) => codes.has(s.code)).map((s) => [s.code, s.drSen - s.crSen]));

/** Debit less credit per account of everything counted before `from`. */
export async function netBefore(sb: LedgerDb, companyId: number, codes: ReadonlySet<string>, from: string): Promise<{ ok: true; before: Map<string, number> } | Fail> {
  const r = await ledgerSums(sb, companyId, null, dayBefore(from));
  return r.ok ? { ok: true, before: netByAccount(r.sums, codes) } : r;
}

const DAY_MS = 86_400_000;
const MAX_STRETCHES = 12;
const STRETCHES_AT_ONCE = 6;
const CASH_STRETCH_DAYS = 31;
type Stretch = { from: string; to: string };

/** [from, to] in at most twelve stretches of whole days, each at least `minDays` long but the last; a journal is dated one day, so none is split. */
export function stretchesOf(from: string, to: string, minDays = 1): Stretch[] {
  if (from > to) return [];
  const first = Date.parse(`${from}T00:00:00Z`);
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - first) / DAY_MS) + 1;
  if (!(days > 1)) return [{ from, to }];
  const size = Math.max(minDays, Math.ceil(days / MAX_STRETCHES));
  const dayAt = (n: number): string => new Date(first + n * DAY_MS).toISOString().slice(0, 10);
  const out: Stretch[] = [];
  for (let at = 0; at < days; at += size) out.push({ from: at === 0 ? from : dayAt(at), to: at + size >= days ? to : dayAt(at + size - 1) });
  return out;
}

const byLineId = (a: { line_id: string }, b: { line_id: string }): number => (a.line_id < b.line_id ? -1 : a.line_id > b.line_id ? 1 : 0);

async function readStretches<T extends { line_id: string }>(from: string, to: string, read: (s: Stretch) => Promise<{ data: T[]; error: ReadError | null }>, minDays = 1): Promise<{ ok: true; lines: T[] } | Fail> {
  let held = 0;
  const parts = await mapBounded(stretchesOf(from, to, minDays), STRETCHES_AT_ONCE, async (s) => {
    if (held > LEDGER_LINE_LIMIT) return { data: [] as T[], error: null };
    const got = await read(s);
    held += got.data.length;
    return got;
  });
  const broken = parts.find((p) => p.error);
  if (broken?.error) return { ok: false, reason: broken.error.message };
  if (held > LEDGER_LINE_LIMIT) return { ok: false, reason: LEDGER_TOO_LONG };
  return { ok: true, lines: parts.flatMap((p) => p.data).sort(byLineId) };
}

/** The lines of [from, to] that `makeQuery` names, in line_id order. It must filter `line_id > after` (when given),
    order by line_id and limit to PAGE. */
export const ledgerLines = <T extends { line_id: string }>(
  from: string, to: string, makeQuery: (s: Stretch, after: string | null) => PromiseLike<PageResult<T>>,
): Promise<{ ok: true; lines: T[] } | Fail> => readStretches<T>(from, to, async (s) => {
  const r = await wholeRead(paginateAfter<T>((after) => makeQuery(s, after), (l) => l.line_id));
  return { data: r.data ?? [], error: r.error };
});

/** A line of a journal the Cash Flow reads. */
export type CashLine = {
  line_id: string; je_no: string; entry_date: string; source_type: string | null; source_doc_no: string | null;
  account_code: string; account_name: string | null; debit_sen: number; credit_sen: number;
  party_code: string | null; party_name: string | null; notes: string | null;
};

const textArray = (values: readonly string[]): string => `{${values.map((v) => `"${v.replace(/["\\]/g, '\\$&')}"`).join(',')}}`;

/** Every counted line of the journals inside [from, to] that have a line on one of `codes`, in line_id order.
    A month is one read: each read costs the database about the same however few days it asks for, and a page opens
    eight months at once (2026-12-28: 11 reads a month, up to 84 in one second, just before the database stopped answering). */
export const cashLines = (sb: LedgerDb, companyId: number, codes: readonly string[], from: string, to: string): Promise<{ ok: true; lines: CashLine[] } | Fail> =>
  readStretches<CashLine>(from, to, async (s) => {
    const { data, error } = await sb.rpc('acc_gl_cash_lines', { p_company_id: companyId, p_codes: textArray(codes), p_from: s.from, p_to: s.to }, { get: true });
    if (error) return { data: [], error };
    return Array.isArray(data) ? { data: data as CashLine[], error: null } : { data: [], error: { message: 'the journals did not come back' } };
  }, CASH_STRETCH_DAYS);
