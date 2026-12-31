// Read-only A/B: does showing the reader past delivery orders make a goods-receipt scan better or worse?
//
// WHY: loadGrnFewShot (src/scm/lib/grn-scan-extract.ts) was written to add the five latest accepted reads to
// every scan, but it sorted by a column that does not exist, so no scan ever had them (400 on every call, seen
// 30 Dec 2026). Before they are switched on: the same real delivery order is read without and with them.
//
// GROUND TRUTH is the goods receipt the staff POSTED (quantities, supplier DO number), not
// so_scan_samples.corrected, which is a copy of the first read. The receipt was drafted from a read without
// examples, so a mistake nobody corrected counts for that side.
//
// RE-RUN: Actions -> "Run a backend script on production" -> script ab-grn-examples.mjs, mode plan (counts, no
//   cost). mode apply + confirm "RUN AB" calls the model twice per document. Extra env: N=20. Writes nothing.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import postgres from 'postgres';
import { callClaudeGrExtract, grnExamplesText } from '../src/scm/lib/grn-scan-extract.ts';
import { compareGrnRead, copiedFromExamples, failureReason, sameRead } from './lib/ab-grn-compare.mjs';

const MODE = (process.env.MODE || 'plan').toLowerCase();
const N = Math.max(1, Math.min(60, Number(process.env.N || 20)));
const PER_SUPPLIER = 2;
const AT_ONCE = 5;
const run = promisify(execFile);
const BUCKET = process.env.R2_BUCKET || 'houzs-erp';
const CONFIRM_PHRASE = 'RUN AB';

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set'); process.exit(2); }
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });

const blockOf = (buf) => {
  const mime = buf[0] === 0xff ? 'image/jpeg' : buf[0] === 0x89 ? 'image/png'
    : buf.subarray(0, 4).toString() === 'RIFF' ? 'image/webp' : buf.subarray(0, 4).toString() === '%PDF' ? 'application/pdf' : null;
  return mime && { type: mime === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: mime, data: buf.toString('base64') } };
};

try {
  const rows = await sql`
    WITH scans AS (
      SELECT j.id, j.image_keys, s.id AS sample_id, s.created_at, g.id AS grn_id, g.delivery_note_ref,
             row_number() OVER (PARTITION BY g.supplier_id ORDER BY s.created_at DESC) AS nth
        FROM scm.scan_jobs j
        JOIN scm.so_scan_samples s ON s.id = j.sample_id
        JOIN scm.grns g ON g.grn_number = j.linked_doc_no AND g.company_id = j.company_id
       WHERE j.document_type = 'GR' AND s.status = 'ACCEPTED' AND g.status = 'POSTED'
         AND jsonb_typeof(j.image_keys) = 'array' AND jsonb_array_length(j.image_keys) = 1)
    SELECT * FROM scans WHERE nth <= ${PER_SUPPLIER} ORDER BY created_at DESC LIMIT ${N}`;
  console.log(`delivery orders to read: ${rows.length} (at most ${PER_SUPPLIER} per supplier)`);
  if (MODE !== 'apply') { console.log('plan only: set mode apply + confirm "RUN AB" to call the model'); process.exit(0); }
  if (process.env.CONFIRM !== CONFIRM_PHRASE) { console.error(`apply needs CONFIRM="${CONFIRM_PHRASE}"`); process.exit(1); }
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) { console.error('ANTHROPIC_API_KEY secret is not set'); process.exit(2); }

  const dir = mkdtempSync(path.join(tmpdir(), 'ab-grn-'));
  const usage = { env: {}, feature: 'scan_gr', model: '', companyId: null, userId: null, waitUntil: null };
  const arms = { without: { ok: {}, n: {}, ms: 0, failed: 0 }, with: { ok: {}, n: {}, ms: 0, failed: 0 } };
  let read = 0, same = 0, copied = 0, docsWithCopies = 0, exampleChars = 0;
  const differing = [], reasons = {};

  async function readBoth(r) {
    const file = path.join(dir, r.id);
    const block = await run('npx', ['wrangler', 'r2', 'object', 'get', `${BUCKET}/${r.image_keys[0]}`, '--remote', '--file', file], { shell: process.platform === 'win32' })
      .then(() => blockOf(readFileSync(file)), () => null);
    if (!block) return null;
    const lines = await sql`SELECT qty_received AS qty FROM scm.grn_items WHERE grn_id = ${r.grn_id}`;
    const past = await sql`
      SELECT extracted, corrected FROM scm.so_scan_samples
       WHERE document_type = 'GR' AND status IN ('ACCEPTED', 'CONFIRMED') AND created_at < ${r.created_at} AND id <> ${r.sample_id}
       ORDER BY created_at DESC LIMIT 5`;
    const examples = grnExamplesText(past);
    const readWith = async (text) => {
      const t0 = performance.now();
      const call = await callClaudeGrExtract(apiKey, [block], text, usage);
      return { parsed: call.parsed, reason: call.parsed ? null : failureReason(call), ms: performance.now() - t0 };
    };
    const [without, withThem] = await Promise.all([readWith(''), readWith(examples)]);
    return { examples, truth: { doNo: r.delivery_note_ref, lines }, reads: { without, with: withThem } };
  }

  const done = [];
  for (let i = 0; i < rows.length; i += AT_ONCE) {
    done.push(...await Promise.all(rows.slice(i, i + AT_ONCE).map(readBoth)));
    if (!done.some((d) => d?.reads.without.parsed || d?.reads.with.parsed)) { console.log(`stopped after ${done.length}: nothing could be read`); break; }
  }

  for (const d of done) {
    if (!d) { console.log('skip one: file not readable'); continue; }
    for (const arm of ['without', 'with']) if (!d.reads[arm].parsed) { arms[arm].failed += 1; reasons[d.reads[arm].reason] = (reasons[d.reads[arm].reason] ?? 0) + 1; }
    if (!d.reads.without.parsed || !d.reads.with.parsed) continue;
    read += 1;
    exampleChars += d.examples.length;
    const score = {};
    for (const arm of ['without', 'with']) {
      arms[arm].ms += d.reads[arm].ms;
      score[arm] = compareGrnRead(d.reads[arm].parsed, d.truth);
      for (const [field, hit] of Object.entries(score[arm])) {
        arms[arm].n[field] = (arms[arm].n[field] ?? 0) + 1;
        if (hit) arms[arm].ok[field] = (arms[arm].ok[field] ?? 0) + 1;
      }
    }
    const taken = copiedFromExamples(d.reads.with.parsed, d.reads.without.parsed, d.examples);
    copied += taken;
    if (taken > 0) docsWithCopies += 1;
    if (sameRead(d.reads.without.parsed, d.reads.with.parsed)) same += 1;
    else differing.push({ doc: read, without: score.without, with: score.with, copied: taken });
  }

  const report = (a) => ({
    right: Object.fromEntries(Object.entries(a.n).map(([f, n]) => [f, `${a.ok[f] ?? 0} of ${n}`])),
    failedReads: a.failed, averageSeconds: read ? Math.round(a.ms / read / 100) / 10 : null,
  });
  console.log(JSON.stringify({
    documentsRead: read, identicalReads: same, valuesCopiedFromExamples: copied, documentsWithCopies: docsWithCopies,
    averageExampleTokens: read ? Math.round(exampleChars / read / 4) : null,
    withoutExamples: report(arms.without), withExamples: report(arms.with), failureReasons: reasons, differing,
  }, null, 2));
} finally {
  await sql.end();
}
