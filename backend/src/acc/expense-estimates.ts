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
// - Except payroll, team by team (owner 2026-12-07, 「要，照这样做」: four advance
//   vouchers had switched off a whole month's salaries). On a payroll account with
//   something recorded that month, each team its salary journal names (the
//   caller's teamOf; '' its lines naming none) that has nothing recorded yet, and
//   had an amount in each of the three months before, shows last month's amount.
//   A payroll account with nothing recorded is estimated whole, as above, one
//   estimate per team.
// - A team is not estimated once the salary journal that carried it last month
//   has come in again without it (owner 2026-12-10, 「改」 after 「it部门是直接
//   bill by service了」: a head-office salary bill stopped carrying IT, which is
//   billed as a service now). That journal is known again by naming at least two
//   of the other teams it named (an advance names one or none), or by the same
//   figures on the same accounts (its words changed, so its team did too).
// - Display only: nothing is posted, so the ledger, trial balance, balance
//   sheet and Cash Flow never carry it.
// - The Department P&L reads an estimate as the lines of the month it copies,
//   moved in (estimateLines), so its payroll lands on the same teams.
// - Where the company releases commission from its prepayment, the commission
//   account is estimated by the release instead (acc/commission-estimate.ts).
// ----------------------------------------------------------------------------

import { countsInTheBooks } from './reversal-pairs';

export const ESTIMATE_LOOKBACK = 3;

/** Per month (YYYY-MM), per account: the books' DR − CR in sen. */
export type MonthSums = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** Per month (YYYY-MM), per payroll account, per team: the books' DR − CR in sen. */
export type TeamSums = ReadonlyMap<string, ReadonlyMap<string, ReadonlyMap<string, number>>>;

/** One journal's lines on the payroll accounts, per account: the teams they name ('' a line naming
    none) and their DR − CR in sen. */
export type BillLines = ReadonlyMap<string, { readonly teams: ReadonlySet<string>; readonly sen: number }>;

/** Per month (YYYY-MM), per journal: its lines on the payroll accounts (teamBillsOf). */
export type TeamBills = ReadonlyMap<string, ReadonlyMap<string, BillLines>>;

/** The team a line's estimate goes by: on a payroll account the team its words name ('' none),
    else null (the account is estimated as one). */
export type TeamOf = (code: string, notes: string | null) => string | null;

/** A commission estimate's release (acc/commission-estimate.ts): the months whose bill the Event Commission stands in for. */
export type ReleaseWhy = { standIn: string[] };

/** One account's estimate for one month, and the month it was read from. `team`: the payroll team it
    stands for, else null (the whole account); `partly`: the account has amounts recorded that month,
    so only its teams with nothing recorded are estimated. `release`: the commission release not posted
    yet, in place of last month's amount (`fromYm` its own month), else null. */
export type Estimate = { code: string; team: string | null; ym: string; sen: number; fromYm: string; partly: boolean; release: ReleaseWhy | null };

/** An account's estimates of one month, its teams added up: what a statement shows. */
export type AccountEstimate = { code: string; ym: string; sen: number; fromYm: string; partly: boolean; release: ReleaseWhy | null };

const NONE: ReadonlyMap<string, number> = new Map();
const NO_BILLS: ReadonlyMap<string, BillLines> = new Map();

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

/** The payroll accounts' GL rows folded per month, account and team the way the books count them. */
export function teamSumsOf(rows: ReadonlyArray<Record<string, unknown>>, teamOf: TeamOf): Map<string, Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, Map<string, number>>>();
  for (const r of rows) {
    if (!countsInTheBooks(r as { posted?: boolean | null; reversed?: boolean | null; reversed_by_je?: string | null })) continue;
    const code = String(r.account_code ?? '');
    const team = teamOf(code, r.notes == null ? null : String(r.notes));
    if (team === null) continue;
    const ym = String(r.entry_date ?? '').slice(0, 7);
    const month = out.get(ym) ?? new Map<string, Map<string, number>>();
    const teams = month.get(code) ?? new Map<string, number>();
    teams.set(team, (teams.get(team) ?? 0) + Number(r.debit_sen ?? 0) - Number(r.credit_sen ?? 0));
    month.set(code, teams);
    out.set(ym, month);
  }
  return out;
}

/** The payroll accounts' GL rows folded per month and journal the way the books count them. */
export function teamBillsOf(rows: ReadonlyArray<Record<string, unknown>>, teamOf: TeamOf): Map<string, Map<string, Map<string, { teams: Set<string>; sen: number }>>> {
  const out = new Map<string, Map<string, Map<string, { teams: Set<string>; sen: number }>>>();
  for (const r of rows) {
    if (!countsInTheBooks(r as { posted?: boolean | null; reversed?: boolean | null; reversed_by_je?: string | null })) continue;
    const code = String(r.account_code ?? '');
    const team = teamOf(code, r.notes == null ? null : String(r.notes));
    const je = String(r.je_no ?? '');
    if (team === null || je === '') continue;
    const ym = String(r.entry_date ?? '').slice(0, 7);
    const month = out.get(ym) ?? new Map<string, Map<string, { teams: Set<string>; sen: number }>>();
    const bill = month.get(je) ?? new Map<string, { teams: Set<string>; sen: number }>();
    const line = bill.get(code) ?? { teams: new Set<string>(), sen: 0 };
    line.teams.add(team);
    line.sen += Number(r.debit_sen ?? 0) - Number(r.credit_sen ?? 0);
    bill.set(code, line);
    month.set(je, bill);
    out.set(ym, month);
  }
  return out;
}

const namedTeams = (bill: BillLines): Set<string> => {
  const out = new Set<string>();
  for (const line of bill.values()) for (const t of line.teams) if (t !== '') out.add(t);
  return out;
};

const sameFigures = (a: BillLines, b: BillLines): boolean => a.size === b.size && [...a].every(([code, line]) => {
  const other = b.get(code);
  return other !== undefined && Math.round(other.sen) === Math.round(line.sen);
});

/** Whether a journal that carried `team` on `code` in `last` came in again in `ym`, where `team` has
    nothing recorded: a journal of `ym` naming at least two of the other teams that one named, or posting
    the same figures to the same accounts. */
export function billCameWithout(bills: TeamBills, last: string, ym: string, code: string, team: string): boolean {
  const now = [...(bills.get(ym) ?? NO_BILLS).values()];
  for (const bill of (bills.get(last) ?? NO_BILLS).values()) {
    if (!bill.get(code)?.teams.has(team)) continue;
    if (now.some((b) => sameFigures(bill, b))) return true;
    const mates = namedTeams(bill);
    mates.delete(team);
    if (mates.size >= 2 && now.some((b) => [...namedTeams(b)].filter((t) => mates.has(t)).length >= 2)) return true;
  }
  return false;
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
    estimate of its own for the account (for the team), the month that one copies. */
export function copiedMonthOf(all: readonly Estimate[], e: Estimate): string {
  const seen = new Set<string>();
  let ym = e.fromYm;
  while (!seen.has(ym)) {
    seen.add(ym);
    const prior = all.find((x) => x.code === e.code && x.ym === ym && (x.team === null || x.team === e.team));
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
    up to the estimate; never posted. `copied` holds those months' lines, `all` every estimate on the day;
    a team's estimate copies that team's lines only (`teamOf`, the one the estimates were made with). */
export function estimateLines<L extends { lineId: string; accountCode: string; day: string; notes: string | null }>(input: {
  estimates: readonly Estimate[]; all: readonly Estimate[]; copied: readonly L[]; teamOf: TeamOf;
}): L[] {
  const out: L[] = [];
  for (const e of input.estimates) {
    if (e.release) continue;
    const ym = copiedMonthOf(input.all, e);
    for (const l of input.copied) {
      if (l.accountCode !== e.code || l.day.slice(0, 7) !== ym) continue;
      if (e.team !== null && input.teamOf(l.accountCode, l.notes) !== e.team) continue;
      out.push({ ...l, lineId: `est:${e.ym}:${l.lineId}`, day: dayIn(e.ym, l.day) });
    }
  }
  return out;
}

/** The estimates for `months` (oldest first), each month reading the one before as shown.
    `teams`: the payroll accounts' months by team (teamSumsOf); an account in it goes team by team.
    `bills`: the same accounts' months by journal (teamBillsOf). */
export function recurringEstimates(input: {
  sums: MonthSums;
  teams: TeamSums;
  bills: TeamBills;
  months: readonly string[];
  expenseCodes: ReadonlySet<string>;
  booksStartYm: string | null;
}): Estimate[] {
  const shown = new Map<string, ReadonlyMap<string, number>>();
  const shownTeams = new Map<string, ReadonlyMap<string, ReadonlyMap<string, number>>>();
  const shownOf = (ym: string): ReadonlyMap<string, number> => shown.get(ym) ?? input.sums.get(ym) ?? NONE;
  const teamsOf = (ym: string, code: string): ReadonlyMap<string, number> => (shownTeams.get(ym) ?? input.teams.get(ym))?.get(code) ?? NONE;
  const out: Estimate[] = [];
  for (const ym of input.months) {
    const before = lookbackOf(ym, input.booksStartYm);
    if (before.length === 0) continue;
    const last = before[0]!;
    const own = input.sums.get(ym) ?? NONE;
    const asShown = new Map(own);
    const asShownTeams = new Map([...(input.teams.get(ym) ?? new Map<string, ReadonlyMap<string, number>>())].map(([c, t]) => [c, new Map(t)]));
    const showTeam = (code: string, team: string, sen: number): void => {
      const t = asShownTeams.get(code) ?? new Map<string, number>();
      t.set(team, (t.get(team) ?? 0) + sen);
      asShownTeams.set(code, t);
    };
    for (const [code, sen] of shownOf(last)) {
      if (!input.expenseCodes.has(code)) continue;
      const lastTeams = teamsOf(last, code);
      if (Math.round(own.get(code) ?? 0) !== 0) {
        const ownTeams = input.teams.get(ym)?.get(code) ?? NONE;
        let added = 0;
        for (const [team, teamSen] of lastTeams) {
          if (Math.round(ownTeams.get(team) ?? 0) !== 0) continue;
          if (!before.every((m) => Math.round(teamsOf(m, code).get(team) ?? 0) > 0)) continue;
          if (billCameWithout(input.bills, last, ym, code, team)) continue;
          const est = Math.round(teamSen);
          out.push({ code, team, ym, sen: est, fromYm: last, partly: true, release: null });
          showTeam(code, team, est);
          added += est;
        }
        if (added !== 0) asShown.set(code, (asShown.get(code) ?? 0) + added);
        continue;
      }
      if (!before.every((m) => Math.round(shownOf(m).get(code) ?? 0) > 0)) continue;
      const est = Math.round(sen);
      if (lastTeams.size === 0) out.push({ code, team: null, ym, sen: est, fromYm: last, partly: false, release: null });
      let without = 0;
      for (const [team, teamSen] of lastTeams) {
        const part = Math.round(teamSen);
        if (part === 0) continue;
        if (billCameWithout(input.bills, last, ym, code, team)) { without += part; continue; }
        out.push({ code, team, ym, sen: part, fromYm: last, partly: false, release: null });
        showTeam(code, team, part);
      }
      asShown.set(code, est - without);
    }
    shown.set(ym, asShown);
    shownTeams.set(ym, asShownTeams);
  }
  return out;
}

/** The estimates one per account and month, its teams added up (in the order first met). */
export function estimatesByAccount(estimates: readonly Estimate[]): AccountEstimate[] {
  const out = new Map<string, AccountEstimate>();
  for (const e of estimates) {
    const key = `${e.ym}|${e.code}`;
    const cur = out.get(key);
    if (cur) cur.sen += e.sen;
    else out.set(key, { code: e.code, ym: e.ym, sen: e.sen, fromYm: e.fromYm, partly: e.partly, release: e.release });
  }
  return [...out.values()];
}
