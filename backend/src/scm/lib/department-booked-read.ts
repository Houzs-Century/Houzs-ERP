import { sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/client';
import type { Env } from '../../types';
import type { BookedOrders } from './department-booked';
import type { OrderAt } from './department-showrooms';
import { joinJournalOrder, journalOrderParts } from './journal-orders-sql';
import { stockBucketOf } from './stock-bucket';

type Db = Pick<ReturnType<typeof getDb>, 'execute'>;
type Row = Record<string, unknown>;
type Ask = { companyId: number; from: string; to: string };

const ORDER = sql`o.project_id, o.venue, to_char(o.so_date, 'YYYY-MM-DD') AS so_date`;
const orderOf = (r: Row, companyId: number): OrderAt => ({ project_id: r.project_id ?? null, venue: r.venue ?? null, so_date: r.so_date ?? null, company_id: companyId });
const inTheBooks = (a: Ask): SQL => sql`je.company_id = ${a.companyId} AND je.posted IS TRUE AND je.reversed IS NOT TRUE AND je.reversed_by_je IS NULL
      AND je.entry_date >= ${a.from}::date AND je.entry_date <= ${a.to}::date`;

const journalsOf = (db: Db, a: Ask) => db.execute<Row>(sql`
    WITH ${journalOrderParts(a.companyId)}
    SELECT je.je_no, ${ORDER}
    FROM scm.journal_entries je${joinJournalOrder(a.companyId)}
    WHERE ${inTheBooks(a)} AND o.doc_no IS NOT NULL`);

const goodsOf = (db: Db, a: Ask) => db.execute<Row>(sql`
    SELECT pi.invoice_number, g.purchase_account, o.doc_no IS NOT NULL AS bought_for, ${ORDER}, SUM(x.line_total_sen)::bigint AS sen
    FROM scm.purchase_invoices pi
    JOIN scm.purchase_invoice_items x ON x.purchase_invoice_id = pi.id
    LEFT JOIN scm.acc_item_group_accounts g ON g.company_id = ${a.companyId} AND g.group_code = upper(btrim(x.item_group))
    LEFT JOIN scm.grn_items gi ON gi.id = x.grn_item_id
    LEFT JOIN scm.purchase_order_items poi ON poi.id = gi.purchase_order_item_id
    LEFT JOIN scm.mfg_sales_order_items soi ON soi.id = poi.so_item_id
    LEFT JOIN scm.mfg_sales_orders o ON o.company_id = ${a.companyId} AND o.doc_no = soi.doc_no
    WHERE pi.company_id = ${a.companyId}
      AND EXISTS (SELECT 1 FROM scm.journal_entries je WHERE je.source_type = 'PI' AND je.source_doc_no = pi.invoice_number AND ${inTheBooks(a)})
    GROUP BY 1, 2, 3, 4, 5, 6`);

const stockOf = (db: Db, a: Ask) => db.execute<Row>(sql`
    WITH moved AS (
      SELECT COALESCE(m.movement_date, (m.created_at AT TIME ZONE 'UTC')::date) AS moved_on, m.batch_no, m.item_code, w.type, w.stock_bucket,
        COALESCE(d.so_doc_no, back.so_doc_no) AS delivered_to,
        CASE
          WHEN m.movement_type::text = 'IN' THEN abs(COALESCE(m.total_cost_sen, 0))
          WHEN m.movement_type::text = 'OUT' THEN -abs(COALESCE(m.total_cost_sen, 0))
          WHEN COALESCE(m.qty, 0) = 0 THEN COALESCE(m.total_cost_sen, 0)
          WHEN m.qty > 0 THEN abs(COALESCE(m.total_cost_sen, 0))
          ELSE -abs(COALESCE(m.total_cost_sen, 0))
        END::numeric AS sen
      FROM scm.inventory_movements m
      LEFT JOIN scm.warehouses w ON w.company_id = ${a.companyId} AND w.id = m.warehouse_id
      LEFT JOIN scm.delivery_orders d ON d.company_id = ${a.companyId} AND d.id = m.source_doc_id
      LEFT JOIN scm.delivery_returns r ON r.company_id = ${a.companyId} AND r.id = m.source_doc_id
      LEFT JOIN scm.delivery_orders back ON back.company_id = ${a.companyId} AND back.id = r.delivery_order_id
      WHERE m.company_id = ${a.companyId}
        AND upper(COALESCE(m.source_doc_type, '')) NOT IN ('PC_RECEIVE', 'PC_RETURN', 'PURCHASE_CONSIGNMENT_NOTE')
        AND COALESCE(m.source_doc_no, '') !~* '(^|-)PCR-'
    ), bought AS (
      SELECT p.po_number, i.item_code, s.doc_no, SUM(GREATEST(i.qty, 0))::numeric AS qty
      FROM scm.purchase_orders p
      JOIN scm.purchase_order_items i ON i.purchase_order_id = p.id
      LEFT JOIN scm.mfg_sales_order_items s ON s.id = i.so_item_id
      WHERE p.company_id = ${a.companyId}
      GROUP BY 1, 2, 3
    ), bought_for AS (
      SELECT b.po_number, b.item_code, b.doc_no, b.qty / NULLIF(SUM(b.qty) OVER (PARTITION BY b.po_number, b.item_code), 0) AS part FROM bought b
    ), placed AS (
      SELECT moved_on, type, stock_bucket, delivered_to AS doc_no, sen FROM moved WHERE delivered_to IS NOT NULL
      UNION ALL
      SELECT m.moved_on, m.type, m.stock_bucket, b.doc_no, m.sen * b.part
      FROM moved m JOIN bought_for b ON b.po_number = m.batch_no AND b.item_code = m.item_code
      WHERE m.delivered_to IS NULL AND b.doc_no IS NOT NULL
    )
    SELECT CASE WHEN p.moved_on < ${a.from}::date THEN '' ELSE to_char(p.moved_on, 'YYYY-MM') END AS month, p.type, p.stock_bucket, ${ORDER}, SUM(p.sen)::float8 AS sen
    FROM placed p JOIN scm.mfg_sales_orders o ON o.company_id = ${a.companyId} AND o.doc_no = p.doc_no
    WHERE p.moved_on <= ${a.to}::date
    GROUP BY 1, 2, 3, 4, 5, 6`);

/** What orders a company's booked sales, its suppliers' goods and its stock are for, over whole months: the stock by the movements
    and signs of scm.acc_stock_value_as_of (goods the company owns, on their business date). */
export async function bookedOrders(db: Db, a: Ask): Promise<BookedOrders> {
  const [journals, goods, stock] = await Promise.all([journalsOf(db, a), goodsOf(db, a), stockOf(db, a)]);
  return {
    journals: journals.map((r) => ({ jeNo: String(r.je_no), order: orderOf(r, a.companyId) })),
    goods: goods.map((r) => ({
      invoiceNo: String(r.invoice_number), account: r.purchase_account == null ? null : String(r.purchase_account),
      order: r.bought_for === true ? orderOf(r, a.companyId) : null, sen: Number(r.sen ?? 0),
    })),
    stock: stock.map((r) => ({
      month: String(r.month ?? ''), bucket: stockBucketOf({ type: r.type == null ? null : String(r.type), stock_bucket: r.stock_bucket == null ? null : String(r.stock_bucket) }),
      order: orderOf(r, a.companyId), sen: Number(r.sen ?? 0),
    })),
  };
}

/** `bookedOrders` of the live books; a failed read says why. */
export async function readBookedOrders(env: Env, a: Ask): Promise<{ ok: true; booked: BookedOrders } | { ok: false; reason: string }> {
  try {
    return { ok: true, booked: await bookedOrders(getDb(env), a) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
