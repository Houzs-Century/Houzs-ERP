#!/usr/bin/env node
// backfill-deposit-invoice-cost.mjs — the deposit invoices already posted
// without their cost, posted again with it, and the credit notes against them
// posted again with the cost each releases.
//
// WHY. A company with acc_company_settings.deposit_cost_pct books that share of
// each deposit invoice as cost: Dr DEPOSIT_COST (619-0000) / Cr
// DEPOSIT_COST_ACCRUAL (410-0080) on the invoice's own entry, released by the
// note that takes the deposit back (acc/deposit-cost.ts). Houzs books 34%, as
// AutoCount did (owner 2026-11-26: 「记」); 2990 books 55% (owner 2026-12-29:
// 「你帮我设定它的 cost 在 55% 吧」). The invoices posted before a company's share
// was set carry none: this sets the share on apply and posts each of them again
// through the app's own repostDepositInvoiceCost, over DATABASE_URL through
// lib/pgrest-shim.mjs, so no entry is hand-made.
//
// WHICH INVOICES. The company's live deposit invoices (ISSUED) with an entry and
// no cost recorded (cost_sen NULL, or 0 — posted while the company booked none),
// each with the posted credit notes that name it: its final invoice's, a
// refund's, a move's. A deposit taken back in full ends with no cost; its cost
// stands in the books between the two days. On 2026-11-26 Houzs's invoices with a
// note against them were left as they were: a run for company 1 would take them
// now, so ask the owner before one.
//
// HOW.
// MODE=plan (the default) reads and prints, month by month, how many invoices and
// notes it would post again, and the plan's id; it writes nothing. Amounts are
// never printed. The company's share must be PCT or not yet set.
// MODE=apply (APPLY=1) with CONFIRM="BOOK DEPOSIT INVOICE COST" and the plan's
// PLAN_ID: stops, writing nothing, if the selection is no longer the plan's.
// Then sets the company's share to PCT — from here every new invoice carries its
// cost — and puts it in the name of the account it is booked on, where that name
// carries a share. Then CONCURRENCY at a time (default 6), each invoice with its
// notes in one transaction (lib/whole-or-nothing.mjs), read back before it is
// kept: the old entries reversed by posted contras on their own days; one new
// entry each, on the same day, the invoice's with its cost and a note's with its
// share released, every other line as it was. An invoice the app refuses, or one
// that breaks on the way or reads back wrong, is named, nothing of it is written,
// and the rest go on; the third stops the run. After STOP_AFTER_MIN (default 45)
// no new invoice is started.
// Then everything done is read back again on a FRESH connection, and none of it
// is still without its cost.
//
// RE-RUN: harmless. An invoice with its cost recorded is not selected again, and
// one a cut-off run was on is as it was before.
//
// Env: COMPANY_ID (1 = Houzs Century, 2 = 2990), PCT, DATABASE_URL, PLAN_ID (apply),
//      LIMIT (the first N: the first production apply takes a few and reads them
//      back), CONCURRENCY, STOP_AFTER_MIN. The same PCT and LIMIT on plan and apply.
//   COMPANY_ID=2 PCT=55 npx tsx scripts/backfill-deposit-invoice-cost.mjs   # plan
//   COMPANY_ID=2 PCT=55 PLAN_ID=<from the plan> MODE=apply CONFIRM="BOOK DEPOSIT INVOICE COST" npx tsx scripts/backfill-deposit-invoice-cost.mjs

import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { nameWithShare, noteProblems, planId, repostProblems } from './lib/deposit-invoice-cost-backfill.mjs';
import { wholeOrNothing } from './lib/whole-or-nothing.mjs';
import { repostDepositInvoiceCost } from '../src/acc/deposit-invoices.ts';
import { DEFAULT_ROLE_CODES } from '../src/acc/rules.ts';

const MODE = String(process.env.MODE || 'plan').trim().toLowerCase();
const APPLY = MODE === 'apply' || process.env.APPLY === '1';
const PHRASE = 'BOOK DEPOSIT INVOICE COST';
const WHO = 'Claude, for the owner (2026-12-29)';
const FAILED_STOPS_AT = 3;
const COMPANY_ID = Number(process.env.COMPANY_ID);
const PCT = Number(process.env.PCT);
const wholeOf = (v, fallback) => {
  const text = String(v ?? '').trim();
  if (text === '') return fallback;
  return /^[1-9]\d*$/.test(text) ? Number(text) : NaN;
};

const stop = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (!Number.isInteger(COMPANY_ID) || COMPANY_ID <= 0) stop('COMPANY_ID is required (1 = Houzs Century, 2 = 2990).', 2);
if (!(PCT > 0 && PCT < 100)) stop('PCT (the share of each deposit booked as cost, e.g. 55) is required.', 2);
const confirm = (process.env.CONFIRM ?? '').trim();
if (APPLY && confirm !== PHRASE) stop(`CONFIRM must be exactly "${PHRASE}" to apply. Nothing was written.`, 2);
const PLAN_ID = (process.env.PLAN_ID ?? '').trim();
if (APPLY && !/^[0-9a-f]{12}$/.test(PLAN_ID)) stop('PLAN_ID (the id the plan printed) is required to apply. Nothing was written.', 2);
if (!process.env.DATABASE_URL) stop('DATABASE_URL is not set.', 2);
const LIMIT = wholeOf(process.env.LIMIT, null);
const CONCURRENCY = Math.min(8, wholeOf(process.env.CONCURRENCY, 6));
const STOP_AFTER_MIN = wholeOf(process.env.STOP_AFTER_MIN, 45);
if ([LIMIT, CONCURRENCY, STOP_AFTER_MIN].some(Number.isNaN)) stop('LIMIT, CONCURRENCY and STOP_AFTER_MIN must be whole numbers above nought.', 2);

/* A DATE comes back as its 'YYYY-MM-DD' text, as PostgREST hands it to the app. */
const DATE_AS_TEXT = { dateText: { to: 1082, from: [1082], serialize: (x) => x, parse: (x) => x } };
const minutes = (t0) => `${((Date.now() - t0) / 60_000).toFixed(1)} min`;

/** The four codes the entries book to (roles, else the defaults), each a live account of the company, and the name of the one the cost is booked on. */
async function costAccounts(db) {
  const wanted = ['AR', 'DEPOSIT_INCOME', 'DEPOSIT_COST', 'DEPOSIT_COST_ACCRUAL'];
  const rows = await db`SELECT role, account_code FROM scm.acc_account_roles WHERE company_id = ${COMPANY_ID} AND role = ANY(${wanted}::text[])`;
  const by = new Map(rows.map((r) => [r.role, r.account_code]));
  const roles = Object.fromEntries(wanted.map((k) => [k, by.get(k) ?? DEFAULT_ROLE_CODES[k]]));
  const chart = await db`SELECT account_code, account_name FROM scm.accounts WHERE company_id = ${COMPANY_ID} AND is_active AND account_code = ANY(${Object.values(roles)}::text[])`;
  const names = new Map(chart.map((r) => [r.account_code, r.account_name]));
  const missing = [...new Set(Object.values(roles))].filter((c) => !names.has(c));
  if (missing.length > 0) throw new Error(`company ${COMPANY_ID} has no live account ${missing.join(', ')} — nothing to book on.`);
  return { roles, costName: names.get(roles.DEPOSIT_COST) };
}

/** The company's share as it stands, and its invoices without a cost, oldest first, each with the posted notes against it in the order they were posted. */
async function readPlan(db) {
  const [settings] = await db`SELECT deposit_cost_pct FROM scm.acc_company_settings WHERE company_id = ${COMPANY_ID}`;
  if (!settings) throw new Error(`company ${COMPANY_ID} has no settings row.`);
  const current = settings.deposit_cost_pct == null ? null : Number(settings.deposit_cost_pct);
  if (current != null && current !== PCT) throw new Error(`company ${COMPANY_ID} already books ${current}% — not ${PCT}%. Nothing was written.`);
  const due = await db`
    SELECT d.di_number, d.amount_sen, d.je_no, d.invoice_date, COALESCE(n.notes, '[]'::json) AS notes
      FROM scm.acc_deposit_invoices d
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object('note_number', c.note_number, 'total_sen', c.total_sen, 'je_no', c.je_no, 'note_date', c.note_date)
                        ORDER BY c.posted_at, c.note_number) AS notes
          FROM scm.acc_credit_notes c
         WHERE c.company_id = d.company_id AND c.kind = 'CN' AND c.source_doc_no = d.di_number AND c.status = 'POSTED') n ON TRUE
     WHERE d.company_id = ${COMPANY_ID} AND d.status = 'ISSUED' AND d.je_no IS NOT NULL
       AND COALESCE(d.cost_sen, 0) = 0 AND d.amount_sen > 0
     ORDER BY d.invoice_date, d.di_number`;
  return { current, due };
}

/** The invoices posted again and their notes, read back with every entry they ever had: what is wrong with them, none when all is right. */
async function problemsOf(db, done, roles) {
  const nos = done.map((d) => d.diNumber);
  const [invoices, notes] = await Promise.all([
    db`SELECT di_number, amount_sen, cost_sen, je_no, invoice_date, party_code
         FROM scm.acc_deposit_invoices WHERE company_id = ${COMPANY_ID} AND di_number IN ${db(nos)}`,
    db`SELECT note_number, source_doc_no, total_sen, je_no, note_date
         FROM scm.acc_credit_notes WHERE company_id = ${COMPANY_ID} AND kind = 'CN' AND status = 'POSTED' AND source_doc_no IN ${db(nos)}
        ORDER BY posted_at, note_number`,
  ]);
  const papers = [...nos, ...notes.map((n) => n.note_number)];
  const [entries, lines] = await Promise.all([
    db`SELECT id::text AS id, je_no, source_type, source_doc_no, reversed, posted, entry_date, reversed_by_je::text AS reversed_by_je
         FROM scm.journal_entries
        WHERE company_id = ${COMPANY_ID} AND source_type IN ('DI', 'DI_REVERSAL', 'CN', 'CN_REVERSAL') AND source_doc_no IN ${db(papers)}`,
    db`SELECT l.journal_entry_id::text AS journal_entry_id, l.account_code, l.debit_sen, l.credit_sen, l.party_code, l.project_id
         FROM scm.journal_entry_lines l JOIN scm.journal_entries j ON j.id = l.journal_entry_id
        WHERE j.company_id = ${COMPANY_ID} AND j.source_type IN ('DI', 'CN') AND j.source_doc_no IN ${db(papers)}`,
  ]);
  return done.flatMap((d) => {
    const di = invoices.find((x) => x.di_number === d.diNumber);
    if (!di) return [`${d.diNumber}: not found`];
    return [
      ...repostProblems({ di, oldJeNo: d.oldJeNo, entries, lines, roles, pct: PCT }),
      ...noteProblems({ di, notes: notes.filter((n) => n.source_doc_no === d.diNumber), renewed: d.notes, entries, lines, roles }),
    ];
  });
}

// ── Plan ─────────────────────────────────────────────────────────────────────
const sql = postgres(process.env.DATABASE_URL, { max: CONCURRENCY + 2, prepare: false, types: DATE_AS_TEXT });
let plan, accounts;
try {
  plan = await readPlan(sql);
  accounts = await costAccounts(sql);
} catch (e) {
  await sql.end();
  stop(String(e?.message ?? e));
}
const { roles, costName } = accounts;
const newName = nameWithShare(costName, PCT);
const take = LIMIT == null ? plan.due : plan.due.slice(0, LIMIT);
const id = planId(PCT, take);
const months = new Map();
const count = (date, at) => {
  const m = String(date).slice(0, 7);
  const n = months.get(m) ?? [0, 0];
  n[at] += 1;
  months.set(m, n);
};
for (const d of take) {
  count(d.invoice_date, 0);
  for (const n of d.notes) count(n.note_date, 1);
}
const noted = take.reduce((t, d) => t + d.notes.length, 0);
console.log(`Company ${COMPANY_ID}: books ${plan.current == null ? 'no deposit cost yet' : `${plan.current}%`}; to book ${PCT}%: ${take.length} deposit invoice(s) to post again, and ${noted} credit note(s) against them.${take.length < plan.due.length ? ` ${plan.due.length - take.length} more wait: LIMIT ${LIMIT}.` : ''}`);
for (const [m, [invoices, notes]] of [...months].sort()) console.log(`  ${m}: ${invoices} invoice(s), ${notes} note(s)`);
if (newName !== costName) console.log(`  account ${roles.DEPOSIT_COST}: "${costName}" -> "${newName}"`);
console.log(`Each invoice: old entry reversed on its own day; new entry Dr ${roles.AR} / Cr ${roles.DEPOSIT_INCOME} + Dr ${roles.DEPOSIT_COST} / Cr ${roles.DEPOSIT_COST_ACCRUAL} for ${PCT}%. Each note the same way, its share released. PLAN_ID ${id}`);

if (take.length === 0 && plan.current === PCT && newName === costName) {
  await sql.end();
  console.log('Nothing to do.');
  process.exit(0);
}
if (!APPLY) {
  await sql.end();
  console.log(`\nPLAN only — nothing was written. To do it: MODE=apply, CONFIRM="${PHRASE}", PLAN_ID=${id}, the same COMPANY_ID, PCT and LIMIT.`);
  process.exit(0);
}
if (PLAN_ID !== id) {
  await sql.end();
  stop(`PLAN_ID ${PLAN_ID} is not this plan (${id}): the papers moved since it was read. Plan again. Nothing was written.`, 2);
}

// ── Apply ────────────────────────────────────────────────────────────────────
const t0 = Date.now();
try {
  await sql.begin(async (tx) => {
    if (plan.current == null) {
      const set = await tx`UPDATE scm.acc_company_settings SET deposit_cost_pct = ${PCT}, updated_at = now(), updated_by = ${WHO}
                            WHERE company_id = ${COMPANY_ID} AND deposit_cost_pct IS NULL RETURNING company_id`;
      if (set.length !== 1) throw new Error(`the share was not set (${set.length} rows)`);
    }
    if (newName !== costName) {
      const named = await tx`UPDATE scm.accounts SET account_name = ${newName}
                              WHERE company_id = ${COMPANY_ID} AND account_code = ${roles.DEPOSIT_COST} AND account_name = ${costName} RETURNING account_code`;
      if (named.length !== 1) throw new Error(`account ${roles.DEPOSIT_COST} was not renamed (${named.length} rows)`);
    }
  });
} catch (e) {
  await sql.end();
  stop(`${String(e?.message ?? e)}. Nothing was written.`);
}
console.log(`Company ${COMPANY_ID} books ${PCT}% of each deposit invoice as cost.`);
const done = [];
const left = [];
const failed = [];
let timeUp = false;
const queue = [...take];
const attempt = wholeOrNothing(sql);
async function worker() {
  while (queue.length > 0) {
    if (Date.now() - t0 > STOP_AFTER_MIN * 60_000) timeUp = true;
    if (timeUp || failed.length >= FAILED_STOPS_AT) return;
    const diNumber = queue.shift().di_number;
    try {
      const r = await attempt(async (sb, tx) => {
        const res = await repostDepositInvoiceCost(sb, { companyId: COMPANY_ID, diNumber });
        if (!res.ok) return { refused: res.reason };
        if (res.status !== 'reposted') return { left: res.why };
        const one = { diNumber, oldJeNo: res.oldJeNo, notes: res.notes };
        const wrong = await problemsOf(tx, [one], roles);
        if (wrong.length > 0) throw new Error(`it reads back wrong: ${wrong.join('; ')}`);
        return { done: one };
      });
      if (r.done) {
        done.push(r.done);
        if (done.length % 100 === 0) console.log(`  ${done.length} of ${take.length}, ${minutes(t0)}`);
      } else if (r.refused) failed.push(`REFUSED ${r.refused}`);
      else left.push(`${diNumber}: ${r.left}`);
    } catch (e) {
      failed.push(`BROKEN ${diNumber}: ${String(e?.message ?? e)}`);
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
await sql.end();
const notesDone = done.reduce((t, d) => t + d.notes.length, 0);
console.log(`\nPosted again with the cost: ${done.length} invoice(s), ${notesDone} note(s); no longer due: ${left.length}; refused or broken: ${failed.length}; not started: ${queue.length}; ${minutes(t0)}. Nothing is written for any but the done.`);
for (const l of left) console.log(`  LEFT ${l}`);
if (timeUp) console.log(`  ${STOP_AFTER_MIN} minutes are up: plan again for the rest.`);
if (failed.length >= FAILED_STOPS_AT) console.log(`  STOPPED: ${failed.length} went wrong.`);
for (const f of failed) console.log(`  ${f}`);

// ── Verify, on a FRESH connection ────────────────────────────────────────────
const check = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, types: DATE_AS_TEXT });
const problems = [];
let waiting = 0;
try {
  for (let i = 0; i < done.length; i += 100) problems.push(...await problemsOf(check, done.slice(i, i + 100), roles));
  const after = await readPlan(check);
  waiting = after.due.length;
  if (after.current !== PCT) problems.push(`company ${COMPANY_ID} books no deposit cost`);
  if ((await costAccounts(check)).costName !== newName) problems.push(`account ${roles.DEPOSIT_COST} is not named "${newName}"`);
  const without = new Set(after.due.map((d) => d.di_number));
  for (const d of done) if (without.has(d.diNumber)) problems.push(`${d.diNumber}: still without its cost`);
} catch (e) {
  problems.push(String(e?.message ?? e));
} finally {
  await check.end();
}
if (problems.length > 0) stop(`VERIFY FAILED after the run:\n  ${problems.join('\n  ')}`);
console.log(`Verified on a fresh connection: company ${COMPANY_ID} books ${PCT}%; ${done.length} deposit invoice(s) and ${notesDone} note(s) each on one standing entry of its own day with the cost it books or releases; ${waiting} invoice(s) still without a cost.`);
if (failed.length > 0) process.exit(1);
