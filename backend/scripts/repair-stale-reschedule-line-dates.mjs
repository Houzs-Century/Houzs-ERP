#!/usr/bin/env node
/* repair-stale-reschedule-line-dates — lines left on the order's OLD date after
 * Delivery Planning rescheduled the order (owner 2026-12-05, option A).
 *
 * THE FAULT. The planning PATCH wrote only `amended_delivery_date`. Lines whose
 * own date was set by an earlier amendment cascade (overridden = true) kept the
 * customer date, and the allocator ranks a line by its own date first, so those
 * lines kept competing for stock on the old day. The PATCH now moves such lines
 * (so-line-date-follow.ts); this script repairs the ones left behind before.
 *
 * TARGET: company 1, open order, `amended_delivery_date` set and different from
 * `customer_delivery_date`, line overridden with a date EQUAL to the customer date.
 * Pinned to the four orders measured on 2026-12-05 (16 lines; HC-SO-006437 carries 10); refuses otherwise.
 * A line dated deliberately differently is not selected and not touched.
 *
 * SAFETY: MODE=plan (default) writes nothing; MODE=apply needs CONFIRM. The
 * verify step re-reads on a fresh connection and checks the SHAPE: every target's
 * effective date now equals the order's amended date.
 *
 * RE-RUN: idempotent; the UPDATE carries `line_delivery_date = customer date`, so a
 * second run selects nothing.
 *
 * REVERSAL: the plan prints each line's id and old date; set
 * `line_delivery_date` back to that value for those ids.
 *
 * Env: DATABASE_URL (required)   MODE=plan|apply   CONFIRM (apply only)
 */
import postgres from 'postgres';

const MODE = (process.env.MODE ?? 'plan').toLowerCase();
const APPLY = MODE === 'apply';
const CONFIRM_PHRASE = 'move stale line dates to the rescheduled date';
const DOCS = ['HC-SO-006437', 'HC-SO-008559', 'HC-SO-010593', 'HC-SO-2610-414'];
const EXPECTED_ROWS = 16;

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required.'); process.exit(2); }
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply needs CONFIRM='${CONFIRM_PHRASE}'. Refusing to write.`);
  process.exit(2);
}

const out = (m = '') => console.log(m);
const d = (x) => (x ? new Date(x).toISOString().slice(0, 10) : '-');
const sql = postgres(process.env.DATABASE_URL, { max: 1, idle_timeout: 20 });

const targets = () => sql`
  SELECT i.id, i.doc_no, i.item_code, i.line_delivery_date::date AS line_date,
         h.customer_delivery_date::date AS customer_date, h.amended_delivery_date::date AS amended_date, h.status
    FROM scm.mfg_sales_order_items i
    JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no AND h.company_id = i.company_id
   WHERE h.company_id = 1
     AND h.doc_no = ANY(${DOCS})
     AND COALESCE(i.cancelled, false) = false
     AND COALESCE(i.line_delivery_date_overridden, false) = true
     AND h.amended_delivery_date IS NOT NULL
     AND h.amended_delivery_date::date <> h.customer_delivery_date::date
     AND i.line_delivery_date::date = h.customer_delivery_date::date
     AND h.status::text NOT IN ('CANCELLED','CLOSED','SHIPPED','DELIVERED','INVOICED','DRAFT')
     AND NOT EXISTS (
       SELECT 1 FROM scm.delivery_order_items di
         JOIN scm.delivery_orders o ON o.id = di.delivery_order_id
        WHERE di.so_item_id = i.id AND UPPER(COALESCE(o.status::text, '')) <> 'CANCELLED')
   ORDER BY i.doc_no, i.item_code`;

async function main() {
  out(`REPAIR stale reschedule line dates — MODE=${MODE}`);
  const rows = await targets();
  out(`${rows.length} line(s) matched (expected ${EXPECTED_ROWS}).`);
  for (const r of rows) {
    out(`  ${r.id} ${r.doc_no.padEnd(16)} ${String(r.item_code).slice(0, 26).padEnd(26)} line ${d(r.line_date)} -> ${d(r.amended_date)}  [${r.status}]`);
  }
  if (rows.length !== EXPECTED_ROWS) {
    out(`REFUSING: expected exactly ${EXPECTED_ROWS}, found ${rows.length}. Re-check before writing.`);
    await sql.end({ timeout: 5 });
    process.exit(3);
  }
  if (!APPLY) {
    out(`PLAN ONLY — nothing written. To apply: MODE=apply CONFIRM='${CONFIRM_PHRASE}'`);
    await sql.end({ timeout: 5 });
    return;
  }
  let wrote = 0;
  for (const r of rows) {
    const res = await sql`
      UPDATE scm.mfg_sales_order_items SET line_delivery_date = ${d(r.amended_date)}::date
       WHERE id = ${r.id} AND company_id = 1 AND line_delivery_date::date = ${d(r.customer_date)}::date`;
    wrote += res.count ?? 0;
  }
  out(`${wrote} line(s) written.`);
  const ids = rows.map((r) => r.id);
  await sql.end({ timeout: 5 });

  const v = postgres(process.env.DATABASE_URL, { max: 1, idle_timeout: 20 });
  let bad = 0;
  try {
    const check = await v`
      SELECT i.doc_no, i.item_code,
             CASE WHEN COALESCE(i.line_delivery_date_overridden,false) AND i.line_delivery_date IS NOT NULL
                  THEN i.line_delivery_date::date
                  ELSE COALESCE(h.amended_delivery_date::date, h.customer_delivery_date::date) END AS effective,
             h.amended_delivery_date::date AS amended_date
        FROM scm.mfg_sales_order_items i
        JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no AND h.company_id = i.company_id
       WHERE i.id = ANY(${ids})`;
    for (const r of check) {
      const ok = d(r.effective) === d(r.amended_date);
      if (!ok) bad += 1;
      out(`  VERIFY ${r.doc_no.padEnd(16)} ${String(r.item_code).slice(0, 26).padEnd(26)} effective=${d(r.effective)} ${ok ? 'OK' : '*** NOT THE RESCHEDULED DATE ***'}`);
    }
    if (check.length !== ids.length) { bad += 1; out(`  re-read found ${check.length} of ${ids.length}`); }
  } finally {
    await v.end({ timeout: 5 });
  }
  out(bad === 0 ? 'VERIFIED' : 'VERIFICATION FAILED');
  if (bad !== 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
