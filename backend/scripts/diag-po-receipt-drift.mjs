#!/usr/bin/env node
// READ-ONLY drift probe: does every PO line's stored received_qty still agree
// with the GRN lines that actually received against it?
//
// WHY THIS EXISTS. On 2026-07-31 an operator opened 2990-PO-2606-024, saw
// "ORD 5 / RCV 3 / BAL 2" on an order whose two GRNs had received all 10 units
// eleven days earlier, and asked why. Eleven POs turned out to be wrong the same
// way: 2990-GRN-2607-011 through -021 (2026-07-14 04:24Z .. 07-22 02:21Z) each
// posted, each put its stock into inventory, and not one moved its PO. The cause
// is structural — postGrnAndRollup flips the GRN to POSTED first and recounts
// second, and the recount cannot throw (a receipt must not un-receive itself), so
// a failure after the flip left a console.error in a log with no retention and
// nothing else. RM 25,518.50 of goods already in the warehouse read as
// outstanding, and those PO lines kept being offered by the convert-to-GRN
// picker, for nine days, in silence.
//
// The recount now records its own failures (GRN audit trail + recountError on the
// response). This probe is the part that does NOT depend on the failing code
// noticing: it compares state against the ledger, so it catches drift from causes
// nobody predicted — including whatever caused the 07-14 window, which was never
// identified.
//
// EXITS NON-ZERO WHEN IT FINDS DRIFT. That is the entire point. A probe that
// only prints is another log nobody reads; the schedule below turns a red run
// into the notification that was missing.
import "./lib/public-log-guard.mjs";
import postgres from "postgres";
import { growthAlarm, knownLines } from "./lib/known-allowed.mjs";
import { PO_DRIFT_SQL, judgePoDrift } from "./lib/po-receipt-drift.mjs";

const DST = process.env.DATABASE_URL;
if (!DST) { console.error("need DATABASE_URL"); process.exit(2); }
const db = postgres(DST, { ssl: "require", prepare: false, max: 1 });

async function main() {
  const { fresh, known, grew } = judgePoDrift(await db.unsafe(PO_DRIFT_SQL));

  /* Second signal, independent of the first: the recount now leaves a row when it
     fails. A hit here without matching drift above means a failure that later
     self-healed — still worth seeing, because it names the window. */
  let auditRows = [];
  try {
    auditRows = await db`
      SELECT entity_doc_no, created_at, note
      FROM scm.entity_audit_log
      WHERE action = 'RECOUNT_FAILED'
        AND created_at > NOW() - INTERVAL '30 days'
      ORDER BY created_at DESC
      LIMIT 50`;
  } catch {
    /* Pre-dates the verb, or the table is unreachable — the drift check above is
       the load-bearing half and has already run. */
  }

  if (auditRows.length > 0) {
    console.log(`=== recount failures recorded in the last 30 days: ${auditRows.length} ===`);
    for (const r of auditRows) {
      console.log(`  ${String(r.created_at ?? "").slice(0, 19)}  ${r.entity_doc_no ?? "(no doc no)"}  ${r.note ?? ""}`);
    }
    console.log("");
  }

  console.log("=== PO receipt drift: cases a written rule allows ===");
  for (const line of knownLines(known)) console.log(line);
  console.log("");

  if (fresh.length === 0 && grew.length === 0) {
    console.log("=== PO receipt drift: NOTHING NEW ===");
    console.log("  every other PO line's received_qty agrees with its live GRN lines.");
    if (auditRows.length > 0) {
      console.log("  (recount failures WERE recorded above; they did not leave drift behind.)");
    }
    return 0;
  }

  for (const k of grew) {
    console.error(`=== ${growthAlarm(k)} ===`);
    printLines(k.rows);
  }
  if (fresh.length > 0) {
    const orders = new Set(fresh.map((r) => `${r.company_id}/${r.po_number}`)).size;
    console.error(`=== PO receipt drift: ${fresh.length} line(s) on ${orders} purchase order(s) that no rule explains ===`);
    console.error("  received_qty disagrees with the GRN lines that received against it.");
    printLines(fresh);
  }
  console.error("");
  console.error("  FIX: recount only the orders listed here. Do NOT replay 0230_po_received_qty_backfill.sql:");
  console.error("       it zeroes the received quantities copied from AutoCount (docs/autocount-remigration-runbook.md 5.4).");
  return 1;
}

function printLines(rows) {
  for (const r of rows) {
    console.error(
      `  co=${r.company_id}  ${r.po_number}  ordered=${r.ordered}  stored=${r.stored}  actual=${r.live}  status=${r.po_status}`,
    );
  }
}

let code = 2;
try {
  code = await main();
} catch (e) {
  console.error("probe failed:", e);
  code = 2;
} finally {
  await db.end({ timeout: 5 });
}
process.exit(code);
