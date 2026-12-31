// ----------------------------------------------------------------------------
// performance-pnl — the Performance P&L (owner 2026-09-12: 我还要多一份
// performance P&L，就是 sales 和 COGS 的数额是根据 sales order 的，expense 其他
// remain，但是 expense 的 operating 要根据 sales 的 16% 来算 … 按 SO 日期 … 未送货
// 也算，因为我是看当月的表现 … 分成 bedframe, mattress, sofa, dining, accessory,
// service/Transport income … 根据 SO 明显的成本 … operating expense 根据 total
// sales exclude transport 的 amount，16% 要设计成可调 … 只取代 900-O001，然后在
// performance P&L 要注明; docs/bugs/0835).
//
// TWO SOURCES, deliberately, and the report says so on its face:
//   • the SALES side is the sales orders dated in the period — every status
//     except DRAFT and CANCELLED, delivered or not (当月的表现) — sales and
//     cost of sales per line as the order records them (total_sen; unit cost
//     × quantity, which is line_cost_sen), grouped BEDFRAME / MATTRESS / SOFA /
//     DINING / ACCESSORY / SERVICE (transport income); a line outside the six
//     lands under OTHERS so the total still ties to the orders;
//   • the EXPENSE side is the ledger by journal date — every EXPENSES-section
//     account as booked — except ONE: the operating-expense account the
//     company names (900-O001 by default), which is REPLACED by a rate (16%
//     by default, adjustable) of sales excluding service, because the owner
//     budgets operating cost as a share of goods sold;
//   • OTHER INCOME is the ledger's too (OTHER INCOMES + EXTRA-ORDINARY INCOME
//     sections, as booked, by journal date) — owner 2026-09-12: performance
//     GL 要放 other income — so net = gross profit + other income − operating
//     expense − other expenses.
// The rate may ALSO cover other accounts the company names, each with every
// account beneath it in the chart (owner 2026-10-06: 2990's transport is
// already inside the 16% — counting it again double-counts): those are left
// out of the expenses, show at nil, and the rate's line names them. Houzs
// names none (its performance is figured differently — 不做先).
// A month whose sales excluding service are above the amount the company names
// takes a second rate, the whole month (owner 2026-12-29: 「16%， above 400k
// 14%」); a report over several months takes each at its own.
// The rate and the accounts live on scm.acc_company_settings; the figures are
// computed live on every read and stored nowhere. The building is pure
// (buildPerformanceReport) so the contract test feeds it worlds directly.
// ----------------------------------------------------------------------------

import { opexRateBp, type OpexRate } from '../scm/shared/opex-rate';
import { isDeliveryFeeServiceCode, isServiceLine } from '../scm/shared/service-sku';
import { SO_DELIVERED_OR_BEYOND, SO_NOT_AN_ORDER } from '../scm/shared/so-deliverable-states';
import { layOutBlock, type LaidLine, type LaidNode, type Layout, type LayoutItem } from './report-layout';
import type { PeriodCommission } from './performance-commission';

type Db = any;

/** The month's rate and the account it stands in for; `also`: accounts it covers besides — each with the accounts under it. */
export type PerformanceSettings = OpexRate & { account: string; also: string[] };
/** 16% of sales excluding service, in place of 900-O001 — the owner's numbers (2026-09-12). */
export const DEFAULT_PERFORMANCE_SETTINGS: PerformanceSettings = { rateBp: 1600, account: '900-O001', also: [], above: null };

/** The covered accounts as the settings hold them: trimmed, upper case, each
    once, never the rate's own account. A list or a comma/space-separated text. */
export const normaliseAlso = (raw: unknown, account: string): string[] => {
  const list: unknown[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  return [...new Set(list.map((c) => String(c ?? '').trim().toUpperCase()).filter((c) => c !== '' && c !== account))];
};

/** Each named code and every account beneath it in the chart. */
export function accountsUnder(codes: readonly string[], chart: ReadonlyArray<{ account_code: string; parent_code?: string | null }>): Set<string> {
  const kids = new Map<string, string[]>();
  for (const a of chart) if (a.parent_code) kids.set(a.parent_code, [...(kids.get(a.parent_code) ?? []), a.account_code]);
  const out = new Set<string>();
  const walk = (c: string): void => {
    if (out.has(c)) return;
    out.add(c);
    for (const k of kids.get(c) ?? []) walk(k);
  };
  for (const c of codes) walk(c);
  return out;
}

type SettingsRow = {
  performance_opex_rate_bp?: number | null; performance_opex_account?: string | null; performance_opex_also?: string[] | null;
  performance_opex_above_sen?: number | string | null; performance_opex_above_rate_bp?: number | null; books_start_date?: string | null;
};
/** The company's rate and account, else the owner's defaults (a company with
    no settings row yet reads the same numbers the migration defaulted), and the
    day its books start, null for one whose books have none (lib/old-orders.ts). */
export async function loadPerformanceSettings(sb: Db, companyId: number): Promise<{ ok: true; settings: PerformanceSettings; booksStart: string | null } | { ok: false; reason: string }> {
  const { data, error } = await sb.from('acc_company_settings')
    .select('*')
    .eq('company_id', companyId)
    .maybeSingle();
  if (error) return { ok: false, reason: error.message };
  const row = (data ?? null) as SettingsRow | null;
  const rate = Number(row?.performance_opex_rate_bp);
  const account = String(row?.performance_opex_account ?? '').trim() || DEFAULT_PERFORMANCE_SETTINGS.account;
  const aboveSen = Number(row?.performance_opex_above_sen ?? 0);
  return {
    ok: true,
    booksStart: row?.books_start_date ? row.books_start_date.slice(0, 10) : null,
    settings: {
      rateBp: row?.performance_opex_rate_bp != null && Number.isFinite(rate) ? rate : DEFAULT_PERFORMANCE_SETTINGS.rateBp,
      account,
      also: normaliseAlso(row?.performance_opex_also ?? [], account),
      above: aboveSen > 0 && row?.performance_opex_above_rate_bp != null ? { sen: aboveSen, bp: Number(row.performance_opex_above_rate_bp) } : null,
    },
  };
}

const saveOnCompany = async (sb: Db, companyId: number, columns: Record<string, unknown>, actor: string | null): Promise<{ ok: true } | { ok: false; reason: string }> => {
  const { error } = await sb.from('acc_company_settings').upsert(
    { company_id: companyId, ...columns, updated_at: new Date().toISOString(), updated_by: actor }, { onConflict: 'company_id' },
  );
  return error ? { ok: false, reason: error.message } : { ok: true };
};

/** Save the rate and its accounts on the company's row — the deposit-invoice
    switch beside them and the rate above an amount are left as they are (the
    upsert names only these columns). */
export const savePerformanceSettings = (sb: Db, companyId: number, s: Omit<PerformanceSettings, 'above'>, actor: string | null): Promise<{ ok: true } | { ok: false; reason: string }> =>
  saveOnCompany(sb, companyId, { performance_opex_rate_bp: s.rateBp, performance_opex_account: s.account, performance_opex_also: s.also }, actor);

/** Save the rates alone, the accounts they stand in for left as they are (the Department P&L's box, owner 2026-12-29). */
export const savePerformanceRates = (sb: Db, companyId: number, s: OpexRate, actor: string | null): Promise<{ ok: true } | { ok: false; reason: string }> =>
  saveOnCompany(sb, companyId, {
    performance_opex_rate_bp: s.rateBp, performance_opex_above_sen: s.above?.sen ?? null, performance_opex_above_rate_bp: s.above?.bp ?? null,
  }, actor);


export const PERFORMANCE_GROUPS = [
  { key: 'bedframe', label: 'Bedframe' },
  { key: 'mattress', label: 'Mattress' },
  { key: 'sofa', label: 'Sofa' },
  { key: 'dining', label: 'Dining' },
  { key: 'accessory', label: 'Accessory' },
  { key: 'service', label: 'Service / transport income' },
  { key: 'others', label: 'Others' },
] as const;
export type PerformanceGroupKey = (typeof PERFORMANCE_GROUPS)[number]['key'];

/** Which of the owner's six a line belongs to: SERVICE by any signal (the
    group, the SVC- code), then the group word the SKU's category wrote on
    the line; a line outside the six is OTHERS, never dropped. */
export function performanceGroupOf(line: { item_group: string | null; item_code: string | null }): PerformanceGroupKey {
  if (isServiceLine({ itemGroup: line.item_group, itemCode: line.item_code })) return 'service';
  const g = String(line.item_group ?? '').toLowerCase();
  if (g.includes('mattress')) return 'mattress';
  if (g.includes('sofa')) return 'sofa';
  if (g.includes('bedframe')) return 'bedframe';
  if (g.includes('dining')) return 'dining';
  if (g.includes('accessor')) return 'accessory';
  return 'others';
}


export type PerfOrder = { doc_no: string; so_date: string; status: string; delivery_fee_sen: number | null };
export type PerfLine = {
  doc_no: string; item_group: string | null; item_code: string | null; qty: number | null;
  total_sen: number | null; unit_cost_sen: number | null; line_cost_sen: number | null; cancelled: boolean | null;
};
/** A sales-order line's own cost: unit cost × quantity, written on the line
    when it was priced; recomputed from the parts only when the line predates
    the column. The Performance P&L and the product profit ranking both read it. */
export const soLineCostSen = (l: Pick<PerfLine, 'qty' | 'unit_cost_sen' | 'line_cost_sen'>): number =>
  l.line_cost_sen != null ? Number(l.line_cost_sen) : Math.round(Number(l.qty ?? 0) * Number(l.unit_cost_sen ?? 0));

/** A ledger account's live figure for the period, as booked: an EXPENSES-section
    account's debit, or an other-income section's credit. */
export type PerfExpense = { code: string; name: string; amountSen: number };

export type PerformanceGroup = { key: PerformanceGroupKey; label: string; lines: number; salesSen: number; cogsSen: number; gpSen: number; gpPct: number | null };
export type PerformanceReport = {
  from: string; to: string;
  orders: { counted: number; notDelivered: number; excludedDraft: number; excludedCancelled: number };
  groups: PerformanceGroup[];
  totals: { salesSen: number; cogsSen: number; gpSen: number; gpPct: number | null; salesExServiceSen: number };
  operatingExpense: {
    rateBp: number; above: OpexRate['above']; baseSen: number; amountSen: number;
    account: string; accountName: string | null; accountFound: boolean;
    bookedSen: number;
    also: Array<{ code: string; name: string | null }>;
    alsoBookedSen: number;
  };
  inRate: PerfExpense[];
  otherIncome: PerfExpense[];
  otherIncomeSen: number;
  otherExpenses: PerfExpense[];
  otherExpensesSen: number;
  netSen: number; netPct: number | null;
  settings: PerformanceSettings;
  commission: PeriodCommission | null;
};

const pct = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/** What `live` orders sold and cost by product group: a cancelled line counts for nothing, a delivery fee written on the order
    alone is Service's, and Others is there only with something in it. `lines` may hold other orders'. */
export function groupsOfOrders(live: readonly PerfOrder[], lines: readonly PerfLine[]): PerformanceGroup[] {
  const liveDocs = new Set(live.map((o) => o.doc_no));
  const at = new Map<PerformanceGroupKey, { lines: number; salesSen: number; cogsSen: number }>(
    PERFORMANCE_GROUPS.map((g) => [g.key, { lines: 0, salesSen: 0, cogsSen: 0 }]),
  );
  const hasFeeLine = new Set<string>();
  for (const l of lines) {
    if (!liveDocs.has(l.doc_no) || l.cancelled === true) continue;
    const a = at.get(performanceGroupOf(l))!;
    const cost = soLineCostSen(l);
    a.lines += 1;
    a.salesSen += Number(l.total_sen ?? 0);
    a.cogsSen += cost;
    if (isDeliveryFeeServiceCode(l.item_code)) hasFeeLine.add(l.doc_no);
  }
  for (const o of live) {
    if (!hasFeeLine.has(o.doc_no) && Number(o.delivery_fee_sen ?? 0) > 0) at.get('service')!.salesSen += Number(o.delivery_fee_sen);
  }
  return PERFORMANCE_GROUPS
    .map((g) => {
      const a = at.get(g.key)!;
      return { key: g.key, label: g.label, lines: a.lines, salesSen: a.salesSen, cogsSen: a.cogsSen, gpSen: a.salesSen - a.cogsSen, gpPct: pct(a.salesSen - a.cogsSen, a.salesSen) };
    })
    .filter((g) => g.key !== 'others' || g.lines > 0 || g.salesSen !== 0 || g.cogsSen !== 0);
}

const atRate = (r: OpexRate, baseSen: number): number => Math.round((baseSen * opexRateBp(r, baseSen)) / 10000);
const exServiceSen = (groups: readonly PerformanceGroup[]): number => groups.reduce((s, g) => s + (g.key === 'service' ? 0 : g.salesSen), 0);
function monthsAtRate(live: readonly PerfOrder[], ofMonths: readonly PerfOrder[], lines: readonly PerfLine[], r: OpexRate): number {
  const soldIn = (m: string, orders: readonly PerfOrder[]): number => exServiceSen(groupsOfOrders(orders.filter((o) => o.so_date.startsWith(m)), lines));
  const months = [...new Set(live.map((o) => o.so_date.slice(0, 7)))];
  return months.reduce((sum, m) => sum + Math.round((soldIn(m, live) * opexRateBp(r, soldIn(m, ofMonths))) / 10000), 0);
}
const isAnOrder = (o: PerfOrder): boolean => !SO_NOT_AN_ORDER.has(String(o.status));

/** The report over [from, to]. `orders` may hold the rest of its first and last months: a month's second rate goes by all
    the company sold in it, everything else by the window's own. */
export function buildPerformanceReport(p: {
  from: string; to: string;
  orders: PerfOrder[]; lines: PerfLine[]; expenses: PerfExpense[];
  otherIncome?: PerfExpense[];
  settings: PerformanceSettings;
  account: { code: string; name: string } | null;
  alsoCodes?: ReadonlySet<string>;
  alsoNamed?: Array<{ code: string; name: string | null }>;
  commission?: PeriodCommission | null;
}): PerformanceReport {
  const placed = p.orders.filter((o) => o.so_date >= p.from && o.so_date <= p.to);
  const excludedDraft = placed.filter((o) => String(o.status) === 'DRAFT').length;
  const excludedCancelled = placed.filter((o) => String(o.status) === 'CANCELLED').length;
  const live = placed.filter(isAnOrder);
  const groups = groupsOfOrders(live, p.lines);

  const salesSen = groups.reduce((s, g) => s + g.salesSen, 0);
  const cogsSen = groups.reduce((s, g) => s + g.cogsSen, 0);
  const gpSen = salesSen - cogsSen;
  const salesExServiceSen = exServiceSen(groups);

  const opexSen = p.settings.above ? monthsAtRate(live, p.orders.filter(isAnOrder), p.lines, p.settings) : atRate(p.settings, salesExServiceSen);
  const code = p.settings.account;
  const commission = p.commission ?? null;
  const booked = commission
    ? (p.expenses.some((e) => e.code === commission.code) ? p.expenses : [...p.expenses, { code: commission.code, name: commission.name ?? commission.code, amountSen: 0 }])
        .map((e) => (e.code === commission.code ? { ...e, amountSen: e.amountSen - commission.releaseSen + commission.billSen } : e))
    : p.expenses;
  const replaced = booked.find((e) => e.code === code) ?? null;
  const accountFound = p.account != null;
  const alsoCodes = p.alsoCodes ?? new Set<string>();
  const inRate = booked.filter((e) => alsoCodes.has(e.code) && e.code !== code && e.amountSen !== 0)
    .sort((a, b) => a.code.localeCompare(b.code));
  const otherExpenses = (accountFound ? booked.filter((e) => e.code !== code) : booked)
    .filter((e) => !alsoCodes.has(e.code))
    .filter((e) => e.amountSen !== 0)
    .sort((a, b) => a.code.localeCompare(b.code));
  const otherExpensesSen = otherExpenses.reduce((s, e) => s + e.amountSen, 0);
  const otherIncome = (p.otherIncome ?? []).filter((e) => e.amountSen !== 0).sort((a, b) => a.code.localeCompare(b.code));
  const otherIncomeSen = otherIncome.reduce((s, e) => s + e.amountSen, 0);
  const netSen = gpSen + otherIncomeSen - opexSen - otherExpensesSen;

  return {
    from: p.from, to: p.to,
    orders: {
      counted: live.length,
      notDelivered: live.filter((o) => !SO_DELIVERED_OR_BEYOND.has(String(o.status))).length,
      excludedDraft, excludedCancelled,
    },
    groups,
    totals: { salesSen, cogsSen, gpSen, gpPct: pct(gpSen, salesSen), salesExServiceSen },
    operatingExpense: {
      rateBp: p.settings.rateBp, above: p.settings.above, baseSen: salesExServiceSen, amountSen: opexSen,
      account: code, accountName: p.account?.name ?? null, accountFound,
      bookedSen: accountFound ? (replaced?.amountSen ?? 0) : 0,
      also: p.alsoNamed ?? [],
      alsoBookedSen: inRate.reduce((s, e) => s + e.amountSen, 0),
    },
    inRate,
    otherIncome, otherIncomeSen,
    otherExpenses, otherExpensesSen,
    netSen, netPct: pct(netSen, salesSen),
    settings: p.settings,
    commission,
  };
}

/* ── The account part on the report's layout (docs/bugs/0912) ──────────── */

export type PerformanceLayout = {
  stored: boolean;
  baseSen: number | null;
  otherIncome: LaidNode[];
  expenses: LaidNode[];
};

const fmtRm2 = (sen: number): string =>
  new Intl.NumberFormat('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(sen) / 100);
const ratePct = (bp: number): string => `${(bp / 100).toFixed(2)}%`;

/** The sentence the computed operating expense line prints under — what it
    is, what it stands in for (owner: 在 performance P&L 要注明). ONE home: the
    screen, the CSV and the PDF all read the laid line's label. */
export const operatingExpenseLabel = (o: PerformanceReport['operatingExpense']): string => {
  const standsFor = o.accountFound
    ? `in place of ${o.account}${o.accountName ? ` ${o.accountName}` : ''}`
    : `${o.account} not in the chart — nothing replaced`;
  const also = o.also.length > 0
    ? `; also covers ${o.also.map((a) => `${a.code}${a.name ? ` ${a.name}` : ''}`).join(', ')} (with the accounts under them, less any the chart gives another department)`
    : '';
  const above = o.above ? `, ${ratePct(o.above.bp)} in a month above ${fmtRm2(o.above.sen)}` : '';
  return `Operating expense — ${ratePct(o.rateBp)} of sales excluding service (${fmtRm2(o.baseSen)})${above}, ${standsFor}${also}`;
};

export const monthWord = (ym: string): string => {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : ym;
};

/** The sentence the commission line prints under: the bills it shows, in place of the release. */
export const commissionLabel = (c: PeriodCommission): string =>
  `${c.code}${c.name ? ` ${c.name}` : ''} — the commission bills for ${c.months.length > 0 ? c.months.map(monthWord).join(', ') : 'no month in the period'}, in place of the monthly release`;

/**
 * The lower part of the Performance P&L — the other income as booked, the
 * computed operating expense, every other expense as booked — on the
 * report's tree. The computed line carries the CODE of the account it
 * replaces, so it prints exactly where the owner placed that account (and
 * under Unassigned when the chart does not carry the code — the report then
 * says so in the line's own label). % of sales on every line.
 */
export function performanceLayout(r: PerformanceReport, layout: Layout, companyId: number, stored: boolean): PerformanceLayout {
  const baseSen = r.totals.salesSen > 0 ? r.totals.salesSen : null;
  const block = (key: string): LayoutItem[] => layout.blocks[key] ?? [];
  return {
    stored,
    baseSen,
    otherIncome: layOutBlock(block('otherIncome'), r.otherIncome, companyId, baseSen),
    expenses: layOutBlock(block('expenses'), performanceExpenseLines(r), companyId, baseSen),
  };
}

/** The Performance P&L's expense lines, before any tree: the computed
 *  operating expense under the code of the account it replaces, every other
 *  expense as booked (the commission at the bills, said so), and a covered
 *  account that booked something at nil where it always sits — the money is
 *  inside the rate's line. Its own tree and the P&L's (acc/pnl-views) read them. */
export function performanceExpenseLines(r: PerformanceReport): LaidLine[] {
  const o = r.operatingExpense;
  return [
    { code: o.account, name: o.accountName ?? o.account, label: operatingExpenseLabel(o), amountSen: o.amountSen },
    ...r.otherExpenses.map((e): LaidLine => (r.commission && e.code === r.commission.code ? { ...e, label: commissionLabel(r.commission) } : e)),
    ...r.inRate.map((e) => ({ code: e.code, name: e.name, amountSen: 0 })),
  ];
}
