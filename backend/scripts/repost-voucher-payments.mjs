#!/usr/bin/env node
// repost-voucher-payments.mjs — a fair voucher already booked into a bank
// moves to VOUCHER RECEIVED.
//
// WHY. The owner, 2026-12-04 (他是voucher 来的 … 主办会还钱): a voucher a fair
// organiser hands out, that a customer pays with, is money the organiser owes
// us, not money in the bank. From this change on, an order payment keyed
// Online with the Voucher sub-type books Dr VOUCHER RECEIVED / Cr AR
// (src/acc/voucher-payment.ts). The ones booked before it still sit in a bank,
// where no statement will ever carry them. When the organiser pays, Finance
// books that bank line to VOUCHER RECEIVED with Record journal.
//
// WHAT MOVES. The company's order payments keyed transfer + Voucher whose one
// live entry debits another account than the company's VOUCHER RECEIVED role.
// Each moves by the app's own edit path, repostSoPaymentEdit: the entry
// reversed on its own date and booked again, the same day and amount, on
// VOUCHER RECEIVED; both in ONE database transaction per payment
// (rebankTxClient, as the receipt move uses), so the contra and the new entry
// commit together or not at all. The payment row, its receipt and AutoCount
// are not touched: only the account the money sits on moves.
// Refused and named, never moved: no live entry or more than one, a split
// debit, an entry dated off the payment's day, an entry a bank statement holds
// (a match or a line booked as it), a closed bank month, money another company
// holds, a merchant report line or a bank card settlement on the payment. An
// invoice payment keyed Voucher in a bank is only named: a person decides it.
//
// HOW.
// MODE=plan (the default) reads and prints each move (order, payment, day,
// amount, the account it leaves), the refused and named ones, and the plan's
// id; it writes nothing.
// MODE=apply (APPLY=1) with CONFIRM="MOVE FAIR VOUCHERS TO VOUCHER RECEIVED"
// and the plan's PLAN_ID: stops, writing nothing, if the selection is no
// longer the plan's. Then each payment in its own transaction: the payment is
// locked and read again, and it and its entry must still be the plan's, else
// nothing is written for it and the run stops.
// Then every moved payment is read back on a FRESH connection: its old entry
// reversed, one live entry on the same day, one debit of its amount on
// VOUCHER RECEIVED and one credit of its amount.
//
// RE-RUN: harmless. A moved payment's live entry debits VOUCHER RECEIVED, so
// it is not selected again; a run stopped part-way leaves each payment moved
// whole or untouched, and the next run takes the rest.
//
// Env: COMPANY_ID (1 = Houzs Century), DATABASE_URL, PLAN_ID (apply).
//   COMPANY_ID=1 npx tsx scripts/repost-voucher-payments.mjs   # plan
//   COMPANY_ID=1 PLAN_ID=<from the plan> MODE=apply CONFIRM="MOVE FAIR VOUCHERS TO VOUCHER RECEIVED" npx tsx scripts/repost-voucher-payments.mjs

import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { pgrestShim } from './lib/pgrest-shim.mjs';
import { dayOf, movedProblems, planId, voucherMoves } from './lib/voucher-reposts.mjs';
import { ledgerFactsOf, repostSoPaymentEdit } from '../src/acc/payment-repost.ts';
import { rebankTxClient } from '../src/acc/rebank-transaction.ts';
import { resolveRoles } from '../src/acc/rules.ts';
import { isVoucherPayment } from '../src/acc/voucher-payment.ts';
import { settleScmStatements } from '../src/scm/lib/pg-supabase-transaction.ts';

const MODE = String(process.env.MODE || 'plan').trim().toLowerCase();
const APPLY = MODE === 'apply' || process.env.APPLY === '1';
const PHRASE = 'MOVE FAIR VOUCHERS TO VOUCHER RECEIVED';
const COMPANY_ID = Number(process.env.COMPANY_ID);

const stop = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (!Number.isInteger(COMPANY_ID) || COMPANY_ID <= 0) stop('COMPANY_ID is required (1 = Houzs Century).', 2);
const confirm = (process.env.CONFIRM ?? '').trim();
if (APPLY && confirm !== PHRASE) stop(`CONFIRM must be exactly "${PHRASE}" to apply. Nothing was written.`, 2);
const PLAN_ID = (process.env.PLAN_ID ?? '').trim();
if (APPLY && !/^[0-9a-f]{12}$/.test(PLAN_ID)) stop('PLAN_ID (the id the plan printed) is required to apply. Nothing was written.', 2);
if (!process.env.DATABASE_URL) stop('DATABASE_URL is not set.', 2);

/* As the Worker's client (db/pg.ts): a bigint is a number. A DATE comes back
   as its 'YYYY-MM-DD' text, as PostgREST hands it to the app. */
const OPTIONS = {
  ssl: 'require', prepare: false, fetch_types: false,
  types: {
    bigint: { to: 20, from: [20], parse: (x) => Number(x), serialize: (x) => String(x) },
    dateText: { to: 1082, from: [1082], serialize: (x) => x, parse: (x) => x },
  },
};
/* paid_at as PostgREST writes it, so the poster reads the same day the app does. */
const PAID_AT = (t) => `to_char(${t}.paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"')`;

// ── Plan ─────────────────────────────────────────────────────────────────────
const sql = postgres(process.env.DATABASE_URL, { ...OPTIONS, max: 2 });
let target, moves, refused, named;
try {
  const roles = await resolveRoles(pgrestShim(sql, 'scm'), COMPANY_ID);
  target = roles.VOUCHER_RECEIVED;
  const acct = await sql`
    SELECT is_active FROM scm.accounts WHERE company_id = ${COMPANY_ID} AND account_code = ${target}`;
  if (acct.length !== 1 || acct[0].is_active !== true) {
    throw new Error(`VOUCHER RECEIVED (${target}) is not an active account of company ${COMPANY_ID}: nothing can move onto it.`);
  }

  const pays = await sql.unsafe(`
    SELECT p.id::text AS id, p.so_doc_no, p.amount_sen, p.method, p.online_type, ${PAID_AT('p')} AS paid_at
      FROM scm.mfg_sales_order_payments p
     WHERE p.company_id = $1 AND p.method = 'transfer' AND p.online_type ILIKE '%voucher%'`, [COMPANY_ID]);
  const ids = pays.filter((p) => isVoucherPayment(p.method, p.online_type)).map((p) => p.id);
  const live = ids.length === 0 ? [] : await sql`
    SELECT j.je_no, j.source_doc_no, j.entry_date,
           (SELECT string_agg(l.account_code, ',' ORDER BY l.account_code) FROM scm.journal_entry_lines l
             WHERE l.journal_entry_id = j.id AND l.debit_sen > 0) AS debits
      FROM scm.journal_entries j
     WHERE j.company_id = ${COMPANY_ID} AND j.source_type = 'SOPAY' AND j.posted AND NOT j.reversed AND j.source_doc_no IN ${sql(ids)}`;
  const jeNos = live.map((e) => e.je_no);
  const none = ['-'];
  const matched = await sql`
    SELECT je_no FROM scm.acc_bank_statement_matches WHERE company_id = ${COMPANY_ID} AND je_no IN ${sql(jeNos.length ? jeNos : none)}
    UNION SELECT posted_je_no FROM scm.acc_bank_statement_lines WHERE company_id = ${COMPANY_ID} AND posted_je_no IN ${sql(jeNos.length ? jeNos : none)}`;
  const locks = await sql`
    SELECT account_code, to_char(period_month, 'YYYY-MM') AS month FROM scm.acc_bank_month_locks
     WHERE company_id = ${COMPANY_ID} AND released_at IS NULL`;
  const claims = await sql`
    SELECT payment_id, 'another company holds its money' AS why FROM scm.acc_money_at_company
     WHERE company_id = ${COMPANY_ID} AND payment_source = 'SOPAY' AND payment_id IN ${sql(ids.length ? ids : none)}
    UNION ALL SELECT payment_id, 'a merchant report line holds it' FROM scm.acc_settlement_matches
     WHERE company_id = ${COMPANY_ID} AND payment_source = 'SOPAY' AND payment_id IN ${sql(ids.length ? ids : none)}
    UNION ALL SELECT payment_id, 'a bank card settlement holds it' FROM scm.acc_bank_card_settlements
     WHERE company_id = ${COMPANY_ID} AND payment_source = 'SOPAY' AND payment_id IN ${sql(ids.length ? ids : none)}`;
  const onStatement = new Set(matched.map((m) => String(m.je_no)));
  const closed = new Set(locks.map((l) => `${l.account_code}|${l.month}`));

  const rows = pays.filter((p) => ids.includes(p.id)).map((p) => {
    const entries = live.filter((e) => String(e.source_doc_no) === p.id)
      .map((e) => ({ je_no: String(e.je_no), entry_date: dayOf(e.entry_date), debits: String(e.debits ?? '').split(',').filter(Boolean) }));
    const held = claims.filter((c) => String(c.payment_id) === p.id).map((c) => c.why);
    for (const e of entries) {
      if (onStatement.has(e.je_no)) held.push('a bank statement holds it');
      for (const a of e.debits) if (closed.has(`${a}|${String(e.entry_date).slice(0, 7)}`)) held.push(`${a} ${String(e.entry_date).slice(0, 7)} is closed`);
    }
    return { id: p.id, so_doc_no: p.so_doc_no, paid_on: dayOf(p.paid_at), amount_sen: Number(p.amount_sen), live: entries, held };
  });
  ({ moves, refused } = voucherMoves(rows, target));

  named = await sql.unsafe(`
    SELECT p.id::text AS id, si.invoice_number, p.amount_sen,
           (SELECT l.account_code FROM scm.journal_entries j JOIN scm.journal_entry_lines l ON l.journal_entry_id = j.id AND l.debit_sen > 0
             WHERE j.company_id = p.company_id AND j.source_type = 'SIPAY' AND j.source_doc_no = p.id::text AND j.posted AND NOT j.reversed
             LIMIT 1) AS debit
      FROM scm.sales_invoice_payments p
      LEFT JOIN scm.sales_invoices si ON si.id = p.sales_invoice_id AND si.company_id = p.company_id
     WHERE p.company_id = $1 AND p.method = 'transfer' AND p.online_type ILIKE '%voucher%'`, [COMPANY_ID]);
  named = named.filter((n) => n.debit !== target);
} catch (e) {
  await sql.end();
  stop(String(e?.message ?? e));
}

const id = planId(moves, target);
const total = moves.reduce((s, m) => s + m.amount_sen, 0);
console.log(`Company ${COMPANY_ID}: ${moves.length} voucher payment(s), RM ${(total / 100).toFixed(2)} in all, to move onto VOUCHER RECEIVED (${target}); ${refused.length} refused; ${named.length} invoice payment(s) named.`);
for (const m of moves) console.log(`  MOVE ${m.so_doc_no} payment ${m.id.slice(0, 8)} ${m.day} RM ${(m.amount_sen / 100).toFixed(2)}: ${m.je_no} on ${m.from} -> ${target}`);
for (const r of refused) console.log(`  REFUSED ${r.so_doc_no} payment ${r.id.slice(0, 8)}: ${r.why}`);
for (const n of named) console.log(`  NAMED ${n.invoice_number ?? '(no invoice)'} invoice payment ${String(n.id).slice(0, 8)} RM ${(Number(n.amount_sen) / 100).toFixed(2)}: on ${n.debit ?? 'no entry'}, left for a person`);
console.log(`PLAN_ID ${id}`);

if (moves.length === 0) {
  await sql.end();
  console.log('Nothing to move.');
  process.exit(0);
}
if (!APPLY) {
  await sql.end();
  console.log(`\nPLAN only — nothing was written. To do it: MODE=apply, CONFIRM="${PHRASE}", PLAN_ID=${id}.`);
  process.exit(0);
}
if (PLAN_ID !== id) {
  await sql.end();
  stop(`PLAN_ID ${PLAN_ID} is not this plan (${id}): the payments changed since it was read. Plan again. Nothing was written.`, 2);
}

// ── Apply: one transaction per payment ───────────────────────────────────────
const done = [];
const failed = [];
for (const m of moves) {
  try {
    const out = await sql.begin(async (tx) => {
      const [p] = await tx.unsafe(`
        SELECT p.id::text AS id, p.so_doc_no, p.company_id, p.amount_sen, p.method, p.merchant_provider, p.online_type, ${PAID_AT('p')} AS paid_at
          FROM scm.mfg_sales_order_payments p
         WHERE p.id::text = $1 AND p.company_id = $2
           FOR UPDATE`, [m.id, COMPANY_ID]);
      if (!p || !isVoucherPayment(p.method, p.online_type) || Number(p.amount_sen) !== m.amount_sen || dayOf(p.paid_at) !== m.day) {
        throw new Error('the payment changed since the plan — plan again');
      }
      const now = await tx`
        SELECT je_no FROM scm.journal_entries
         WHERE company_id = ${COMPANY_ID} AND source_type = 'SOPAY' AND source_doc_no = ${m.id} AND posted AND NOT reversed`;
      if (now.length !== 1 || String(now[0].je_no) !== m.je_no) throw new Error(`its live entry is no longer ${m.je_no} — plan again`);
      const after = { ...p, amount_sen: Number(p.amount_sen), company_id: COMPANY_ID };
      const r = await repostSoPaymentEdit(rebankTxClient(tx), { before: { ...ledgerFactsOf(after), onlineType: null }, after });
      await settleScmStatements(tx);
      if (!r.ok || r.status !== 'reposted') throw new Error(`not re-posted: ${r.status}${r.reason ? ` ${r.reason}` : ''}`);
      return r;
    });
    done.push(m);
    console.log(`  moved ${m.so_doc_no} payment ${m.id.slice(0, 8)}: ${m.je_no} reversed by ${out.contraJeNo}, booked again as ${out.jeNo} on ${target}`);
  } catch (e) {
    failed.push(`${m.so_doc_no} payment ${m.id}: ${String(e?.message ?? e)} (nothing written for it)`);
    break;
  }
}
await sql.end();

console.log(`\n${done.length} payment(s) to read back; ${failed.length} failed.`);
for (const f of failed) console.log(`  FAILED ${f}`);

// ── Verify, on a FRESH connection ────────────────────────────────────────────
const check = postgres(process.env.DATABASE_URL, { ...OPTIONS, max: 1 });
const problems = [];
try {
  const ids = done.map((d) => d.id);
  if (ids.length > 0) {
    const entries = await check`
      SELECT id::text AS id, je_no, source_doc_no, posted, reversed, entry_date FROM scm.journal_entries
       WHERE company_id = ${COMPANY_ID} AND source_type = 'SOPAY' AND source_doc_no IN ${check(ids)}`;
    const entryIds = entries.map((e) => e.id);
    const lines = entryIds.length === 0 ? [] : await check`
      SELECT journal_entry_id::text AS journal_entry_id, account_code, debit_sen, credit_sen FROM scm.journal_entry_lines
       WHERE journal_entry_id::text IN ${check(entryIds)}`;
    for (const d of done) {
      problems.push(...movedProblems({
        want: { id: d.id, day: d.day, amount_sen: d.amount_sen, je_no: d.je_no, target },
        entries: entries.filter((e) => String(e.source_doc_no) === d.id)
          .map((e) => ({ ...e, lines: lines.filter((l) => l.journal_entry_id === e.id) })),
      }));
    }
  }
} finally {
  await check.end();
}
if (problems.length > 0) stop(`VERIFY FAILED after the run:\n  ${problems.join('\n  ')}`);
console.log(`Verified on a fresh connection: ${done.length} payment(s), each with its old entry reversed and one live entry on its own day, Dr ${target} / one credit, for its amount.`);
if (failed.length > 0) process.exit(1);
