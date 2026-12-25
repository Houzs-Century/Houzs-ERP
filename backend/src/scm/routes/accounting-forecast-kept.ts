// ----------------------------------------------------------------------------
// accounting-forecast-kept — what the Forecast P&L sets beside Actual (owner 2026-12-22:
// Actual and the forecast are hard to compare month by month, Actual is the reference he
// forecasts from, and the purchases go by supplier as on Hookka's page; 「做」).
//
//   GET /accounting/forecast/kept?from=YYYY-MM&to=YYYY-MM     each month's forecast as kept
//                                                             (scm/lib/forecast-kept.ts), and
//                                                             the new orders each month took
//   GET /accounting/forecast/bought?from=YYYY-MM&to=YYYY-MM   what each supplier billed each
//                                                             purchase line month by month
//                                                             (purchase invoices and AP
//                                                             invoices, every supplier)
//
// Reads only; the statements' key; every read carries the active company's predicate.
// ----------------------------------------------------------------------------

import { sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import type { Env } from '../../types';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { loadKept } from '../lib/forecast-kept';
import { FORECAST_MONTH_RE, isPurchaseAccount } from '../shared/forecast-pnl';
import { NO_READ, READ_PERM, billedBySupplier, loadForecastAccounts, loadSupplierBills, loadSupplierMaster } from './accounting-forecast';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Hono's context, typed as the neighbouring accounting routes type it
type Ctx = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PostgREST client is untyped here, as in the accounting routes that pass it
type Sb = any;

/** The most months one read covers. */
export const KEPT_MONTHS_MAX = 24;
const monthIndex = (m: string): number => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const monthEnd = (m: string): string => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`;
};

type Range = { ok: true; from: string; to: string } | { ok: false; res: Response };
function rangeOf(c: Ctx): Range {
  const from = String(c.req.query('from') ?? '').trim();
  const to = String(c.req.query('to') ?? '').trim();
  if (!FORECAST_MONTH_RE.test(from) || !FORECAST_MONTH_RE.test(to) || from > to) {
    return { ok: false, res: c.json({ error: 'bad_range', message: 'from and to must be YYYY-MM, from on or before to.' }, 400) };
  }
  if (monthIndex(to) - monthIndex(from) + 1 > KEPT_MONTHS_MAX) return { ok: false, res: c.json({ error: 'bad_range', message: `At most ${KEPT_MONTHS_MAX} months.` }, 400) };
  return { ok: true, from, to };
}

/** The orders taken each month from `from` to `to` (drafts and cancelled ones left out), as the forecast's new orders count them. */
export async function newOrdersByMonth(env: Env, companyId: number, from: string, to: string): Promise<{ ok: true; byMonth: Record<string, number> } | { ok: false; reason: string }> {
  try {
    const rows = await getDb(env).execute<Record<string, unknown>>(sql`
      SELECT to_char(o.so_date, 'YYYY-MM') AS month, SUM(o.local_total_sen)::bigint AS sen
      FROM scm.mfg_sales_orders o
      WHERE o.company_id = ${companyId} AND o.status::text NOT IN ('DRAFT', 'CANCELLED')
        AND o.so_date >= ${`${from}-01`}::date AND o.so_date <= ${monthEnd(to)}::date
      GROUP BY 1`);
    return { ok: true, byMonth: Object.fromEntries(rows.map((r) => [String(r.month), Number(r.sen ?? 0)])) };
  } catch (e) {
    return { ok: false, reason: `the orders: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export const forecastKeptHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_READ, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const r = rangeOf(c);
  if (!r.ok) return r.res;
  const sb = c.get('supabase');
  const [kept, orders] = await Promise.all([loadKept(sb, co.companyId, r.from, r.to), newOrdersByMonth(c.env, co.companyId, r.from, r.to)]);
  if (!kept.ok) return c.json({ error: 'load_failed', reason: kept.reason }, 500);
  if (!orders.ok) return c.json({ error: 'load_failed', reason: orders.reason }, 500);
  return c.json({ from: r.from, to: r.to, months: kept.months, newOrders: orders.byMonth });
};

export const forecastBoughtHandler = async (c: Ctx): Promise<Response> => {
  if (!hasHouzsPerm(c, READ_PERM)) return c.json(NO_READ, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const r = rangeOf(c);
  if (!r.ok) return r.res;
  const sb = c.get('supabase');
  const [accs, master, bills] = await Promise.all([
    loadForecastAccounts(sb, co.companyId), loadSupplierMaster(sb, co.companyId), loadSupplierBills(sb, co.companyId, `${r.from}-01`, monthEnd(r.to)),
  ]);
  if (!accs.ok) return c.json({ error: 'load_failed', reason: accs.reason }, 500);
  if (!master.ok) return c.json({ error: 'load_failed', reason: master.reason }, 500);
  if (!bills.ok) return c.json({ error: 'load_failed', reason: bills.reason }, 500);
  const idOf = new Map(master.rows.map((s) => [String(s.code), String(s.id)] as const));
  const lines: Record<string, Record<string, Record<string, number>>> = {};
  const billed = billedBySupplier(bills.rows, new Set(accs.accounts.filter(isPurchaseAccount).map((a) => a.code)));
  for (const [code, byAccount] of billed) {
    const id = idOf.get(code);
    if (id === undefined) continue;
    for (const [account, byMonth] of byAccount) (lines[account] ??= {})[id] = byMonth;
  }
  const months: string[] = [];
  for (let i = monthIndex(r.from); i <= monthIndex(r.to); i += 1) months.push(`${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
  return c.json({ months, lines });
};
