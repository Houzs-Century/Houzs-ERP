import type { Sql } from 'postgres';
import { DO_NOT_DELIVERED_STATES } from '../shared/do-shipped-states';
import { activeCompanyId, allowedCompanyIds, scopeToCompany, type CompanyScopeCtx } from './companyScope';
import { paginateAll } from './paginate-all';

const NOT_DELIVERED = DO_NOT_DELIVERED_STATES.map((s) => `'${s}'`).join(', ');

/**
 * The orders the DO picker can still ship from: every non-cancelled order with a
 * line where qty - linked delivered + returned > 0, plus every order with any DO
 * line not linked to an SO line (soDeliverableRemaining attributes those in JS, so
 * those orders always go to it). A superset of the orders soDeliverableRemaining
 * answers remaining > 0 for, returned as doc numbers only.
 */
export const OPEN_DELIVERABLE_DOCS_SQL = `
WITH so AS (
  SELECT doc_no FROM scm.mfg_sales_orders
   WHERE status::text <> 'CANCELLED' AND ($1::text IS NULL OR company_id = $1::text::bigint)
),
lines AS (
  SELECT id, doc_no, coalesce(qty, 0) AS qty FROM scm.mfg_sales_order_items
   WHERE doc_no IN (SELECT doc_no FROM so) AND cancelled = false
),
shipped AS (
  SELECT l.id, l.so_item_id, coalesce(l.qty, 0) AS qty
    FROM scm.delivery_order_items l JOIN scm.delivery_orders d ON d.id = l.delivery_order_id
   WHERE l.so_item_id IN (SELECT id FROM lines)
     AND upper(coalesce(d.status::text, '')) NOT IN (${NOT_DELIVERED})
),
shipped_sum AS (SELECT so_item_id, sum(qty) AS qty FROM shipped GROUP BY so_item_id),
returned AS (
  SELECT s.so_item_id, sum(coalesce(ri.qty_returned, 0)) AS qty
    FROM scm.delivery_return_items ri
    JOIN scm.delivery_returns r ON r.id = ri.delivery_return_id
    JOIN shipped s ON s.id = ri.do_item_id
   WHERE upper(coalesce(r.status::text, '')) <> 'CANCELLED'
   GROUP BY s.so_item_id
),
open_docs AS (
  SELECT DISTINCT l.doc_no
    FROM lines l
    LEFT JOIN shipped_sum s ON s.so_item_id = l.id
    LEFT JOIN returned r ON r.so_item_id = l.id
   WHERE l.qty - coalesce(s.qty, 0) + coalesce(r.qty, 0) > 0
)
SELECT so.doc_no FROM so
 WHERE so.doc_no IN (SELECT doc_no FROM open_docs)
    OR EXISTS (SELECT 1 FROM scm.delivery_orders d JOIN scm.delivery_order_items u ON u.delivery_order_id = d.id
                WHERE d.so_doc_no = so.doc_no AND u.so_item_id IS NULL)
 ORDER BY so.doc_no DESC`;

export async function openDeliverableDocNosSql(sql: Sql, companyId: number | null): Promise<string[]> {
  const rows = await sql.unsafe<Array<{ doc_no: string }>>(OPEN_DELIVERABLE_DOCS_SQL, [companyId == null ? null : String(companyId)] as never[]);
  return rows.map((r) => r.doc_no);
}

/**
 * The doc numbers GET /deliverable-so-lines reads when no ?docNos is given:
 * the SQL pre-filter when Hyperdrive answers, else every non-cancelled order of
 * the active company (the read this replaced). Company scope is scopeToCompany's.
 */
export async function deliverableDocNos(
  c: CompanyScopeCtx,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped SCM client
  sb: any,
  sql: () => Sql,
): Promise<{ docNos: string[] } | { error: { message: string } }> {
  const active = activeCompanyId(c) ?? null;
  if (active == null && allowedCompanyIds(c) !== undefined) return { docNos: [] };
  try {
    return { docNos: await openDeliverableDocNosSql(sql(), active) };
  } catch (e) {
    console.warn(`[deliverable-so-lines] SQL pre-filter failed, read every order: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
  }
  const { data, error } = await paginateAll<{ doc_no: string }>((from, to) => scopeToCompany(sb
    .from('mfg_sales_orders')
    .select('doc_no, status')
    .neq('status', 'CANCELLED'), c)
    .order('doc_no', { ascending: false })
    .range(from, to));
  if (error) return { error };
  return { docNos: (data ?? []).map((s) => s.doc_no).filter(Boolean) };
}
