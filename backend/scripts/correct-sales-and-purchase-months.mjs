#!/usr/bin/env node
// correct-sales-and-purchase-months.mjs — sales counted twice, sales with no
// invoice, and invoices standing in the wrong month, put right through the app's
// own functions.
//
// WHY. The owner, 2026-12-21: 「一起修」 — the old purchase invoices the ledger does
// not follow, the sales that were counted wrong, and the sales invoices never
// raised for goods already delivered. The faults that caused them are fixed in the
// same change; the papers they left behind stay as they are until each is
// corrected, and most of them have no button: an issued invoice's date is frozen,
// and a deposit invoice whose money moved away is on no list.
//
// WHY A SCRIPT. Every correction is what the app does today when the same thing
// happens: its own functions run over DATABASE_URL through lib/pgrest-shim.mjs. No
// entry, note or invoice is hand-made; an entry that goes is reversed by a contra,
// never edited. AutoCount is not told (the shim marks the client as a repair), and
// no sales order is changed.
//
// THE STEPS (STEP), in the order they are run, each its own plan and apply:
//   moved-money        Money moved off an order, or refunded, with no note against
//                      its deposit invoice, or notes for part of it only: the sale
//                      stands twice. What is missing is noted as the app notes it,
//                      dated the day of the new order's own deposit invoice, else the
//                      day the money left. Taken only when the order's deposit invoices
//                      stand above its money by exactly what left it, and those of the
//                      day the first of it left stand for all of it.
//   sales-invoices     Orders delivered with no sales invoice (the list behind
//                      "Invoice them now"): the final invoice, dated the day the goods
//                      it charges for were delivered. Left: one a person cancelled, and
//                      an order whose deliveries charge another amount than it does.
//   invoice-dates      Automatic final invoices dated in a later month because a free
//                      gift followed: entry and deposit notes taken back, the date
//                      moved, posted again. Same number, same amount.
//   purchase-invoices  Confirmed purchase invoices with no ledger entry, or one in
//                      another month or for another amount: the entry follows the
//                      invoice.
// issue-missing-deposit-invoices.mjs runs before them all: a payment with no deposit
// invoice must have it before its order's sales invoice closes it.
//
// HOW.
// MODE=plan (the default) reads and prints what the step would do, what it leaves
// and why, and the plan's id; it writes nothing. Amounts are never printed.
// MODE=apply (APPLY=1) with CONFIRM="PUT SALES AND PURCHASES IN THEIR MONTH" and the
// plan's PLAN_ID: stops, writing nothing, if the selection is no longer the plan's.
// Then CONCURRENCY at a time (default 5), one order never in two hands, each item in
// one transaction (lib/whole-or-nothing.mjs), read back before it is kept: each paper
// on its day, for its amount, on one standing entry of the right accounts, every
// deposit invoice closed or reduced by posted notes that release its cost. An item
// the app refuses, or one that breaks on the way or reads back wrong, is named,
// nothing of it is written, and the rest go on; the third that breaks stops the run.
// After STOP_AFTER_MIN (default 45) no new item is started.
// Then everything done is read back again on a FRESH connection; nothing done is
// still on the step's list; and no entry of the run is left unposted.
//
// RE-RUN: harmless. Each step takes what is still wrong, so what is done is not
// taken again, and an item a cut-off run was on is as it was before. An invoice that
// stands without its entry or its deposit notes is taken first and finished, never
// raised twice.
//
// Env: STEP, COMPANY_ID (1 = Houzs Century, 2 = 2990), DATABASE_URL, PLAN_ID (apply),
//      SKIP (document numbers to leave out, separated by commas), MONTHS (YYYY-MM,...),
//      LIMIT (the first N: the first production apply takes one and reads it back),
//      CONCURRENCY, STOP_AFTER_MIN. The same SKIP, MONTHS and LIMIT on plan and apply.
//   STEP=moved-money COMPANY_ID=1 npx tsx scripts/correct-sales-and-purchase-months.mjs   # plan
//   STEP=moved-money COMPANY_ID=1 PLAN_ID=<from the plan> MODE=apply CONFIRM="PUT SALES AND PURCHASES IN THEIR MONTH" npx tsx scripts/correct-sales-and-purchase-months.mjs

import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { pgrestShim } from './lib/pgrest-shim.mjs';
import { groupBy, planId, shareOf } from './lib/month-corrections.mjs';
import { STEPS } from './lib/month-correction-steps.mjs';
import { wholeOrNothing } from './lib/whole-or-nothing.mjs';
import { loadBooksOpening } from '../src/acc/books-opening.ts';
import { loadDepositInvoiceSettings } from '../src/acc/deposit-invoices.ts';
import { resolveRoles } from '../src/acc/rules.ts';
import { todayMyt } from '../src/scm/lib/my-time.ts';

const MODE = String(process.env.MODE || 'plan').trim().toLowerCase();
const APPLY = MODE === 'apply' || process.env.APPLY === '1';
const PHRASE = 'PUT SALES AND PURCHASES IN THEIR MONTH';
const WHO = 'Claude, for the owner (2026-12-21)';
const BROKEN_STOPS_AT = 3;
const COMPANY_ID = Number(process.env.COMPANY_ID);
const STEP = String(process.env.STEP ?? '').trim();
const listOf = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const wholeOf = (v, fallback) => {
  const text = String(v ?? '').trim();
  if (text === '') return fallback;
  return /^[1-9]\d*$/.test(text) ? Number(text) : NaN;
};

const stop = (msg, code = 1) => { console.error(msg); process.exit(code); };
const step = Object.hasOwn(STEPS, STEP) ? STEPS[STEP] : null;
if (!step) stop(`STEP is required: ${Object.keys(STEPS).join(', ')}.`, 2);
if (!Number.isInteger(COMPANY_ID) || COMPANY_ID <= 0) stop('COMPANY_ID is required (1 = Houzs Century, 2 = 2990).', 2);
const confirm = (process.env.CONFIRM ?? '').trim();
if (APPLY && confirm !== PHRASE) stop(`CONFIRM must be exactly "${PHRASE}" to apply. Nothing was written.`, 2);
const PLAN_ID = (process.env.PLAN_ID ?? '').trim();
if (APPLY && !/^[0-9a-f]{12}$/.test(PLAN_ID)) stop('PLAN_ID (the id the plan printed) is required to apply. Nothing was written.', 2);
if (!process.env.DATABASE_URL) stop('DATABASE_URL is not set.', 2);
const SKIP = new Set(listOf(process.env.SKIP));
const MONTHS = listOf(process.env.MONTHS);
if (MONTHS.some((m) => !/^\d{4}-\d{2}$/.test(m))) stop('MONTHS must be YYYY-MM, separated by commas.', 2);
const LIMIT = wholeOf(process.env.LIMIT, null);
const CONCURRENCY = Math.min(8, wholeOf(process.env.CONCURRENCY, 5));
const STOP_AFTER_MIN = wholeOf(process.env.STOP_AFTER_MIN, 45);
if ([LIMIT, CONCURRENCY, STOP_AFTER_MIN].some(Number.isNaN)) stop('LIMIT, CONCURRENCY and STOP_AFTER_MIN must be whole numbers above nought.', 2);

/* A DATE comes back as its 'YYYY-MM-DD' text, as PostgREST hands it to the app. */
const DATE_AS_TEXT = { dateText: { to: 1082, from: [1082], serialize: (x) => x, parse: (x) => x } };
const minutes = (t0) => `${((Date.now() - t0) / 60_000).toFixed(1)} min`;

/** What every step works with, read once: the books' own days and the company's accounts. */
async function contextOf(db) {
  const sb = pgrestShim(db, 'scm');
  const opening = await loadBooksOpening(sb, COMPANY_ID);
  if (!opening.ok) throw new Error(`books start: ${opening.reason}`);
  const deposits = await loadDepositInvoiceSettings(sb, COMPANY_ID);
  if (!deposits.ok) throw new Error(`deposit invoice settings: ${deposits.reason}`);
  const booksStart = opening.opening?.booksStart ?? null;
  const from = booksStart ?? deposits.settings.fromDate;
  if (!from) throw new Error(`company ${COMPANY_ID} has neither a books start nor a deposit invoice start.`);
  const roles = await resolveRoles(sb, COMPANY_ID);
  return { sql: db, sb, companyId: COMPANY_ID, who: WHO, today: todayMyt(), books: { booksStart, openingDate: opening.opening?.openingDate ?? null, from }, roles };
}

// ── Plan ─────────────────────────────────────────────────────────────────────
const sql = postgres(process.env.DATABASE_URL, { max: CONCURRENCY + 2, prepare: false, types: DATE_AS_TEXT });
let ctx, plan;
try {
  ctx = await contextOf(sql);
  plan = await step.read(ctx);
  if (ctx.sb.__gaps.length > 0) throw new Error(`the shim met a method it does not implement: ${ctx.sb.__gaps.join(' | ')}`);
} catch (e) {
  await sql.end();
  stop(String(e?.message ?? e));
}
const { take, skipped, waiting } = shareOf(plan.items, { skip: SKIP, months: MONTHS.length > 0 ? new Set(MONTHS) : null, limit: LIMIT });
const id = planId(STEP, COMPANY_ID, take);
console.log(`Company ${COMPANY_ID}, ${STEP}: ${take.length} ${step.what}.${waiting > 0 ? ` ${waiting} more wait: LIMIT ${LIMIT}.` : ''}`);
for (const [month, list] of [...groupBy(take, (i) => i.month)].sort(([a], [b]) => String(a).localeCompare(String(b)))) console.log(`  ${month}: ${list.length}`);
for (const i of take) console.log(`  TAKE ${i.text}`);
for (const l of plan.left) console.log(`  LEFT ${l.doc}: ${l.why}`);
if (skipped.length > 0) console.log(`  SKIP ${skipped.join(', ')}`);
const strange = [...SKIP].filter((doc) => !skipped.includes(doc));
if (strange.length > 0) console.log(`  SKIP names ${strange.join(', ')}, which this step would not take anyway.`);
console.log(`PLAN_ID ${id}`);

if (take.length === 0) {
  await sql.end();
  console.log('Nothing to do.');
  process.exit(0);
}
if (!APPLY) {
  await sql.end();
  console.log(`\nPLAN only — nothing was written. To do it: MODE=apply, CONFIRM="${PHRASE}", PLAN_ID=${id}, the same STEP, COMPANY_ID, SKIP, MONTHS and LIMIT.`);
  process.exit(0);
}
if (PLAN_ID !== id) {
  await sql.end();
  stop(`PLAN_ID ${PLAN_ID} is not this plan (${id}): the papers moved since it was read. Plan again. Nothing was written.`, 2);
}

// ── Apply ────────────────────────────────────────────────────────────────────
const t0 = Date.now();
const [{ started }] = await sql`SELECT now()::text AS started`;
const done = [];
const left = [];
const refused = [];
const broken = [];
let timeUp = false;
const lanes = [...groupBy(take, (i) => i.lane).values()];
const attempt = wholeOrNothing(sql);
async function worker() {
  while (lanes.length > 0) {
    for (const item of lanes.shift()) {
      if (Date.now() - t0 > STOP_AFTER_MIN * 60_000) timeUp = true;
      if (broken.length >= BROKEN_STOPS_AT || timeUp) return;
      try {
        const r = await attempt(async (sb, tx) => {
          const out = await step.run({ ...ctx, sql: null, sb }, item);
          const wrong = out.done ? await step.verify({ ...ctx, sql: tx, sb }, [out.done]) : [];
          if (wrong.length > 0) throw new Error(`it reads back wrong: ${wrong.join('; ')}`);
          return out;
        });
        if (r.done) {
          done.push({ item, read: r.done });
          console.log(`  DONE ${item.text}${item.kind === 'invoice' ? ` -> ${r.done.siNo}` : ''}`);
        } else if (r.refused) refused.push(`${item.doc}: ${r.refused}`);
        else left.push(`${item.doc}: ${r.left}`);
      } catch (e) {
        broken.push(`${item.doc}: ${String(e?.message ?? e)}`);
      }
    }
  }
}
await Promise.all(Array.from({ length: plan.oneByOne ? 1 : CONCURRENCY }, () => worker()));
await sql.end();
const untouched = take.length - done.length - left.length - refused.length - broken.length;
console.log(`\nDone: ${done.length}; no longer due: ${left.length}; refused by the app: ${refused.length}; broke: ${broken.length}; not started: ${untouched}; ${minutes(t0)}. Nothing is written for any but the done.`);
for (const l of left) console.log(`  LEFT ${l}`);
for (const r of refused) console.log(`  REFUSED ${r}`);
if (timeUp) console.log(`  ${STOP_AFTER_MIN} minutes are up: plan again for the rest.`);
if (broken.length >= BROKEN_STOPS_AT) console.log(`  STOPPED: ${broken.length} broke on the way.`);
for (const b of broken) console.log(`  BROKEN ${b}`);

// ── Verify, on a FRESH connection ────────────────────────────────────────────
const check = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, types: DATE_AS_TEXT });
const problems = [];
try {
  const fresh = await contextOf(check);
  for (let i = 0; i < done.length; i += 100) problems.push(...await step.verify(fresh, done.slice(i, i + 100).map((d) => d.read)));
  const still = new Set((await step.read(fresh)).items.map((i) => i.key));
  for (const d of done) if (still.has(d.item.key)) problems.push(`${d.item.doc}: still on the step's list`);
  const loose = done.length === 0 ? [] : await check`
    SELECT je_no, source_type, source_doc_no FROM scm.journal_entries
     WHERE company_id = ${COMPANY_ID} AND NOT posted AND created_at >= ${started}::timestamptz
       AND (source_doc_no IN ${check(done.map((d) => d.read.siNo ?? d.read.doc))}
         OR source_doc_no IN (SELECT note_number FROM scm.acc_credit_notes WHERE company_id = ${COMPANY_ID} AND so_doc_no IN ${check(done.map((d) => d.read.soDocNo ?? d.read.doc))}))`;
  for (const e of loose) problems.push(`${e.je_no} (${e.source_type} ${e.source_doc_no}) was left unposted`);
} finally {
  await check.end();
}
if (problems.length > 0) stop(`VERIFY FAILED after the run:\n  ${problems.join('\n  ')}`);
console.log(`Verified on a fresh connection: ${done.length} ${step.what}, each on its day, for its amount, on one standing entry.`);
if (broken.length > 0 || refused.length > 0) process.exit(1);
