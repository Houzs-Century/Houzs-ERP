#!/usr/bin/env node
/* restore-reschedule-line-dates — put back the 16 line dates that
 * repair-stale-reschedule-line-dates.mjs (#6309, run 47472566027) overwrote.
 *
 * Owner 2026-12-05: a line's earlier date must stay on record; the order's
 * Delivery Date simply ranks first (houzsSoLineDelivery). So the write is undone.
 *
 * TARGET: the 16 pinned line ids; each must still carry the date #6309 wrote
 * (`toDate`). It goes back to `fromDate`, the value printed by that run's plan.
 *
 * SAFETY: MODE=plan (default) writes nothing; MODE=apply needs CONFIRM. Verify
 * re-reads on a fresh connection and checks every line's stored date equals
 * `fromDate`, and that the Houzs ranking date (Delivery Date first) equals the
 * order's amended date.
 *
 * RE-RUN: idempotent; the UPDATE requires the line to still hold `toDate`.
 *
 * REVERSAL: set each id back to `toDate` (the values in RESTORE below).
 *
 * Env: DATABASE_URL (required)   MODE=plan|apply   CONFIRM (apply only)
 */
import postgres from 'postgres';

const MODE = (process.env.MODE ?? 'plan').toLowerCase();
const APPLY = MODE === 'apply';
const CONFIRM_PHRASE = 'restore the earlier line dates';

const RESTORE = [
  ['842ca104-de11-4bc7-b7fc-90c5fd768933', '2026-12-03', '2026-12-10'],
  ['f76fc31c-bc57-4370-a1cc-db9c3bd31e87', '2026-12-03', '2026-12-10'],
  ['8f970050-c402-4c4b-99f8-904d0c6baf5a', '2026-12-03', '2026-12-10'],
  ['a9f54540-4b12-4b21-905b-c62e8f35dc2a', '2026-12-03', '2026-12-10'],
  ['19f49eb3-0eca-4925-ad10-92e408652bac', '2026-12-03', '2026-12-10'],
  ['ba1222dc-0446-4559-9b5c-89627f5ea45c', '2026-12-03', '2026-12-10'],
  ['0cc3690a-e80a-4f0a-beb5-67fea8ad5556', '2026-12-03', '2026-12-10'],
  ['e410b559-90ec-4607-9b0b-b0314603cecd', '2026-12-03', '2026-12-10'],
  ['339f1a78-7969-4612-b621-18bfdcf1d7e6', '2026-12-03', '2026-12-10'],
  ['de28c3d9-5beb-4594-8cbb-667a727e8054', '2026-12-03', '2026-12-10'],
  ['13e524c8-fe02-4b3d-b4ca-30a35765eb7a', '2026-11-25', '2026-12-04'],
  ['17b54aa2-6189-41bd-a2de-d7d21bf8bfc8', '2026-11-25', '2026-12-04'],
  ['47a8e34c-08c3-4d09-980f-641cbd4946f8', '2026-11-27', '2026-12-03'],
  ['113b5c5c-b93f-43b8-bd1d-cec81156b5e5', '2026-11-27', '2026-12-03'],
  ['8287199e-6480-4860-a534-c5300a937527', '2026-12-02', '2026-12-04'],
  ['ec9dc4d8-3473-4fe6-ba77-0e15277b10e9', '2026-12-02', '2026-12-04'],
].map(([id, fromDate, toDate]) => ({ id, fromDate, toDate }));

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required.'); process.exit(2); }
if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply needs CONFIRM='${CONFIRM_PHRASE}'. Refusing to write.`);
  process.exit(2);
}

const out = (m = '') => console.log(m);
const d = (x) => (x ? new Date(x).toISOString().slice(0, 10) : '-');
const ids = RESTORE.map((r) => r.id);
const byId = new Map(RESTORE.map((r) => [r.id, r]));

const read = (sql) => sql`
  SELECT i.id, i.doc_no, i.item_code, i.line_delivery_date::date AS line_date,
         h.amended_delivery_date::date AS amended_date
    FROM scm.mfg_sales_order_items i
    JOIN scm.mfg_sales_orders h ON h.doc_no = i.doc_no AND h.company_id = i.company_id
   WHERE i.id = ANY(${ids}) AND i.company_id = 1
   ORDER BY i.doc_no, i.item_code`;

async function main() {
  out(`RESTORE earlier line dates — MODE=${MODE}`);
  const sql = postgres(process.env.DATABASE_URL, { max: 1, idle_timeout: 20 });
  const rows = await read(sql);
  const ready = rows.filter((r) => d(r.line_date) === byId.get(r.id).toDate);
  for (const r of rows) {
    const t = byId.get(r.id);
    out(`  ${r.doc_no.padEnd(16)} ${String(r.item_code).slice(0, 26).padEnd(26)} now ${d(r.line_date)} -> ${t.fromDate}  ${d(r.line_date) === t.toDate ? '' : '(not the #6309 value, skipped)'}`);
  }
  out(`${ready.length} of ${RESTORE.length} line(s) still carry the #6309 date.`);
  if (rows.length !== RESTORE.length || ready.length !== RESTORE.length) {
    out(`REFUSING: expected all ${RESTORE.length} to be found and unchanged since #6309.`);
    await sql.end({ timeout: 5 });
    process.exit(3);
  }
  if (!APPLY) {
    out(`PLAN ONLY — nothing written. To apply: MODE=apply CONFIRM='${CONFIRM_PHRASE}'`);
    await sql.end({ timeout: 5 });
    return;
  }
  let wrote = 0;
  for (const t of RESTORE) {
    const res = await sql`
      UPDATE scm.mfg_sales_order_items SET line_delivery_date = ${t.fromDate}::date
       WHERE id = ${t.id} AND company_id = 1 AND line_delivery_date::date = ${t.toDate}::date`;
    wrote += res.count ?? 0;
  }
  out(`${wrote} line(s) restored.`);
  await sql.end({ timeout: 5 });

  const v = postgres(process.env.DATABASE_URL, { max: 1, idle_timeout: 20 });
  let bad = 0;
  try {
    const check = await read(v);
    for (const r of check) {
      const t = byId.get(r.id);
      const ok = d(r.line_date) === t.fromDate && d(r.amended_date) === t.toDate;
      if (!ok) bad += 1;
      out(`  VERIFY ${r.doc_no.padEnd(16)} ${String(r.item_code).slice(0, 26).padEnd(26)} line=${d(r.line_date)} ranks on Delivery Date ${d(r.amended_date)} ${ok ? 'OK' : '*** MISMATCH ***'}`);
    }
    if (check.length !== RESTORE.length) { bad += 1; out(`  re-read found ${check.length} of ${RESTORE.length}`); }
  } finally {
    await v.end({ timeout: 5 });
  }
  out(bad === 0 ? 'VERIFIED' : 'VERIFICATION FAILED');
  if (bad !== 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
