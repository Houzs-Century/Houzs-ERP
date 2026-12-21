#!/usr/bin/env node
/* Purchase invoices and goods receipts scanned before a scan attached itself
   (PR #6728): list them, so the Worker puts each kept original in their Files.

   The file store is not readable from Actions, so this script writes no file. It
   writes ONE scm.app_config row, the list; src/scm/lib/old-scan-attach.ts works it
   off 40 documents every five minutes and keeps the outcome in the same row.

   LISTED: the document a scan created, not cancelled, with no file on it; and the
   other receipts of a scan that was split by warehouse (same supplier and
   delivery note, created within ten seconds, named by no other scan).

   MODE=plan (default) prints the counts and how far a running list is, and writes
   nothing. MODE=apply needs CONFIRM="I HAVE REVIEWED THE DRY-RUN".

   UNDO: files it added carry created_by = 'old-scan-attach'. Deleting the
   app_config row stops a running list.

   OUTPUT is public in Actions: counts only.

   RE-RUN: inert. While the row exists apply writes nothing and reports progress. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { OLD_SCANS_KEY } from '../src/scm/lib/old-scan-attach.ts';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';

const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}

const readList = (db) => db`
  WITH made AS (
    SELECT 'PI' AS kind, j.id AS job_id, p.company_id, p.id AS doc_id, p.invoice_number AS doc_no, p.status::text AS status
      FROM scm.scan_jobs j
      JOIN scm.purchase_invoices p ON p.company_id = j.company_id AND p.invoice_number = j.linked_doc_no
     WHERE j.document_type = 'PI'
    UNION ALL
    SELECT 'GR', j.id, x.company_id, x.id, x.grn_number, x.status::text
      FROM scm.scan_jobs j
      JOIN scm.grns g ON g.company_id = j.company_id AND g.grn_number = j.linked_doc_no
      JOIN scm.grns x ON x.company_id = g.company_id AND (x.id = g.id OR (
             x.supplier_id = g.supplier_id AND x.delivery_note_ref = g.delivery_note_ref
             AND x.created_at BETWEEN g.created_at AND g.created_at + interval '10 seconds'
             AND NOT EXISTS (SELECT 1 FROM scm.scan_jobs o
                              WHERE o.document_type = 'GR' AND o.company_id = x.company_id AND o.linked_doc_no = x.grn_number)))
     WHERE j.document_type = 'GR'
  )
  SELECT DISTINCT ON (kind, doc_id) kind, job_id::text AS "jobId", company_id::int AS "companyId", doc_id::text AS "docId", doc_no AS "docNo"
    FROM made
   WHERE status <> 'CANCELLED'
     AND NOT EXISTS (SELECT 1 FROM scm.purchase_invoice_files f WHERE kind = 'PI' AND f.purchase_invoice_id = doc_id)
     AND NOT EXISTS (SELECT 1 FROM scm.grn_files f WHERE kind = 'GR' AND f.grn_id = doc_id)
   ORDER BY kind DESC, doc_id, job_id`;

const readState = async (db) => {
  const [row] = await db`SELECT value FROM scm.app_config WHERE key = ${OLD_SCANS_KEY}`;
  return row ? JSON.parse(row.value) : null;
};

const progress = (s) => `${s.total} listed: ${s.attached} attached, ${s.hadFiles.length} already had a file, ${s.missed.length} could not be read, ${s.todo.length} still waiting`;

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
try {
  const running = await readState(sql);
  if (running) {
    note(`The list is already there. ${progress(running)}.`);
  } else {
    const todo = (await readList(sql)).map((r) => ({ ...r }));
    for (const kind of ['PI', 'GR']) {
      for (const co of [1, 2]) note(`${kind} company ${co}: ${todo.filter((d) => d.kind === kind && d.companyId === co).length} document(s) to attach`);
    }
    note(`${todo.length} document(s) in all`);
    if (!APPLY) {
      note(`PLAN ONLY: nothing written. Re-run with MODE=apply CONFIRM="${CONFIRM_PHRASE}".`);
    } else {
      const value = JSON.stringify({ total: todo.length, attached: 0, hadFiles: [], missed: [], todo });
      await sql`
        INSERT INTO scm.app_config (key, value, description)
        VALUES (${OLD_SCANS_KEY}, ${value}, 'Old scans being attached to their PI / GRN (attach-old-scans.mjs)')
        ON CONFLICT (key) DO NOTHING`;
      const fresh = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
      try {
        const back = await readState(fresh);
        const whole = back && back.total === todo.length && [...back.todo].every((d) => ['PI', 'GR'].includes(d.kind) && d.jobId && d.docId && d.docNo && Number.isInteger(d.companyId));
        if (!whole) { bad('The list did not read back as written'); process.exitCode = 1; }
        else note(`VERIFIED on a fresh connection. ${progress(back)}.`);
      } finally { await fresh.end({ timeout: 5 }); }
    }
  }
} finally { await sql.end({ timeout: 5 }); }
