#!/usr/bin/env node
// Read-only: Sales Orders whose header `deposit_sen` has NO `is_deposit` payment
// row behind it, so `soPaidSen` (src/scm/shared/so-outstanding.ts) counts the
// header figure as money received ON TOP of the payment rows.
//
// 2990-SO-2612-016 is the case that found it: the deposit row booked at create
// (RM 1,620 cash) was deleted and re-keyed as RM 1,558 card on the Payments tab.
// The delete left deposit_sen = 162000, so Paid read 1,620 + 1,558 = 3,178 on the
// PDF and the header balance went to -63.
//
// Buckets (one order lands in the first that matches):
//   DELETED_DEPOSIT_ROW  the audit log shows an automatic deposit row was booked
//                        (create / scan) and the order has since lost it.
//   SCAN                 slip_image_key set (docs/bugs/0785 class).
//   IMPORTED             linked_ac_docno set (AutoCount cutover / pull).
//   OTHER                anything else — the legacy header-only deposit.
// Each bucket says how many also carry payment rows (Paid is doubled right now)
// and how many read as over-collected.
//
// Strictly SELECTs. Exits 0 for every real answer.
import "./lib/public-log-guard.mjs";
import postgres from 'postgres';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const LIMIT = Math.min(300, Number(process.env.LIMIT || 80));
const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const note = (m = '') => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const rm = (sen) => `RM ${(Number(sen ?? 0) / 100).toFixed(2)}`;

async function main() {
  const rows = await sql`
    WITH pay AS (
      SELECT so_doc_no, company_id,
             sum(amount_sen)::bigint AS ledger_sen, count(*)::int AS n_rows,
             bool_or(coalesce(is_deposit, false)) AS has_dep
        FROM scm.mfg_sales_order_payments
       GROUP BY so_doc_no, company_id
    ),
    auto_dep AS (
      SELECT DISTINCT so_doc_no
        FROM scm.mfg_so_audit_log
       WHERE action = 'ADD_PAYMENT'
         AND source IN ('automation', 'script')
    ),
    del AS (
      SELECT DISTINCT so_doc_no FROM scm.mfg_so_audit_log WHERE action = 'DELETE_PAYMENT'
    )
    SELECT s.doc_no, s.company_id, s.status, s.created_at::text AS created_at,
           s.deposit_sen::bigint AS deposit_sen,
           coalesce(nullif(s.total_revenue_sen, 0), s.local_total_sen)::bigint AS total_sen,
           coalesce(p.ledger_sen, 0)::bigint AS ledger_sen,
           coalesce(p.n_rows, 0) AS n_rows,
           (s.slip_image_key IS NOT NULL) AS is_scan,
           (s.linked_ac_docno IS NOT NULL) AS is_imported,
           (a.so_doc_no IS NOT NULL) AS had_auto_row,
           (d.so_doc_no IS NOT NULL) AS had_delete
      FROM scm.mfg_sales_orders s
      LEFT JOIN pay p ON p.so_doc_no = s.doc_no AND p.company_id = s.company_id
      LEFT JOIN auto_dep a ON a.so_doc_no = s.doc_no
      LEFT JOIN del d ON d.so_doc_no = s.doc_no
     WHERE s.deposit_sen > 0
       AND s.status <> 'CANCELLED'
       AND coalesce(p.has_dep, false) = false
     ORDER BY s.created_at DESC`;

  const denom = await sql`
    SELECT company_id,
           count(*)::int AS live,
           count(*) FILTER (WHERE deposit_sen > 0)::int AS with_header_deposit
      FROM scm.mfg_sales_orders WHERE status <> 'CANCELLED'
     GROUP BY company_id ORDER BY company_id`;
  note('=== denominator (non-cancelled orders)');
  for (const d of denom) note(`company ${d.company_id}: ${d.live} live, ${d.with_header_deposit} with header deposit_sen > 0`);

  const bucketOf = (r) => (r.had_auto_row && r.had_delete) ? 'DELETED_DEPOSIT_ROW'
    : r.is_scan ? 'SCAN' : r.is_imported ? 'IMPORTED' : 'OTHER';
  const agg = new Map();
  for (const r of rows) {
    const k = `${r.company_id}|${bucketOf(r)}`;
    const a = agg.get(k) ?? { n: 0, withRows: 0, over: 0, dep: 0, first: r.created_at, last: r.created_at };
    a.n += 1; a.dep += Number(r.deposit_sen);
    if (r.n_rows > 0) a.withRows += 1;
    if (Number(r.deposit_sen) + Number(r.ledger_sen) > Number(r.total_sen)) a.over += 1;
    if (r.created_at < a.first) a.first = r.created_at;
    if (r.created_at > a.last) a.last = r.created_at;
    agg.set(k, a);
  }
  note('');
  note(`=== unbacked header deposits: ${rows.length} orders`);
  for (const [k, a] of [...agg.entries()].sort()) {
    const [co, b] = k.split('|');
    note(`company ${co} ${b}: ${a.n} orders, ${a.withRows} with payment rows, ${a.over} read over-collected, header total ${rm(a.dep)}, created ${a.first.slice(0, 10)} .. ${a.last.slice(0, 10)}`);
  }
  note('');
  note(`=== newest ${LIMIT}`);
  for (const r of rows.slice(0, LIMIT)) {
    note(`${r.doc_no} co${r.company_id} ${r.status} ${r.created_at.slice(0, 10)} ${bucketOf(r)} header ${rm(r.deposit_sen)} ledger ${rm(r.ledger_sen)} (${r.n_rows} rows) total ${rm(r.total_sen)}`);
  }
}

main().then(() => sql.end()).catch(async (e) => { console.error(e.message); await sql.end(); process.exit(1); });
