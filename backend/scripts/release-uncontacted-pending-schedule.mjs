#!/usr/bin/env node
/* HC-0295 (owner 2026-12-15): release the Pending Schedule stamps the board wrote
   on SO whose customer was never contacted.

   Kept: an SO whose customer was contacted (contactedForPendingSchedule: a
   Delivery Status past "To Send", or a confirmed date), and an SO a person put
   in Pending Schedule with the board's right-click (its newest board-made
   deliveryState change is to PENDING_SCHEDULE). Released: every other stamp.
   A released SO that is still ready shows in Pending Schedule again, live.

   Run AFTER the board change that stops stamping such SO is deployed; before
   it, the board re-stamps a released SO that is ready.

   MODE=plan (default) lists every SO and writes nothing. MODE=apply needs
   CONFIRM="RELEASE UNCONTACTED PENDING SCHEDULE", clears one company at a time,
   writes an audit row per SO, and re-reads on a fresh connection.

   RE-RUN: inert. A released SO has delivery_state NULL and is not selected again. */
import postgres from 'postgres';
import { readPostageOn } from './lib/mrp-claim-key.mjs';
import { pickReleasable, lastManualMoves } from './lib/release-uncontacted-pending-schedule.mjs';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'RELEASE UNCONTACTED PENDING SCHEDULE';
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

async function classify(client) {
  const stamped = await client`
    SELECT doc_no, company_id, status, delivery_message_status, amended_delivery_date::text AS amended_delivery_date
      FROM scm.mfg_sales_orders
     WHERE delivery_state = 'PENDING_SCHEDULE'
     ORDER BY company_id, doc_no`;
  const docs = stamped.map((r) => r.doc_no);
  const audit = docs.length === 0 ? [] : await client`
    SELECT so_doc_no, field_changes
      FROM scm.mfg_so_audit_log
     WHERE so_doc_no = ANY(${docs})
       AND source = 'delivery-planning'
       AND field_changes @> '[{"field":"deliveryState"}]'::jsonb
     ORDER BY created_at DESC`;
  return { stamped, ...pickReleasable(stamped, lastManualMoves(audit), await readPostageOn(client)) };
}

async function main() {
  const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'}`);
  const before = await classify(sql);
  note(`SO with a Pending Schedule stamp: ${before.stamped.length}`);
  note(`  keep, customer contacted:   ${before.keepContacted.length}`);
  note(`  keep, moved by a person:    ${before.keepManual.length}`);
  note(`  release:                    ${before.release.length}`);
  for (const so of before.keepManual) note(`  KEEP (manual) co=${so.company_id} ${so.doc_no} status=${so.status} message=${JSON.stringify(so.delivery_message_status)}`);
  for (const so of before.release) note(`  RELEASE co=${so.company_id} ${so.doc_no} status=${so.status} message=${JSON.stringify(so.delivery_message_status)}`);

  if (!APPLY || before.release.length === 0) {
    note(APPLY ? 'Nothing to release.' : `PLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    await sql.end({ timeout: 5 });
    return;
  }

  const byCompany = new Map();
  for (const so of before.release) {
    if (!byCompany.has(so.company_id)) byCompany.set(so.company_id, []);
    byCompany.get(so.company_id).push(so.doc_no);
  }
  let released = 0;
  for (const [companyId, docNos] of byCompany) {
    const done = await sql.begin(async (tx) => {
      const rows = await tx`
        UPDATE scm.mfg_sales_orders SET delivery_state = NULL
         WHERE company_id = ${companyId} AND doc_no = ANY(${docNos}) AND delivery_state = 'PENDING_SCHEDULE'
        RETURNING doc_no`;
      for (const r of rows) {
        await tx`
          INSERT INTO scm.mfg_so_audit_log (company_id, so_doc_no, action, actor_id, actor_name_snapshot, field_changes, source, note)
          VALUES (${companyId}, ${r.doc_no}, 'UPDATE_DETAILS', NULL, 'System (HC-0295 repair)',
                  ${JSON.stringify([{ field: 'deliveryState', from: 'PENDING_SCHEDULE', to: null }])}::text::jsonb,
                  'script:release-uncontacted-pending-schedule',
                  'Pending Schedule lock released: customer not contacted (HC-0295)')`;
      }
      return rows.length;
    });
    released += done;
    note(`  company ${companyId}: released ${done} of ${docNos.length}`);
  }
  await sql.end({ timeout: 5 });

  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    const after = await classify(check);
    const releasedDocs = before.release.map((s) => s.doc_no);
    const stillStamped = await check`
      SELECT doc_no FROM scm.mfg_sales_orders WHERE doc_no = ANY(${releasedDocs}) AND delivery_state IS NOT NULL`;
    const auditRows = await check`
      SELECT so_doc_no, jsonb_typeof(field_changes) AS shape FROM scm.mfg_so_audit_log
       WHERE so_doc_no = ANY(${releasedDocs}) AND source = 'script:release-uncontacted-pending-schedule'`;
    const badShape = auditRows.filter((r) => r.shape !== 'array');
    note(`VERIFIED ON A FRESH CONNECTION: released ${released}; still stamped among them ${stillStamped.length}; left to release ${after.release.length}; audit rows ${auditRows.length}, not an array ${badShape.length}`);
    if (after.keepContacted.length !== before.keepContacted.length || after.keepManual.length !== before.keepManual.length) {
      bad(`kept SO changed: contacted ${before.keepContacted.length} -> ${after.keepContacted.length}, manual ${before.keepManual.length} -> ${after.keepManual.length}`);
    }
    if (stillStamped.length > 0 || badShape.length > 0) { bad('verification failed'); process.exitCode = 1; }
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch((e) => { bad(e.message); process.exit(1); });
