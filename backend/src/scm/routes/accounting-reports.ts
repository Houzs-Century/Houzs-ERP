// ----------------------------------------------------------------------------
// accounting-reports — the standard statements (GL redesign item 6, owner
// 2026-09-05: 你可以做一个 standard P&L 先…balance sheet 同理; layout will be
// iterated with him later, the NUMBERS ship now).
//
// Both read ONE source — v_gl_entries (posted, on neither side of a reversal
// pair; acc/reversal-pairs.ts) — so they can
// never disagree with the Journal/GL/TB tabs beside them, and both CLASSIFY
// BY SECTION (owner 2026-09-06, the AutoCount tree stored on scm.accounts —
// 你先帮我分类,然后我自己还能调动: drag an account on the chart page and the
// statements follow it, the way AutoCount's do). The vocabulary's one home is
// lib/account-sections.ts; a row the chart has not sectioned (older than the
// migration, or a code the chart no longer carries) takes the default shelf
// for its type — the same rule the migration seeded with.
//
//   Trading income   SALES + SALES ADJUSTMENTS
//   Cost of sales    COST OF GOODS SOLD — purchases by group, returns,
//                    carriage AND the month-close pair (620 closing / its
//                    reversal), so gross profit already reads purchases +
//                    opening − closing without this file doing any stock
//                    arithmetic of its own.
//   Gross profit     the difference
//   Other income     OTHER INCOMES + EXTRA-ORDINARY INCOME
//   Expenses         EXPENSES
//   Profit before tax
//   Taxation         TAXATION (shown only when something posted there)
//   Net profit
//
// Since 2026-09-15 (docs/bugs/0911) the P&L ALSO hands the same figures
// back arranged on the report's LAYOUT — the owner's tree of categories
// (acc/report-layout.ts; one tree per report, shared by every company,
// ticked per company), each line and subtotal with its % of sales. The flat
// section lists stay as they were: the layout only groups, orders and names;
// the section still decides the block, so the totals are the same money.
//
// The balance sheet is the same read cut at a date, grouped by the section's
// type (assets / liabilities / equity — every line still names its section,
// in AutoCount order, for the layout round to come), with the cumulative P&L
// to that date shown inside equity as current earnings — and its own
// self-check line: assets − liabilities − equity − earnings must be exactly
// zero or the report says so in red rather than pretending.
//
// STOCK (owner 2026-09-21: by right 抓的就是 live 的 closing stock — 报表选
// 8月31号就应该显示当时 stock 拥有的 amount, 9月21号就应该是 9月21号). The
// stock lines do NOT come from the GL's month-close pair: they come from the
// stock engine as of the date (acc/stock-close.ts, the same replay the close
// books from — owned goods, by bucket). The P&L prints Opening stock (the
// engine the day before the range) and Closing stock (the engine on its last
// day), one line per bucket on the bucket's own accounts; the balance sheet's
// STOCK is the engine as at its date. The GL's own 330 / 600 / 620 lines are
// set aside so nothing counts twice, and the earnings figure is adjusted by
// the same difference, so the self-check still reads zero. At a month-end
// the close has booked, engine and ledger are the same number; anywhere
// else (the open month, a mid-month date) the closing is flagged
// PROVISIONAL — it is what the shelves hold today, not yet a journal.
//
// BOOKS START (mig 20261028T2100; Houzs, owner 2026-10-28: 31/08 之前我都是
// soft launch 的…账的opening也是01/09/2026). A company whose books start on a
// day counts nothing dated before it but its opening (the views' rule), and
// its stock follows acc/books-opening.ts: a range that begins on or before the
// start opens on the books' OPENING STOCK, not on the engine's replay of the
// soft launch; the balance sheet's earnings start from that same figure.
//
// BUILDERS (2026-09-21, the Dashboard): each statement is a pure-ish builder
// — buildPnl, buildBalanceSheet — over a ReportSources object that says
// where the reads come from. The routes hand it the database (dbSources);
// the Dashboard, which builds a statement per period, preloads the ledger
// and the stock engine once and answers from memory. Either way the figures
// are produced by the SAME function, so a card can never disagree with its
// report.
// ----------------------------------------------------------------------------

import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { chunkIn, inList } from '../lib/paginate-all';
import { todayMyt } from '../lib/my-time';
import { ACCOUNT_SECTIONS, defaultSectionFor } from '../lib/account-sections';
import { layOutBlock, type LaidNode, type ReportKey } from '../../acc/report-layout';
import { ledgerMonthSums, ledgerSums, wholeRead, type LedgerMonthSum, type LedgerSum } from '../../acc/ledger-reads';
import { withoutReversalPairs } from '../../acc/reversal-pairs';
import {
  estimateMonths, estimatesByAccount, lastDayOf, lookbackStart, monthsShownIn, recurringEstimates, teamBillsOf, teamSumsOf,
  type AccountEstimate, type Estimate, type MonthSums, type TeamBills, type TeamOf, type TeamSums,
} from '../../acc/expense-estimates';
import { payrollAccounts, payTeamKey } from '../lib/department-rows';
import { allowedIds, resolveLayout, type ResolvedLayout } from './accounting-report-layouts';
import { resolveRoles, STOCK_BUCKET_ROLES, type AccountRole } from '../../acc/rules';
import { bucketByWarehouse, foldStockByBucket, loadOwnedMovementsUpTo } from '../../acc/stock-close';
import { balanceSheetStockFrom, loadBooksOpening, pnlStockFrom, type BooksOpening, type StockFrom } from '../../acc/books-opening';
import { STOCK_BUCKETS, type StockBucket } from '../lib/stock-bucket';
import { releaseEstimates, type ReleaseSource } from '../../acc/commission-estimate';
import { releaseSourceOf } from './acc-commission-estimate';

const requirePerm = (c: any): boolean => hasHouzsPerm(c, 'scm.payment_voucher.post');
const NO_PERM = { error: "You don't have permission to read the financial statements." };

export type AccountRow = { account_code: string; account_name?: string | null; account_type: string; section: string | null; parent_code?: string | null };
export type SumRow = LedgerSum;
type Fail = { ok: false; reason: string };
type Sb = Parameters<typeof resolveRoles>[0];

/** What the books count per account inside [from, to] — posted, and on neither
    side of a reversal pair (docs/bugs/0923: a contra dated in a later month is
    not that month's movement) — added up by the database (owner 2026-12-21,
    acc/ledger-reads.ts). Shared with the Performance P&L
    (accounting-performance.ts), whose expense side is this read cut to the
    EXPENSES section. */
export const loadSums = (sb: Sb, companyId: number, from: string | null, to: string | null): Promise<{ ok: true; sums: SumRow[] } | Fail> =>
  ledgerSums(sb, companyId, from, to);

/** The accounts whose lines an estimate reads one by one: those `teamOf` gives a team, whatever the words. */
export const teamAccounts = (codes: readonly string[], teamOf: TeamOf): string[] => codes.filter((c) => teamOf(c, null) !== null);

/** Those accounts' lines inside [from, to], folded by team and by journal. */
export async function loadTeamSums(sb: Sb, companyId: number, from: string, to: string, codes: readonly string[], teamOf: TeamOf): Promise<{ ok: true; teams: TeamSums; bills: TeamBills } | Fail> {
  const { data, error } = await wholeRead(chunkIn<Record<string, unknown>>(teamAccounts(codes, teamOf), (batch, f, t) => withoutReversalPairs(sb.from('v_gl_entries')
    .select('je_no, account_code, entry_date, debit_sen, credit_sen, notes, posted')
    .eq('company_id', companyId).gte('entry_date', from).lte('entry_date', to)
    .filter('account_code', 'in', inList(batch)))
    .order('line_id').range(f, t)));
  if (error) return { ok: false, reason: error.message };
  return { ok: true, teams: teamSumsOf(data, teamOf), bills: teamBillsOf(data, teamOf) };
}

/** Per-month sums as the estimates read them: debit less credit per month, for the accounts named. */
export function monthSumsFor(sums: readonly LedgerMonthSum[], codes: readonly string[], from: string, to: string): MonthSums {
  const wanted = new Set(codes);
  const out = new Map<string, Map<string, number>>();
  for (const s of sums) {
    if (!wanted.has(s.code) || s.ym < from.slice(0, 7) || s.ym > to.slice(0, 7)) continue;
    const month = out.get(s.ym) ?? new Map<string, number>();
    month.set(s.code, s.drSen - s.crSen);
    out.set(s.ym, month);
  }
  return out;
}

/** The given accounts inside [from, to], per month as the books count them, the payroll accounts'
    by team too (`teamOf`) — the reads behind the P&L's estimates (acc/expense-estimates.ts). */
export async function loadMonthSums(
  sb: Sb,
  companyId: number,
  from: string,
  to: string,
  codes: readonly string[],
  teamOf: TeamOf,
): Promise<{ ok: true; sums: MonthSums; teams: TeamSums; bills: TeamBills } | Fail> {
  const [months, teams] = await Promise.all([ledgerMonthSums(sb, companyId, from, to), loadTeamSums(sb, companyId, from, to, codes, teamOf)]);
  if (!months.ok) return months;
  if (!teams.ok) return teams;
  return { ok: true, sums: monthSumsFor(months.sums, codes, from, to), teams: teams.teams, bills: teams.bills };
}

/** The chart of the active company, read once per report. */
export async function loadAccounts(sb: any, companyId: number): Promise<{ ok: true; accounts: AccountRow[] } | { ok: false; reason: string }> {
  const { data, error } = await sb.from('accounts').select('account_code, account_name, account_type, section, parent_code').eq('company_id', companyId);
  if (error) return { ok: false, reason: String((error as { message?: string }).message ?? error) };
  return { ok: true, accounts: (data ?? []) as AccountRow[] };
}

/** Where each summed account sits: its stored section, else the default
    shelf for its type (a row older than the migration, or a code the chart
    no longer carries). */
export function sectionResolver(accounts: AccountRow[]): (r: SumRow) => string {
  const stored = new Map(accounts.map((a) => [a.account_code, a.section]));
  return (r) => stored.get(r.code) ?? defaultSectionFor(r.type, r.code);
}

const SECTION_ORDER = new Map(ACCOUNT_SECTIONS.map((s, i) => [s.section, i]));
const sectionsOfType = (type: string): string[] => ACCOUNT_SECTIONS.filter((s) => s.type === type).map((s) => s.section);

type Sectioned = { r: SumRow; section: string };
export type ReportLine = { code: string; name: string; section: string; amountSen: number };

const lines = (rows: Sectioned[], amount: (r: SumRow) => number): ReportLine[] =>
  rows.map((x) => ({ code: x.r.code, name: x.r.name, section: x.section, amountSen: amount(x.r) }))
    .filter((l) => l.amountSen !== 0)
    .sort((a, b) => ((SECTION_ORDER.get(a.section) ?? 99) - (SECTION_ORDER.get(b.section) ?? 99)) || a.code.localeCompare(b.code));
const total = (ls: ReportLine[]): number => ls.reduce((s, l) => s + l.amountSen, 0);
const inSections = (rows: Sectioned[], sections: string[]): Sectioned[] => rows.filter((x) => sections.includes(x.section));

const credit = (r: SumRow): number => r.crSen - r.drSen;
const debit = (r: SumRow): number => r.drSen - r.crSen;


/** The reads a statement makes, behind one door. */
export type ReportSources = {
  sums: (from: string | null, to: string | null) => Promise<{ ok: true; sums: SumRow[] } | Fail>;
  monthSums: (from: string, to: string, codes: readonly string[], teamOf: TeamOf) => Promise<{ ok: true; sums: MonthSums; teams: TeamSums; bills: TeamBills } | Fail>;
  accounts: () => Promise<{ ok: true; accounts: AccountRow[] } | Fail>;
  roles: () => Promise<Record<AccountRole, string>>;
  stockByBucket: (date: string) => Promise<{ ok: true; buckets: Record<StockBucket, number>; totalSen: number } | Fail>;
  closingBooked: (monthEnd: string) => Promise<{ ok: true; booked: boolean } | Fail>;
  layout: (report: ReportKey) => Promise<({ ok: true } & ResolvedLayout) | Fail>;
  booksOpening: () => Promise<{ ok: true; opening: BooksOpening | null } | Fail>;
  release: ReleaseSource;
};

/** A day after every movement: a stock read up to it is the whole replay, folded per date after. */
export const LAST_DAY = '9999-12-31';

const NO_RELEASE: ReleaseSource = async () => ({ ok: true, read: null });

/** A read made once, whoever asks again. */
export const once = <T>(read: () => T): (() => T) => {
  let got: { read: T } | null = null;
  return () => (got ??= { read: read() }).read;
};
/** A read made once per key. */
export const oncePer = <K, T>(read: (key: K) => T): ((key: K) => T) => {
  const got = new Map<K, T>();
  return (key) => {
    const hit = got.get(key) ?? read(key);
    got.set(key, hit);
    return hit;
  };
};

/** The database, as the routes read it. `release`: the commission estimate's reads (routes/acc-commission-estimate.ts),
    null for a statement that shows no estimates. Each read is made once per sources object: a Department P&L asks
    for the chart, the tree and the roles again every month, and for two stock dates a month, folded here from one
    replay (Supabase egress). */
export const dbSources = (sb: Sb, companyId: number, layoutIds: number[], release: ReleaseSource | null): ReportSources => {
  let stockRead: Promise<[Awaited<ReturnType<typeof loadOwnedMovementsUpTo>>, Awaited<ReturnType<typeof bucketByWarehouse>>]> | null = null;
  const stockByBucket: ReportSources['stockByBucket'] = async (date) => {
    stockRead ??= Promise.all([loadOwnedMovementsUpTo(sb, companyId, LAST_DAY, false), bucketByWarehouse(sb, companyId)]);
    const [moves, wh] = await stockRead;
    if (!moves.ok) return moves;
    if (!wh.ok) return wh;
    return { ok: true, ...foldStockByBucket(moves.rows, wh.of, date) };
  };
  const sumsFrom = oncePer((from: string | null) => oncePer((to: string | null) => loadSums(sb, companyId, from, to)));
  return {
    sums: (from, to) => sumsFrom(from)(to),
    monthSums: (from, to, codes, teamOf) => loadMonthSums(sb, companyId, from, to, codes, teamOf),
    accounts: once(() => loadAccounts(sb, companyId)),
    roles: once(() => resolveRoles(sb, companyId)),
    stockByBucket,
    closingBooked: async (monthEnd) => {
      const { data, error } = await sb.from('journal_entries')
        .select('id, reversed')
        .eq('company_id', companyId).eq('source_type', 'STOCKADJ').eq('source_doc_no', `STOCKADJ-${companyId}-${monthEnd.slice(0, 7)}`);
      if (error) return { ok: false, reason: `closing entry: ${error.message}` };
      return { ok: true, booked: ((data ?? []) as Array<{ reversed: boolean | null }>).some((j) => !j.reversed) };
    },
    layout: oncePer((report: ReportKey) => resolveLayout(sb, layoutIds, report)),
    booksOpening: once(() => loadBooksOpening(sb, companyId)),
    release: release ?? NO_RELEASE,
  };
};


const monthEndOf = (iso: string): string => {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  return `${iso.slice(0, 7)}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const STOCK_ROLE_NAMES: Partial<Record<AccountRole, string>> = {
  INVENTORY_CUSTOMER: 'STOCK - CUSTOMER', INVENTORY_DISPLAY: 'STOCK - DISPLAY', INVENTORY_SERVICE: 'STOCK - SERVICE',
  INVENTORY_SHOWROOM: 'STOCK - SHOWROOM', INVENTORY_OTHERS: 'STOCK - OTHERS',
  OPENING_STOCK_CUSTOMER: 'STOCKS AT THE BEGINNING OF YEAR - CUSTOMER', OPENING_STOCK_DISPLAY: 'STOCKS AT THE BEGINNING OF YEAR - DISPLAY', OPENING_STOCK_SERVICE: 'STOCKS AT THE BEGINNING OF YEAR - SERVICE',
  OPENING_STOCK_SHOWROOM: 'STOCKS AT THE BEGINNING OF YEAR - SHOWROOM', OPENING_STOCK_OTHERS: 'STOCKS AT THE BEGINNING OF YEAR - OTHERS',
  CLOSING_STOCK_CUSTOMER: 'STOCKS AT THE END OF YEAR - CUSTOMER', CLOSING_STOCK_DISPLAY: 'STOCKS AT THE END OF YEAR - DISPLAY', CLOSING_STOCK_SERVICE: 'STOCKS AT THE END OF YEAR - SERVICE',
  CLOSING_STOCK_SHOWROOM: 'STOCKS AT THE END OF YEAR - SHOWROOM', CLOSING_STOCK_OTHERS: 'STOCKS AT THE END OF YEAR - OTHERS',
};
const stockCodesOf = (roles: Record<AccountRole, string>): Set<string> => new Set([
  roles.INVENTORY, roles.CLOSING_STOCK,
  ...STOCK_BUCKETS.flatMap((b) => [roles[STOCK_BUCKET_ROLES[b].inventory], roles[STOCK_BUCKET_ROLES[b].opening], roles[STOCK_BUCKET_ROLES[b].closing]]),
]);

type StockLines = {
  opening: Record<StockBucket, number>; closing: Record<StockBucket, number>;
  closingTotalSen: number;
  openingTotalSen: number;
  closingProvisional: boolean;
  roles: Record<AccountRole, string>;
  codes: Set<string>;
};

async function loadStockLines(src: ReportSources, from: string | null, to: string): Promise<{ ok: true; stock: StockLines } | Fail> {
  const [roles, books] = await Promise.all([src.roles(), src.booksOpening()]);
  if (!books.ok) return { ok: false, reason: books.reason };
  const plan = from ? pnlStockFrom(books.opening, from, to) : balanceSheetStockFrom(books.opening, to);
  const read = (s: StockFrom) => (s.from === 'engine' ? src.stockByBucket(s.date) : Promise.resolve({ ok: true as const, buckets: s.buckets, totalSen: s.totalSen }));
  const [openingR, closingR] = await Promise.all([read(plan.opening), read(plan.closing)]);
  if (!openingR.ok) return { ok: false, reason: `opening stock: ${openingR.reason}` };
  if (!closingR.ok) return { ok: false, reason: `closing stock: ${closingR.reason}` };
  let booked = false;
  if (plan.closing.from === 'engine' && to === monthEndOf(to)) {
    const b = await src.closingBooked(to);
    if (!b.ok) return { ok: false, reason: b.reason };
    booked = b.booked;
  }
  return {
    ok: true,
    stock: {
      opening: openingR.buckets, closing: closingR.buckets, closingTotalSen: closingR.totalSen, openingTotalSen: openingR.totalSen,
      closingProvisional: plan.closing.from === 'engine' && !booked, roles, codes: stockCodesOf(roles),
    },
  };
}

const stockLine = (stock: StockLines, names: Map<string, string>, role: AccountRole, section: string, amountSen: number): ReportLine => {
  const code = stock.roles[role];
  return { code, name: names.get(code) ?? STOCK_ROLE_NAMES[role] ?? code, section, amountSen };
};
const taggedStockLines = (stock: StockLines, names: Map<string, string>): Array<ReportLine & { stock: 'opening' | 'closing' }> => [
  ...STOCK_BUCKETS.filter((b) => stock.opening[b] !== 0).map((b) => ({ ...stockLine(stock, names, STOCK_BUCKET_ROLES[b].opening, 'COST OF GOODS SOLD', stock.opening[b]), stock: 'opening' as const })),
  ...STOCK_BUCKETS.filter((b) => stock.closing[b] !== 0).map((b) => ({ ...stockLine(stock, names, STOCK_BUCKET_ROLES[b].closing, 'COST OF GOODS SOLD', -stock.closing[b]), stock: 'closing' as const })),
];
const stockPnlLines = (stock: StockLines, names: Map<string, string>): ReportLine[] =>
  taggedStockLines(stock, names).map(({ code, name, section, amountSen }) => ({ code, name, section, amountSen }));

/** What buildPnl puts in place of the ledger's own stock lines for [from, to]: the engine's
    opening and closing lines (cost of sales) and every code the ledger books stock on —
    for a reader of one account's lines (the Department P&L's drill-down). */
export async function pnlStockLines(src: ReportSources, from: string, to: string): Promise<
  { ok: true; lines: Array<ReportLine & { stock: 'opening' | 'closing' }>; codes: Set<string>; closingProvisional: boolean } | Fail
> {
  const [stockR, accs] = await Promise.all([loadStockLines(src, from, to), src.accounts()]);
  if (!stockR.ok) return { ok: false, reason: stockR.reason };
  if (!accs.ok) return { ok: false, reason: accs.reason };
  const names = new Map(accs.accounts.map((a) => [a.account_code, a.account_name ?? a.account_code]));
  return { ok: true, lines: taggedStockLines(stockR.stock, names), codes: stockR.stock.codes, closingProvisional: stockR.stock.closingProvisional };
}


export type PnlTotals = {
  tradingIncomeSen: number; costOfSalesSen: number; grossProfitSen: number; otherIncomeSen: number;
  expensesSen: number; profitBeforeTaxSen: number; taxationSen: number; netProfitSen: number;
};
export type PnlReport = {
  from: string; to: string;
  tradingIncome: ReportLine[]; costOfSales: ReportLine[]; otherIncome: ReportLine[]; expenses: ReportLine[]; taxation: ReportLine[];
  stock: { closingProvisional: boolean; asOf: string };
  layout: { stored: boolean; baseSen: number | null; tradingIncome: LaidNode[]; costOfSales: LaidNode[]; otherIncome: LaidNode[]; expenses: LaidNode[]; taxation: LaidNode[] };
  totals: PnlTotals;
  estimates: PnlEstimate[];
};
export type PnlEstimate = AccountEstimate & { name: string };

const expenseCodesOf = (accounts: readonly AccountRow[]): string[] =>
  accounts.filter((a) => (a.section ?? defaultSectionFor(a.account_type, a.account_code)) === 'EXPENSES').map((a) => a.account_code);

/** The payroll team a line's estimate goes by (owner 2026-12-07): on a payroll account the team its
    words name ('' none), else null. The P&L's estimates and the Department P&L's copies of them use it. */
export function estimateTeamOf(accounts: readonly AccountRow[]): TeamOf {
  const payroll = payrollAccounts(accounts.map((a) => ({ account_code: a.account_code, account_name: a.account_name ?? null, account_type: a.account_type })));
  return (code, notes) => (payroll.has(code) ? payTeamKey(notes) : null);
}

/** Every estimate on `today` (Malaysia), the month before's and the running month's
    (acc/expense-estimates.ts): the P&L's, and the Department P&L's, which splits each by its lines. Where
    the company releases commission, its account is estimated by the release (acc/commission-estimate.ts);
    a release that cannot be read leaves it to last month's amount. */
export async function estimatesOn(src: ReportSources, accounts: readonly AccountRow[], today: string): Promise<{ ok: true; estimates: Estimate[] } | Fail> {
  const codes = expenseCodesOf(accounts);
  if (codes.length === 0) return { ok: true, estimates: [] };
  const [sums, books, rel] = await Promise.all([
    src.monthSums(lookbackStart(today), lastDayOf(today.slice(0, 7)), codes, estimateTeamOf(accounts)), src.booksOpening(), src.release(today),
  ]);
  if (!sums.ok) return { ok: false, reason: `estimates: ${sums.reason}` };
  if (!books.ok) return { ok: false, reason: `estimates: ${books.reason}` };
  if (!rel.ok) console.warn(`[estimates] commission release not read, last month's amount stands: ${rel.reason}`);
  const release = rel.ok ? rel.read : null;
  const months = estimateMonths(today);
  const recurring = recurringEstimates({
    sums: sums.sums, teams: sums.teams, bills: sums.bills, months, expenseCodes: new Set(release ? codes.filter((c) => c !== release.code) : codes),
    booksStartYm: books.opening ? books.opening.booksStart.slice(0, 7) : null,
  });
  if (!release) return { ok: true, estimates: recurring };
  return { ok: true, estimates: [...recurring, ...releaseEstimates({ code: release.code, months, worked: release.worked, posted: release.posted, standIn: release.standIn })] };
}

async function windowEstimates(src: ReportSources, accounts: AccountRow[], from: string, to: string, today: string): Promise<{ ok: true; estimates: Estimate[] } | Fail> {
  const shown = monthsShownIn(from, to, today);
  if (shown.length === 0) return { ok: true, estimates: [] };
  const all = await estimatesOn(src, accounts, today);
  if (!all.ok) return all;
  return { ok: true, estimates: all.estimates.filter((e) => shown.includes(e.ym)) };
}

const sumsWithEstimates = (sums: SumRow[], estimates: Estimate[], accounts: AccountRow[]): SumRow[] => {
  if (estimates.length === 0) return sums;
  const out = new Map(sums.map((r) => [r.code, { ...r }]));
  const chart = new Map(accounts.map((a) => [a.account_code, a]));
  for (const e of estimates) {
    const a = chart.get(e.code);
    const row = out.get(e.code) ?? { code: e.code, name: a?.account_name ?? e.code, type: a?.account_type ?? 'EXPENSE', drSen: 0, crSen: 0 };
    row.drSen += e.sen;
    out.set(e.code, row);
  }
  return [...out.values()].sort((a, b) => a.code.localeCompare(b.code));
};

/** The P&L for [from, to] — the route's figures, and the Dashboard's. `estimates`: Malaysia today
    adds the monthly costs not recorded yet at last month's amount; a list adds those, read once for
    many months (the Department P&L); null = the books alone. */
export async function buildPnl(src: ReportSources, companyId: number, from: string, to: string, estimates: string | readonly Estimate[] | null): Promise<{ ok: true; report: PnlReport } | Fail> {
  const [sums, accs, laid, stockR] = await Promise.all([
    src.sums(from, to),
    src.accounts(),
    src.layout('pnl'),
    loadStockLines(src, from, to),
  ]);
  if (!sums.ok) return { ok: false, reason: sums.reason };
  if (!accs.ok) return { ok: false, reason: accs.reason };
  if (!laid.ok) return { ok: false, reason: laid.reason };
  if (!stockR.ok) return { ok: false, reason: stockR.reason };
  const est = estimates === null || typeof estimates !== 'string'
    ? { ok: true as const, estimates: [...(estimates ?? [])] }
    : await windowEstimates(src, accs.accounts, from, to, estimates);
  if (!est.ok) return { ok: false, reason: est.reason };
  const stock = stockR.stock;
  const secOf = sectionResolver(accs.accounts);
  const rows: Sectioned[] = sumsWithEstimates(sums.sums, est.estimates, accs.accounts)
    .filter((r) => !stock.codes.has(r.code)).map((r) => ({ r, section: secOf(r) }));
  const names = new Map(accs.accounts.map((a) => [a.account_code, a.account_name ?? a.account_code]));

  const tradingIncome = lines(inSections(rows, ['SALES', 'SALES ADJUSTMENTS']), credit);
  const costOfSales = [...lines(inSections(rows, ['COST OF GOODS SOLD']), debit), ...stockPnlLines(stock, names)];
  const otherIncome = lines(inSections(rows, ['OTHER INCOMES', 'EXTRA-ORDINARY INCOME']), credit);
  const expenses = lines(inSections(rows, ['EXPENSES']), debit);
  const taxation = lines(inSections(rows, ['TAXATION']), debit);

  const grossProfitSen = total(tradingIncome) - total(costOfSales);
  const profitBeforeTaxSen = grossProfitSen + total(otherIncome) - total(expenses);
  const netProfitSen = profitBeforeTaxSen - total(taxation);

  const baseSen = total(tradingIncome) !== 0 ? total(tradingIncome) : null;
  const onTree = (block: string, ls: ReportLine[]): LaidNode[] =>
    layOutBlock(laid.layout.blocks[block] ?? [], ls, companyId, baseSen);

  return {
    ok: true,
    report: {
      from, to,
      tradingIncome, costOfSales, otherIncome, expenses, taxation,
      stock: { closingProvisional: stock.closingProvisional, asOf: to },
      layout: {
        stored: laid.stored,
        baseSen,
        tradingIncome: onTree('tradingIncome', tradingIncome),
        costOfSales: onTree('costOfSales', costOfSales),
        otherIncome: onTree('otherIncome', otherIncome),
        expenses: onTree('expenses', expenses),
        taxation: onTree('taxation', taxation),
      },
      totals: {
        tradingIncomeSen: total(tradingIncome),
        costOfSalesSen: total(costOfSales),
        grossProfitSen,
        otherIncomeSen: total(otherIncome),
        expensesSen: total(expenses),
        profitBeforeTaxSen,
        taxationSen: total(taxation),
        netProfitSen,
      },
      estimates: estimatesByAccount(est.estimates).map((e) => ({ ...e, name: names.get(e.code) ?? e.code })),
    },
  };
}

export const pnlReport = async (c: any): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM-DD.' }, 400);
  }
  const sb = c.get('supabase');
  const r = await buildPnl(dbSources(sb, co.companyId, allowedIds(c), releaseSourceOf(c, co.companyId)), co.companyId, from, to, todayMyt());
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  return c.json(r.report);
};


export type BalanceSheetReport = {
  asOf: string;
  assets: ReportLine[]; liabilities: ReportLine[]; equity: ReportLine[];
  stock: { closingProvisional: boolean; asOf: string };
  layout: { stored: boolean; baseSen: number | null; assets: LaidNode[]; liabilities: LaidNode[]; equity: LaidNode[] };
  totals: { assetsSen: number; liabilitiesSen: number; equitySen: number; earningsSen: number; checkSen: number };
};

/** The balance sheet as at `asOf` — the route's figures, and the Dashboard's;
    `stockTotalSen` is the engine's stock on that date, for a caller that
    wants it apart from the asset lines. */
export async function buildBalanceSheet(src: ReportSources, companyId: number, asOf: string): Promise<{ ok: true; report: BalanceSheetReport; stockTotalSen: number } | Fail> {
  const [sums, accs, laid, stockR] = await Promise.all([
    src.sums(null, asOf),
    src.accounts(),
    src.layout('balance_sheet'),
    loadStockLines(src, null, asOf),
  ]);
  if (!sums.ok) return { ok: false, reason: sums.reason };
  if (!accs.ok) return { ok: false, reason: accs.reason };
  if (!laid.ok) return { ok: false, reason: laid.reason };
  if (!stockR.ok) return { ok: false, reason: stockR.reason };
  const stock = stockR.stock;
  const secOf = sectionResolver(accs.accounts);
  const names = new Map(accs.accounts.map((a) => [a.account_code, a.account_name ?? a.account_code]));
  const rows: Sectioned[] = sums.sums.filter((r) => !stock.codes.has(r.code)).map((r) => ({ r, section: secOf(r) }));
  const stockAssetLines = STOCK_BUCKETS.filter((b) => stock.closing[b] !== 0)
    .map((b) => stockLine(stock, names, STOCK_BUCKET_ROLES[b].inventory, 'CURRENT ASSETS', stock.closing[b]));

  const assets = [...lines(inSections(rows, sectionsOfType('ASSET')), debit), ...stockAssetLines];
  const liabilities = lines(inSections(rows, sectionsOfType('LIABILITY')), credit);
  const equity = lines(inSections(rows, sectionsOfType('EQUITY')), credit);
  const earningsSen = inSections(rows, sectionsOfType('INCOME')).reduce((s, x) => s + credit(x.r), 0)
    - inSections(rows, sectionsOfType('EXPENSE')).reduce((s, x) => s + debit(x.r), 0)
    + stock.closingTotalSen - stock.openingTotalSen;

  const assetsSen = total(assets);
  const liabilitiesSen = total(liabilities);
  const equitySen = total(equity);
  /* Every % on the balance sheet is of total assets, both sides (owner
     2026-09-14: balance sheet 也需要) — nothing to divide by means no %. */
  const baseSen = assetsSen !== 0 ? assetsSen : null;
  const onTree = (block: string, ls: ReportLine[]): LaidNode[] =>
    layOutBlock(laid.layout.blocks[block] ?? [], ls, companyId, baseSen);
  return {
    ok: true,
    stockTotalSen: stock.closingTotalSen,
    report: {
      asOf,
      assets, liabilities, equity,
      stock: { closingProvisional: stock.closingProvisional, asOf },
      layout: {
        stored: laid.stored,
        baseSen,
        assets: onTree('assets', assets),
        liabilities: onTree('liabilities', liabilities),
        equity: onTree('equity', equity),
      },
      totals: {
        assetsSen, liabilitiesSen, equitySen, earningsSen,
        checkSen: assetsSen - liabilitiesSen - equitySen - earningsSen,
      },
    },
  };
}

export const balanceSheetReport = async (c: any): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const asOf = String(c.req.query('asOf') ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return c.json({ error: 'bad_date', message: 'asOf must be YYYY-MM-DD.' }, 400);
  }
  const sb = c.get('supabase');
  const r = await buildBalanceSheet(dbSources(sb, co.companyId, allowedIds(c), null), co.companyId, asOf);
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  return c.json(r.report);
};
