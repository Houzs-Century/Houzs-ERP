import { resolveDatabaseUrl } from '../../db/pg';
import { activeCompanyId, allowedCompanyIds, type CompanyScopeCtx } from './companyScope';
import { LISTED_VERDICTS, NO_VERDICT_LISTED_FROM } from './fair-pending';

/** Tables whose badge counts rows in one status. */
export type StatusCountTable = 'po_amendments' | 'product_requests' | 'so_payment_backdate_requests' | 'stock_takes';

const COMPANY = `($1::text IS NULL OR company_id = $1::text::bigint)`;

export const FAIR_PENDING_COUNT_SQL = `
SELECT count(*)::int AS n FROM scm.mfg_sales_orders
 WHERE ${COMPANY}
   AND (fair_match IN (${LISTED_VERDICTS.map((v) => `'${v}'`).join(', ')})
        OR (fair_match IS NULL AND so_date::text >= '${NO_VERDICT_LISTED_FROM}'))
   AND project_id IS NULL AND status::text <> 'CANCELLED' AND fair_put_aside_at IS NULL`;

export const PAYMENT_WAITING_COUNT_SQL = `
SELECT count(*)::int AS n FROM scm.acc_payment_requests r
  LEFT JOIN scm.ap_invoices i ON i.id = r.ap_invoice_id
  LEFT JOIN scm.payment_vouchers v ON v.id = r.pv_id
 WHERE ($1::text IS NULL OR r.company_id = $1::text::bigint)
   AND ((r.status = 'SUBMITTED' AND (r.refund_source_doc_no IS NULL OR r.refund_approved_at IS NOT NULL))
     OR (r.status = 'VOUCHERED' AND r.ap_invoice_id IS NOT NULL AND i.status::text = 'CANCELLED')
     OR (r.status = 'VOUCHERED' AND r.ap_invoice_id IS NULL AND (r.pv_id IS NULL OR v.status::text = 'CANCELLED')))`;

export const SO_AMENDMENT_PENDING_SQL = `
SELECT count(*)::int AS n FROM scm.so_amendments
 WHERE ${COMPANY} AND status::text = 'REQUESTED'
   AND (lane = ANY(string_to_array($2::text, ',')) OR (lane IS NULL AND $3::boolean))`;

export const statusCountSql = (table: StatusCountTable, status: string): string =>
  `SELECT count(*)::int AS n FROM scm.${table} WHERE ${COMPANY} AND status::text = '${status}'`;

/** The request's `env.DB`: on Postgres it is the D1 shim over Hyperdrive (middleware/db.ts). */
export type CountDb = { prepare(query: string): { bind(...args: unknown[]): { first<T>(): Promise<T | null> } } };

type BadgeCtx = CompanyScopeCtx & { env?: { HYPERDRIVE?: { connectionString: string }; DATABASE_URL?: string; DB?: unknown } };

/** Runs one count query; `args` follow the company id ($1). */
export async function countSql(db: CountDb, text: string, companyId: number | null, ...args: unknown[]): Promise<number> {
  const row = await db.prepare(text).bind(companyId == null ? null : String(companyId), ...args).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/**
 * A badge count through Hyperdrive, which writes no Supabase API log row (the
 * PostgREST read it replaces writes one per request, every minute per open tab).
 * It reuses the request's env.DB connection, which company context has already
 * opened. Company scope is scopeToCompany's: the active company, nothing when the
 * caller is granted none, unscoped when the company context is unresolved. Null
 * when env.DB is not Postgres (unit tests, D1) or the query fails: the caller
 * then runs its PostgREST read.
 */
export async function badgeCountViaSql(
  c: BadgeCtx,
  count: (db: CountDb, companyId: number | null) => Promise<number>,
): Promise<number | null> {
  const active = activeCompanyId(c) ?? null;
  if (active == null && allowedCompanyIds(c) !== undefined) return 0;
  if (!c.env?.DB || !resolveDatabaseUrl(c.env)) return null;
  try {
    return await count(c.env.DB as CountDb, active);
  } catch (e) {
    console.warn(`[badge-count] SQL failed, reading through PostgREST: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    return null;
  }
}
