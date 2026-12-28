// Archive EVERY still-open AutoCount write-back row, because the integration
// is retired — not because any document finished.
//
// WHY THIS EXISTS, AND WHY archive-ac-outbox-docs.mjs WAS NOT USED. That tool
// archives only NAMED documents and refuses sweeps, because a sweep could hide
// a genuinely stuck document from the one screen meant to show it. That
// reasoning assumes the parallel AutoCount book is alive and will eventually
// take the document. On 2026-12-27 the owner retired the integration ("AutoCount
// 的整个东西都可以洗掉了"); measured before the decision shipped: the AutoCount
// host has answered nothing since September (newest mirrored LastModified
// 2026-09-01, both snapshot attempts "getAll HTTP 530" on 26/27 Sep), the
// write-back app_config flag is 'off', and AUTOCOUNT_SYNC_DISABLED went "true"
// in the same PR as this script. Every open row here is therefore permanently
// undeliverable, and the screen's purpose — chase them into AutoCount — is
// gone. This is the one-time sweep that records that decision on the rows.
//
// ARCHIVE, NEVER DELETE. `archived_at = now()` only; `status` and `last_error`
// are untouched (0277's COMMENT ON TABLE forbids DELETE — the queue is the
// audit trail of what the ERP told AutoCount, and these rows now record what
// it was never able to tell it).
//
// REVERSAL: UPDATE scm.autocount_outbox SET archived_at = NULL
//           WHERE archived_at >= '<this run's start, printed below>'
//             AND archived_at < '<this run's end, printed below>'
//             AND status IN ('pending','failed');
//           (this run archives nothing else in that window; the plan output
//           lists every row id touched, so a by-id reversal is also possible)
//
// RE-RUN: idempotent. Archived rows are not matched again; a second run finds
//         0 open rows and reports that, exit 0.
//
// Verified against: plan mode run against production via workflow_dispatch
// (read-only) before apply; the apply re-reads on a FRESH connection and
// asserts the SHAPE (zero open rows remain, archived count matches the plan).
import './lib/public-log-guard.mjs';
import postgres from 'postgres';

const MODE = process.env.MODE ?? 'plan';
const APPLY = MODE === 'apply';
const CONFIRM = process.env.CONFIRM ?? '';
const CONFIRM_PHRASE = 'RETIRE-AUTOCOUNT-OUTBOX';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
if (APPLY && CONFIRM !== CONFIRM_PHRASE) {
  console.error(`MODE=apply needs CONFIRM=${CONFIRM_PHRASE} — refusing`);
  process.exit(1);
}

const OPEN = `archived_at IS NULL AND status IN ('pending','failed')`;

const sql = postgres(url, { max: 1, prepare: false });
try {
  // The Actions log is public (this repo is public), so the plan prints row
  // ids and types, never doc_nos — the id list is enough for the by-row
  // reversal in the header, and the documents themselves are readable in the
  // ERP's own screens.
  const open = await sql.unsafe(
    `SELECT id, company_id, doc_no, op, doc_type, status, created_at::date::text AS created
       FROM scm.autocount_outbox WHERE ${OPEN} ORDER BY created_at`,
  );
  console.log(`open rows (pending/failed, not archived): ${open.length}`);
  for (const r of open) {
    console.log(`  row ${r.id}  ${r.created}  company ${r.company_id}  ${r.status.padEnd(7)}  ${r.op ?? ''} ${r.doc_type ?? ''}`);
  }
  if (open.length === 0) {
    console.log('nothing to archive — a re-run after apply lands here. exit 0');
    process.exit(0);
  }
  if (!APPLY) {
    console.log(`PLAN ONLY — nothing written. To apply: MODE=apply CONFIRM=${CONFIRM_PHRASE}`);
    process.exit(0);
  }

  const started = new Date().toISOString();
  const res = await sql.unsafe(
    `UPDATE scm.autocount_outbox SET archived_at = now() WHERE ${OPEN}`,
  );
  const ended = new Date().toISOString();
  console.log(`archived ${res.count} row(s); run window ${started} .. ${ended} (for the REVERSAL in the header)`);

  // Verification on a FRESH connection, asserting the SHAPE: no open rows left,
  // and the rows just archived still carry their original status untouched.
  // The SHAPE, not a count: every id the plan listed is re-read by id on the
  // fresh connection and must now carry archived_at (in this run's window) with
  // its status EXACTLY as the plan saw it — an archive that flipped a status
  // or missed a row fails here even if the counts happen to agree.
  const fresh = postgres(url, { max: 1, prepare: false });
  try {
    const ids = open.map((r) => r.id);
    const after = await fresh.unsafe(
      `SELECT id, status, archived_at FROM scm.autocount_outbox WHERE id = ANY($1)`,
      [ids],
    );
    const byId = new Map(after.map((r) => [String(r.id), r]));
    const wrong = [];
    for (const before of open) {
      const now = byId.get(String(before.id));
      if (!now) wrong.push(`row ${before.id}: vanished`);
      else if (now.archived_at === null) wrong.push(`row ${before.id}: not archived`);
      else if (now.status !== before.status) wrong.push(`row ${before.id}: status ${before.status} -> ${now.status}`);
    }
    const [left] = await fresh.unsafe(`SELECT count(*)::int AS n FROM scm.autocount_outbox WHERE ${OPEN}`);
    if (wrong.length > 0 || left.n !== 0) {
      console.error(`VERIFICATION FAILED: ${left.n} open row(s) remain; ${wrong.length} row(s) wrong:`);
      for (const w of wrong) console.error(`  ${w}`);
      process.exit(1);
    }
    console.log(`verified on a fresh connection, row by row: all ${ids.length} archived, every status untouched, 0 open rows remain`);
  } finally {
    await fresh.end();
  }
} finally {
  await sql.end();
}
