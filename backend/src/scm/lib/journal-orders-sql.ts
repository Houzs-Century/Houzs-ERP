import { sql, type SQL } from 'drizzle-orm';
import type { OrderAt } from './department-showrooms';

/** The WITH parts `joinJournalOrder` reads: a company's deposit invoices, credit notes and sales invoices, each naming its order. */
export const journalOrderParts = (companyId: number): SQL => sql`di AS (
      SELECT DISTINCT ON (d.je_no) d.je_no, d.so_doc_no FROM scm.acc_deposit_invoices d
      WHERE d.company_id = ${companyId} AND d.je_no IS NOT NULL ORDER BY d.je_no
    ), cn AS (
      SELECT DISTINCT ON (n.je_no) n.je_no, COALESCE(n.so_doc_no, s.so_doc_no) AS so_doc_no
      FROM scm.acc_credit_notes n LEFT JOIN scm.sales_invoices s ON s.company_id = ${companyId} AND s.id = n.sales_invoice_id
      WHERE n.company_id = ${companyId} AND n.je_no IS NOT NULL ORDER BY n.je_no
    ), si AS (
      SELECT DISTINCT ON (s.invoice_number) s.invoice_number, s.so_doc_no FROM scm.sales_invoices s
      WHERE s.company_id = ${companyId} ORDER BY s.invoice_number
    )`;

/** The order (`o`) the journal `je` was written for, null when it names none. */
export const joinJournalOrder = (companyId: number): SQL => sql`
    LEFT JOIN di ON di.je_no = je.je_no
    LEFT JOIN cn ON cn.je_no = je.je_no
    LEFT JOIN si ON je.source_type = 'SI' AND si.invoice_number = je.source_doc_no
    LEFT JOIN scm.mfg_sales_orders o ON o.company_id = ${companyId} AND o.doc_no = COALESCE(di.so_doc_no, cn.so_doc_no, si.so_doc_no)`;

/** What tells where an order (`o`) was sold, three columns; `orderAt` reads them. */
export const ORDER_AT: SQL = sql`o.project_id, o.venue, to_char(o.so_date, 'YYYY-MM-DD') AS so_date`;
/** The order of a row that has them. */
export const orderAt = (r: Record<string, unknown>, companyId: number): OrderAt =>
  ({ project_id: r.project_id ?? null, venue: r.venue ?? null, so_date: r.so_date ?? null, company_id: companyId });
