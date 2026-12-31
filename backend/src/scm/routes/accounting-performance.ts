/* The Performance P&L (owner 2026-09-12; docs/bugs/0835): sales and cost of
   sales from the SALES ORDERS dated in the period (every status except DRAFT
   and CANCELLED, delivered or not), per group — bedframe / mattress / sofa /
   dining / accessory / service — with gross profit and %; operating expense
   as an adjustable rate (16%) of sales excluding service IN PLACE OF the one
   ledger account the company names (900-O001), every other expense — and
   the other income (owner 2026-09-12: performance GL 要放 other income) — as
   the ledger booked it by journal date; net. Computed live on every read.
   GET /accounting/reports/performance?from&to;
   POST /accounting/reports/performance/settings {rateBp, account, also}.
   `also`: the other accounts the rate covers (owner 2026-10-06: 2990's
   transport is inside the 16%), each with the accounts under it, less the ones
   the chart gives another department (scm/lib/department-opex.ts coveredBeside).
   A company whose books start on a day counts the orders sold from that day on
   (owner 2026-12-30, for Houzs; scm/lib/old-orders.ts).
   The arithmetic is acc/performance-pnl.ts; see accounting.md. */

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { chunkIn, paginateAll } from '../lib/paginate-all';
import { SO_NOT_AN_ORDER } from '../shared/so-deliverable-states';
import { loadAccounts, loadSums, sectionResolver, type AccountRow, type SumRow } from './accounting-reports';
import { allowedIds, resolveLayout, type ResolvedLayout } from './accounting-report-layouts';
import {
  buildPerformanceReport, loadPerformanceSettings, normaliseAlso, performanceLayout, savePerformanceSettings,
  type PerfExpense, type PerfLine, type PerfOrder, type PerformanceLayout, type PerformanceReport, type PerformanceSettings,
} from '../../acc/performance-pnl';
import { commissionForPeriod, loadCommissionFacts, type CommissionFacts } from '../../acc/performance-commission';
import { coveredBeside } from '../lib/department-opex';
import { countedFrom, loadOldOrders } from '../lib/old-orders';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
const requirePerm = (c: Ctx): boolean => hasHouzsPerm(c, 'scm.payment_voucher.post');
const NO_PERM = { error: "You don't have permission to read the financial statements." };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const who = (c: Ctx): string | null =>
  (c.get('houzsUser') as { name?: string } | undefined)?.name ?? (c.get('user') as { id?: string } | undefined)?.id ?? null;
const failed = (e: unknown): string => String((e as { message?: string })?.message ?? e);

type Sb = Parameters<typeof loadSums>[0];
/** An order of the window, with the project it is linked to and the place it was sold at: what tells a
    company's showrooms apart on the Department P&L (owner 2026-12-16). */
export type WindowOrder = PerfOrder & { project_id: number | null; venue: string | null };
export type PerfSources = {
  sums: (from: string | null, to: string | null) => Promise<{ ok: true; sums: SumRow[] } | { ok: false; reason: string }>;
  accounts: () => Promise<{ ok: true; accounts: AccountRow[] } | { ok: false; reason: string }>;
  layout: () => Promise<({ ok: true } & ResolvedLayout) | { ok: false; reason: string }>;
  settings: () => Promise<{ ok: true; settings: PerformanceSettings } | { ok: false; reason: string }>;
  orders: (from: string, to: string) => Promise<{ ok: true; orders: WindowOrder[] } | { ok: false; reason: string }>;
  lines: (docNos: string[]) => Promise<{ ok: true; lines: PerfLine[] } | { ok: false; reason: string }>;
  rateAccount: (code: string) => Promise<{ ok: true; account: { code: string; name: string } | null } | { ok: false; reason: string }>;
  /** The commission bills on the prepayment and what the release booked (owner 2026-11-25); null facts = none kept. */
  commission: () => Promise<{ ok: true; facts: CommissionFacts | null } | { ok: false; reason: string }>;
};
/** The database's orders of a window: the ones that count and, apart from them, the ones Finance marked as old
    (scm/lib/old-orders.ts). Neither holds one dated before the company's books start. */
export type PerfDbSources = Omit<PerfSources, 'orders'> & {
  orders: (from: string, to: string) => Promise<{ ok: true; orders: WindowOrder[]; old: WindowOrder[] } | { ok: false; reason: string }>;
};
const once = <T>(read: () => Promise<T>): (() => Promise<T>) => {
  let kept: Promise<T> | null = null;
  return () => (kept ??= read());
};
/** The database, as the route reads it. Every read the report needs is a
    source, so the Dashboard can answer all of them from one preloaded window
    (2026-09-22, the owner's "loading 很慢": the orders, their lines, the
    settings and the rate's account were read again for every period). */
export const perfDbSources = (sb: Sb, companyId: number, layoutIds: number[]): PerfDbSources => {
  const settings = once(() => loadPerformanceSettings(sb, companyId));
  const marked = once(async () => {
    const st = await settings();
    if (!st.ok) return st;
    return st.booksStart === null ? { ok: true as const, docs: new Set<string>() } : loadOldOrders(sb, companyId);
  });
  return {
  sums: (from, to) => loadSums(sb, companyId, from, to),
  accounts: () => loadAccounts(sb, companyId),
  layout: () => resolveLayout(sb, layoutIds, 'performance'),
  settings,
  orders: async (from, to) => {
    const [st, old] = await Promise.all([settings(), marked()]);
    if (!st.ok) return st;
    if (!old.ok) return old;
    const sos = await paginateAll<WindowOrder>((f, t) =>
      sb.from('mfg_sales_orders')
        .select('doc_no, so_date, status, delivery_fee_sen, project_id, venue')
        .eq('company_id', companyId).gte('so_date', countedFrom(from, st.booksStart)).lte('so_date', to)
        .order('so_date').order('doc_no').range(f, t));
    if (sos.error) return { ok: false, reason: failed(sos.error) };
    const read = sos.data ?? [];
    return { ok: true, orders: read.filter((o) => !old.docs.has(o.doc_no)), old: read.filter((o) => old.docs.has(o.doc_no)) };
  },
  lines: async (docNos) => {
    const its = await chunkIn<PerfLine>(docNos, (batch, f, t) =>
      sb.from('mfg_sales_order_items')
        .select('doc_no, item_group, item_code, qty, total_sen, unit_cost_sen, line_cost_sen, cancelled')
        .eq('company_id', companyId).in('doc_no', batch)
        .order('id').range(f, t));
    if (its.error) return { ok: false, reason: failed(its.error) };
    return { ok: true, lines: its.data };
  },
  rateAccount: async (code) => {
    const { data: acct, error: acctErr } = await sb.from('accounts')
      .select('account_code, account_name')
      .eq('company_id', companyId).eq('account_code', code)
      .maybeSingle();
    if (acctErr) return { ok: false, reason: failed(acctErr) };
    const row = acct as { account_code: string; account_name?: string | null } | null;
    return { ok: true, account: row ? { code: String(row.account_code), name: String(row.account_name ?? '') } : null };
  },
  commission: once(async () => {
    const st = await settings();
    return st.ok ? loadCommissionFacts(sb, companyId, st.booksStart) : st;
  }),
  };
};
export type PerformancePayload = PerformanceReport & { layout: PerformanceLayout };

/** The Performance P&L for [from, to] — the route's figures, and the Dashboard's. */
export async function buildPerformance(companyId: number, from: string, to: string, src: PerfSources): Promise<{ ok: true; report: PerformancePayload } | { ok: false; reason: string }> {
  const st = await src.settings();
  if (!st.ok) return { ok: false, reason: st.reason };

  const whole = st.settings.above ? monthsBetween(from, to) : [];
  const sos = await src.orders(whole.at(0)?.from ?? from, whole.at(-1)?.to ?? to);
  if (!sos.ok) return { ok: false, reason: sos.reason };
  const orders = sos.orders;
  const liveDocs = orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status))).map((o) => o.doc_no);
  const its = await src.lines(liveDocs);
  if (!its.ok) return { ok: false, reason: its.reason };
  const lines = its.lines;

  const [sums, accs] = await Promise.all([src.sums(from, to), src.accounts()]);
  if (!sums.ok) return { ok: false, reason: sums.reason };
  if (!accs.ok) return { ok: false, reason: accs.reason };
  const secOf = sectionResolver(accs.accounts);
  const expenses: PerfExpense[] = sums.sums
    .filter((r) => secOf(r) === 'EXPENSES')
    .map((r) => ({ code: r.code, name: r.name, amountSen: r.drSen - r.crSen }));
  const otherIncome: PerfExpense[] = sums.sums
    .filter((r) => ['OTHER INCOMES', 'EXTRA-ORDINARY INCOME'].includes(secOf(r)))
    .map((r) => ({ code: r.code, name: r.name, amountSen: r.crSen - r.drSen }));

  const acct = await src.rateAccount(st.settings.account);
  if (!acct.ok) return { ok: false, reason: acct.reason };

  /* The account part on the report's own layout (docs/bugs/0912). */
  const laid = await src.layout();
  if (!laid.ok) return { ok: false, reason: laid.reason };
  const alsoCodes = coveredBeside(st.settings, accs.accounts);
  const nameOf = new Map(accs.accounts.map((a) => [a.account_code, a.account_name ?? null]));
  const alsoNamed = st.settings.also.map((code) => ({ code, name: nameOf.get(code) ?? null }));
  const cf = await src.commission();
  if (!cf.ok) return { ok: false, reason: cf.reason };
  const commission = commissionForPeriod(cf.facts, from, to);
  const report = buildPerformanceReport({ from, to, orders, lines, expenses, otherIncome, settings: st.settings, account: acct.account, alsoCodes, alsoNamed, commission });
  return { ok: true, report: { ...report, layout: performanceLayout(report, laid.layout, companyId, laid.stored) } };
}

export const performanceReport = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!DATE.test(from) || !DATE.test(to) || from > to) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM-DD, from on or before to.' }, 400);
  }
  const sb = c.get('supabase');
  const r = await buildPerformance(co.companyId, from, to, perfDbSources(sb, co.companyId, allowedIds(c)));
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  return c.json(r.report);
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** The longest window the chart asks for (24 months; the screen asks 12). */
export const PERFORMANCE_MONTHS_MAX = 24;

export type PerformanceMonth = {
  month: string; from: string; to: string;
  salesSen: number; cogsSen: number; gpSen: number; gpPct: number | null;
  salesExServiceSen: number;
  otherIncomeSen: number; expensesSen: number; netSen: number; netPct: number | null;
  /** The month's orders, its product groups' sales and cost, and its commission bills — the
      Department P&L's Exhibition reads them (owner 2026-11-25), so the two reports agree. */
  orders: PerformanceReport['orders'];
  groups: Array<Pick<PerformanceReport['groups'][number], 'key' | 'label' | 'salesSen' | 'cogsSen'>>;
  commission: PerformanceReport['commission'];
};

/** Every month from `from` to `to` (YYYY-MM, inclusive), each as its first and last day. */
export function monthsBetween(from: string, to: string): Array<{ month: string; from: string; to: string }> {
  const out: Array<{ month: string; from: string; to: string }> = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endY = Number(to.slice(0, 4));
  const endM = Number(to.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    const month = `${y}-${String(m).padStart(2, '0')}`;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    out.push({ month, from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` });
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/** The report's sources over a window read once: settings, accounts, layout,
    the window's orders and their lines and the rate's account answered from
    memory; the ledger's sums still per period. */
export async function windowPerfSources(db: PerfSources, from: string, to: string): Promise<{ ok: true; src: PerfSources } | { ok: false; reason: string }> {
  const [st, accs, laid, sos, cf] = await Promise.all([db.settings(), db.accounts(), db.layout(), db.orders(from, to), db.commission()]);
  if (!st.ok) return { ok: false, reason: st.reason };
  if (!cf.ok) return { ok: false, reason: cf.reason };
  if (!accs.ok) return { ok: false, reason: accs.reason };
  if (!laid.ok) return { ok: false, reason: laid.reason };
  if (!sos.ok) return { ok: false, reason: sos.reason };
  const live = sos.orders.filter((o) => !SO_NOT_AN_ORDER.has(String(o.status))).map((o) => o.doc_no);
  const [its, acct] = await Promise.all([db.lines(live), db.rateAccount(st.settings.account)]);
  if (!its.ok) return { ok: false, reason: its.reason };
  if (!acct.ok) return { ok: false, reason: acct.reason };
  return {
    ok: true,
    src: {
      sums: db.sums,
      accounts: () => Promise.resolve(accs),
      layout: () => Promise.resolve(laid),
      settings: () => Promise.resolve(st),
      orders: (f, t) => Promise.resolve({ ok: true, orders: sos.orders.filter((o) => o.so_date >= f && o.so_date <= t) }),
      lines: (docNos) => {
        const wanted = new Set(docNos);
        return Promise.resolve({ ok: true, lines: its.lines.filter((l) => wanted.has(l.doc_no)) });
      },
      rateAccount: () => Promise.resolve(acct),
      commission: () => Promise.resolve(cf),
    },
  };
}

/** The months' figures, each from the report's own builder. */
export async function buildPerformanceMonths(companyId: number, from: string, to: string, db: PerfSources): Promise<{ ok: true; months: PerformanceMonth[] } | { ok: false; reason: string }> {
  const months = monthsBetween(from, to);
  const first = months.at(0);
  const last = months.at(-1);
  if (!first || !last) return { ok: true, months: [] };
  const w = await windowPerfSources(db, first.from, last.to);
  if (!w.ok) return { ok: false, reason: w.reason };
  return monthsOf(companyId, months, w.src);
}

/** The months' figures, and the same over the orders of each of `keys` alone (`keysOf`: the ones an order counts
    under), the window read once (owner 2026-12-16: a company's showrooms told apart). The commission bills are
    the company's, no key's. */
export async function buildPerformanceMonthsBy(
  companyId: number, from: string, to: string, db: PerfSources, keys: readonly string[], keysOf: (o: WindowOrder) => readonly string[],
): Promise<{ ok: true; months: PerformanceMonth[]; by: Map<string, PerformanceMonth[]> } | { ok: false; reason: string }> {
  const months = monthsBetween(from, to);
  const first = months.at(0);
  const last = months.at(-1);
  if (!first || !last) return { ok: true, months: [], by: new Map(keys.map((k) => [k, []] as const)) };
  const w = await windowPerfSources(db, first.from, last.to);
  if (!w.ok) return { ok: false, reason: w.reason };
  const summed = new Map<string, ReturnType<PerfSources['sums']>>();
  const src: PerfSources = {
    ...w.src,
    sums: (f, t) => {
      const key = `${String(f)}|${String(t)}`;
      const got = summed.get(key) ?? w.src.sums(f, t);
      summed.set(key, got);
      return got;
    },
  };
  const whole = await monthsOf(companyId, months, src);
  if (!whole.ok) return whole;
  const by = new Map<string, PerformanceMonth[]>();
  for (const key of keys) {
    const own = await monthsOf(companyId, months, {
      ...src,
      orders: async (f, t) => { const r = await src.orders(f, t); return r.ok ? { ok: true, orders: r.orders.filter((o) => keysOf(o).includes(key)) } : r; },
      commission: () => Promise.resolve({ ok: true, facts: null }),
    });
    if (!own.ok) return own;
    by.set(key, own.months);
  }
  return { ok: true, months: whole.months, by };
}

async function monthsOf(companyId: number, months: ReturnType<typeof monthsBetween>, src: PerfSources): Promise<{ ok: true; months: PerformanceMonth[] } | { ok: false; reason: string }> {
  const out: PerformanceMonth[] = [];
  for (const m of months) {
    const r = await buildPerformance(companyId, m.from, m.to, src);
    if (!r.ok) return { ok: false, reason: `${m.month}: ${r.reason}` };
    const p = r.report;
    out.push({
      month: m.month, from: m.from, to: m.to,
      salesSen: p.totals.salesSen, cogsSen: p.totals.cogsSen, gpSen: p.totals.gpSen, gpPct: p.totals.gpPct,
      salesExServiceSen: p.totals.salesExServiceSen,
      otherIncomeSen: p.otherIncomeSen, expensesSen: p.operatingExpense.amountSen + p.otherExpensesSen,
      netSen: p.netSen, netPct: p.netPct,
      orders: p.orders,
      groups: p.groups.map((g) => ({ key: g.key, label: g.label, salesSen: g.salesSen, cogsSen: g.cogsSen })),
      commission: p.commission,
    });
  }
  return { ok: true, months: out };
}

export const performanceMonthsHandler = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!MONTH.test(from) || !MONTH.test(to) || from > to) {
    return c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM, from on or before to.' }, 400);
  }
  if (monthsBetween(from, to).length > PERFORMANCE_MONTHS_MAX) {
    return c.json({ error: 'bad_range', message: `At most ${PERFORMANCE_MONTHS_MAX} months.` }, 400);
  }
  const sb = c.get('supabase');
  const r = await buildPerformanceMonths(co.companyId, from, to, perfDbSources(sb, co.companyId, allowedIds(c)));
  if (!r.ok) return c.json({ error: 'load_failed', reason: r.reason }, 500);
  return c.json({ from, to, months: r.months });
};

export const savePerformanceSettingsHandler = async (c: Ctx): Promise<Response> => {
  if (!requirePerm(c)) return c.json(NO_PERM, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { rateBp?: unknown; account?: unknown; also?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const rateBp = Number(body.rateBp);
  if (!Number.isInteger(rateBp) || rateBp < 0 || rateBp > 10000) {
    return c.json({ error: 'bad_rate', message: 'The operating expense rate is whole basis points from 0 to 10000 (0% to 100%).' }, 400);
  }
  const account = String(body.account ?? '').trim().toUpperCase();
  if (account === '' || account.length > 32) {
    return c.json({ error: 'account_required', message: 'Name the ledger account the rate stands in for (900-O001).' }, 400);
  }
  const also = normaliseAlso(body.also ?? [], account);
  if (also.length > 40 || also.some((code) => code.length > 32 || !/^[A-Z0-9-]+$/.test(code))) {
    return c.json({ error: 'bad_also', message: 'The other accounts the rate covers are account codes (900-T004), at most 40.' }, 400);
  }
  const saved = await savePerformanceSettings(c.get('supabase'), co.companyId, { rateBp, account, also }, who(c));
  if (!saved.ok) return c.json({ error: 'save_failed', reason: saved.reason }, 500);
  return c.json({ ok: true, settings: { rateBp, account, also } });
};
