#!/usr/bin/env node
// repost-voucher-payments.mjs — fair vouchers become the Voucher payment
// method, booked on VOUCHER RECEIVED.
//
// WHY. The owner, 2026-12-04 (他是voucher 来的 … 主办会还钱): a voucher a fair
// organiser hands out, that a customer pays with, is money the organiser owes
// us, not money in the bank. Then (不对，voucher 也是一个大类，而不是选bank
// transfer/ duit now): Voucher is a payment method of its own, not a sub-type
// of Bank transfer / DuitNow. The app books a Voucher payment Dr VOUCHER
// RECEIVED / Cr AR (src/acc/voucher-payment.ts). Before this, staff keyed a
// voucher as Bank transfer with the Voucher sub-type, booked into a bank where
// no statement will ever carry it. When the organiser pays, Finance books that
// bank line to VOUCHER RECEIVED with Record journal.
//
// WHAT CHANGES, for one company.
// Its lists (SO Maintenance): the Voucher payment method is added after the
// last method (or turned on), and every voucher sub-type under Bank transfer is
// turned off, so a voucher can only be keyed the new way.
// Its order payments keyed Bank transfer with the Voucher sub-type: each is
// re-keyed to the Voucher method (no sub-type, version moved by one); its one
// live entry, when it debits another account than the company's VOUCHER
// RECEIVED role, is reversed on its own date and booked again, the same day and
// amount, on VOUCHER RECEIVED (repostSoPaymentEdit, the app's edit path); a
// draft receipt follows the method (followPaymentEdit; a formal one stands, as
// it does for any method-only edit); the UPDATE_PAYMENT audit row says what
// moved. All of a payment's writes are ONE database transaction (rebankTxClient,
// as the receipt move uses): committed together or not at all. The amount, the
// day, the account sheet (where staff typed the voucher number) and the deposit
// invoice stay as they are; AutoCount is not told (it holds the account sheet
// and the balance, and neither moves).
// Refused and named, never changed: no live entry or more than one, a split
// debit, an entry dated off the payment's day, an entry a bank statement holds
// (a match or a line booked as it), a closed bank month, money another company
// holds, a merchant report line or a bank card settlement on the payment, and a
// Voucher-method payment whose entry is off VOUCHER RECEIVED. An invoice
// payment that is a voucher off VOUCHER RECEIVED is only named: a person
// decides it.
//
// HOW.
// SCOPE (required): lists = the company's lists only, its older voucher
// payments stay as they are and are listed as LEFT (owner 2026-12-04: 只加
// Voucher); all = the lists and those payments.
// MODE=plan (the default) reads and prints the list steps, each payment
// (order, payment, day, amount, the account its entry leaves, if any), the
// refused and named ones, and the plan's id; it writes nothing.
// MODE=apply (APPLY=1) with CONFIRM="MAKE FAIR VOUCHERS THE VOUCHER METHOD" and
// the plan's PLAN_ID: stops, writing nothing, if the selection is no longer the
// plan's. Then the lists in one transaction, read again under lock and still
// the plan's, then each payment in its own transaction: the payment is locked
// and read again, and it and its entry must still be the plan's, else nothing
// is written for it and the run stops.
// Then everything is read back on a FRESH connection: one Voucher method, on,
// and no voucher sub-type on; each payment the Voucher method with no sub-type
// at the next version, a draft receipt saying voucher, its old entry reversed
// if it moved (live if not), one live entry on the payment's day, one debit of
// its amount on VOUCHER RECEIVED and one credit of its amount.
//
// RE-RUN: harmless. A changed payment is the Voucher method on VOUCHER
// RECEIVED, so it is not selected again; the lists, once right, need no step; a
// run stopped part-way leaves each payment changed whole or untouched, and the
// next run takes the rest. A SCOPE=lists run leaves every payment for a later
// SCOPE=all run.
//
// Env: COMPANY_ID (1 = Houzs Century), SCOPE (lists | all), DATABASE_URL, PLAN_ID (apply).
//   COMPANY_ID=1 SCOPE=lists npx tsx scripts/repost-voucher-payments.mjs   # plan
//   COMPANY_ID=1 SCOPE=lists PLAN_ID=<from the plan> MODE=apply CONFIRM="MAKE FAIR VOUCHERS THE VOUCHER METHOD" npx tsx scripts/repost-voucher-payments.mjs

import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { pgrestShim } from './lib/pgrest-shim.mjs';
import { dayOf, listProblems, listSteps, movedProblems, movesIn, planId, scopeOf, voucherMoves } from './lib/voucher-reposts.mjs';
import { ledgerFactsOf, repostSoPaymentEdit } from '../src/acc/payment-repost.ts';
import { AMEND_SOURCE, ledgerFieldChange } from '../src/acc/payment-corrections.ts';
import { followPaymentEdit } from '../src/acc/receipts.ts';
import { rebankTxClient } from '../src/acc/rebank-transaction.ts';
import { resolveRoles } from '../src/acc/rules.ts';
import { isVoucherPayment } from '../src/acc/voucher-payment.ts';
import { receiptFieldChange, soPaymentFieldChanges } from '../src/scm/lib/so-payment-row.ts';
import { recordSoAudit } from '../src/scm/lib/so-audit.ts';
import { settleScmStatements } from '../src/scm/lib/pg-supabase-transaction.ts';

const MODE = String(process.env.MODE || 'plan').trim().toLowerCase();
const APPLY = MODE === 'apply' || process.env.APPLY === '1';
const PHRASE = 'MAKE FAIR VOUCHERS THE VOUCHER METHOD';
const COMPANY_ID = Number(process.env.COMPANY_ID);
const WHO = 'repost-voucher-payments.mjs';
const REASON = 'Owner 2026-12-04: a fair voucher is a payment method of its own, owed by the organiser (VOUCHER RECEIVED), not money in a bank.';

const stop = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (!Number.isInteger(COMPANY_ID) || COMPANY_ID <= 0) stop('COMPANY_ID is required (1 = Houzs Century).', 2);
const SCOPE = scopeOf(process.env.SCOPE);
if (SCOPE === null) stop('SCOPE is required: lists (the company\'s lists only) or all (the lists and its older voucher payments). Nothing was written.', 2);
const confirm = (process.env.CONFIRM ?? '').trim();
if (APPLY && confirm !== PHRASE) stop(`CONFIRM must be exactly "${PHRASE}" to apply. Nothing was written.`, 2);
const PLAN_ID = (process.env.PLAN_ID ?? '').trim();
if (APPLY && !/^[0-9a-f]{12}$/.test(PLAN_ID)) stop('PLAN_ID (the id the plan printed) is required to apply. Nothing was written.', 2);
if (!process.env.DATABASE_URL) stop('DATABASE_URL is not set.', 2);

/* As the Worker's client (db/pg.ts): a bigint is a number. A DATE (paid_at is
   one) comes back as its 'YYYY-MM-DD' text, as PostgREST hands it to the app. */
const OPTIONS = {
  ssl: 'require', prepare: false, fetch_types: false,
  types: {
    bigint: { to: 20, from: [20], parse: (x) => Number(x), serialize: (x) => String(x) },
    dateText: { to: 1082, from: [1082], serialize: (x) => x, parse: (x) => x },
  },
};
/* The columns the UPDATE_PAYMENT audit compares (so-payment-row's SoPaymentEditable). */
const EDITABLE = ['paid_at', 'method', 'amount_sen', 'merchant_provider', 'installment_months', 'online_type', 'approval_code', 'account_sheet', 'collected_by'];
const rm = (sen) => `RM ${(Number(sen) / 100).toFixed(2)}`;
const readLists = (q) => q`
  SELECT id::text AS id, category, value, sort_order, active FROM scm.so_dropdown_options
   WHERE company_id = ${COMPANY_ID} AND category IN ('payment_method', 'online_type') ORDER BY category, sort_order, value`;
const split = (rows) => [rows.filter((r) => r.category === 'payment_method'), rows.filter((r) => r.category === 'online_type')];

// ── Plan ─────────────────────────────────────────────────────────────────────
const sql = postgres(process.env.DATABASE_URL, { ...OPTIONS, max: 2 });
let target, steps, moves, refused, named;
try {
  const roles = await resolveRoles(pgrestShim(sql, 'scm'), COMPANY_ID);
  target = roles.VOUCHER_RECEIVED;
  const acct = await sql`
    SELECT is_active FROM scm.accounts WHERE company_id = ${COMPANY_ID} AND account_code = ${target}`;
  if (acct.length !== 1 || acct[0].is_active !== true) {
    throw new Error(`VOUCHER RECEIVED (${target}) is not an active account of company ${COMPANY_ID}: nothing can be booked on it.`);
  }
  steps = listSteps(...split(await readLists(sql)));

  const pays = await sql`
    SELECT p.id::text AS id, p.so_doc_no, p.amount_sen, p.method, p.online_type, p.paid_at, p.version
      FROM scm.mfg_sales_order_payments p
     WHERE p.company_id = ${COMPANY_ID} AND (p.method = 'voucher' OR (p.method = 'transfer' AND p.online_type ILIKE '%voucher%'))`;
  const vouchers = pays.filter((p) => isVoucherPayment(p.method, p.online_type));
  const ids = vouchers.map((p) => p.id);
  const none = ['-'];
  const live = ids.length === 0 ? [] : await sql`
    SELECT j.je_no, j.source_doc_no, j.entry_date,
           (SELECT string_agg(l.account_code, ',' ORDER BY l.account_code) FROM scm.journal_entry_lines l
             WHERE l.journal_entry_id = j.id AND l.debit_sen > 0) AS debits
      FROM scm.journal_entries j
     WHERE j.company_id = ${COMPANY_ID} AND j.source_type = 'SOPAY' AND j.posted AND NOT j.reversed AND j.source_doc_no IN ${sql(ids)}`;
  const jeNos = live.map((e) => e.je_no);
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

  const rows = vouchers.map((p) => {
    const entries = live.filter((e) => String(e.source_doc_no) === p.id)
      .map((e) => ({ je_no: String(e.je_no), entry_date: dayOf(e.entry_date), debits: String(e.debits ?? '').split(',').filter(Boolean) }));
    const held = claims.filter((c) => String(c.payment_id) === p.id).map((c) => c.why);
    for (const e of entries) {
      if (e.debits.length === 1 && e.debits[0] === target) continue;
      if (onStatement.has(e.je_no)) held.push('a bank statement holds it');
      for (const a of e.debits) if (closed.has(`${a}|${String(e.entry_date).slice(0, 7)}`)) held.push(`${a} ${String(e.entry_date).slice(0, 7)} is closed`);
    }
    return { id: p.id, so_doc_no: p.so_doc_no, method: p.method, version: Number(p.version), paid_on: dayOf(p.paid_at), amount_sen: Number(p.amount_sen), live: entries, held };
  });
  ({ moves, refused } = voucherMoves(rows, target));

  named = await sql`
    SELECT p.id::text AS id, si.invoice_number, p.amount_sen,
           (SELECT l.account_code FROM scm.journal_entries j JOIN scm.journal_entry_lines l ON l.journal_entry_id = j.id AND l.debit_sen > 0
             WHERE j.company_id = p.company_id AND j.source_type = 'SIPAY' AND j.source_doc_no = p.id::text AND j.posted AND NOT j.reversed
             LIMIT 1) AS debit
      FROM scm.sales_invoice_payments p
      LEFT JOIN scm.sales_invoices si ON si.id = p.sales_invoice_id AND si.company_id = p.company_id
     WHERE p.company_id = ${COMPANY_ID} AND (p.method = 'voucher' OR (p.method = 'transfer' AND p.online_type ILIKE '%voucher%'))`;
  named = named.filter((n) => n.debit !== target);
} catch (e) {
  await sql.end();
  stop(String(e?.message ?? e));
}

const applied = movesIn(SCOPE, moves);
const left = moves.filter((m) => !applied.includes(m));
const id = planId(steps, applied, target, SCOPE);
const total = applied.reduce((s, m) => s + m.amount_sen, 0);
console.log(`Company ${COMPANY_ID}, SCOPE=${SCOPE}: ${steps.length} list step(s); ${applied.length} voucher payment(s), ${rm(total)} in all, to make the Voucher method on VOUCHER RECEIVED (${target}); ${left.length} left as they are; ${refused.length} refused; ${named.length} invoice payment(s) named.`);
for (const s of steps) {
  if (s.kind === 'add_method') console.log(`  LIST add the payment method ${s.value} (label ${s.label}, order ${s.sort_order})`);
  else if (s.kind === 'method_on') console.log(`  LIST turn the payment method Voucher on (row ${s.id.slice(0, 8)})`);
  else console.log(`  LIST turn the Bank transfer sub-type ${s.value} off (row ${s.id.slice(0, 8)})`);
}
for (const m of applied) {
  const entry = m.from ? `${m.je_no} on ${m.from} -> ${target}` : `${m.je_no} already on ${target}, stays`;
  console.log(`  PAYMENT ${m.so_doc_no} payment ${m.id.slice(0, 8)} ${m.day} ${rm(m.amount_sen)}: Bank transfer / Voucher -> Voucher; ${entry}`);
}
for (const m of left) console.log(`  LEFT ${m.so_doc_no} payment ${m.id.slice(0, 8)} ${m.day} ${rm(m.amount_sen)}: stays Bank transfer / Voucher, ${m.je_no} on ${m.from ?? target}`);
for (const r of refused) console.log(`  REFUSED ${r.so_doc_no} payment ${r.id.slice(0, 8)}: ${r.why}`);
for (const n of named) console.log(`  NAMED ${n.invoice_number ?? '(no invoice)'} invoice payment ${String(n.id).slice(0, 8)} ${rm(n.amount_sen)}: on ${n.debit ?? 'no entry'}, left for a person`);
console.log(`PLAN_ID ${id}`);

if (steps.length === 0 && applied.length === 0) {
  await sql.end();
  console.log('Nothing to change.');
  process.exit(0);
}
if (!APPLY) {
  await sql.end();
  console.log(`\nPLAN only — nothing was written. To do it: SCOPE=${SCOPE}, MODE=apply, CONFIRM="${PHRASE}", PLAN_ID=${id}.`);
  process.exit(0);
}
if (PLAN_ID !== id) {
  await sql.end();
  stop(`PLAN_ID ${PLAN_ID} is not this plan (${id}): the lists or payments changed since it was read. Plan again. Nothing was written.`, 2);
}

// ── Apply: the lists, then one transaction per payment ───────────────────────
const failed = [];
if (steps.length > 0) {
  try {
    await sql.begin(async (tx) => {
      const now = listSteps(...split(await tx`
        SELECT id::text AS id, category, value, sort_order, active FROM scm.so_dropdown_options
         WHERE company_id = ${COMPANY_ID} AND category IN ('payment_method', 'online_type') ORDER BY category, sort_order, value
           FOR UPDATE`));
      if (JSON.stringify(now) !== JSON.stringify(steps)) throw new Error('the lists changed since the plan — plan again');
      for (const s of steps) {
        const out = s.kind === 'add_method'
          ? await tx`
              INSERT INTO scm.so_dropdown_options (company_id, category, value, label, sort_order, active)
              VALUES (${COMPANY_ID}, 'payment_method', ${s.value}, ${s.label}, ${s.sort_order}, true)`
          : await tx`
              UPDATE scm.so_dropdown_options SET active = ${s.kind === 'method_on'}
               WHERE company_id = ${COMPANY_ID} AND id::text = ${s.id}
                 AND category = ${s.kind === 'method_on' ? 'payment_method' : 'online_type'}`;
        if (out.count !== 1) throw new Error(`list step ${s.kind} touched ${out.count} rows, not 1`);
      }
    });
    console.log(`  lists: ${steps.length} step(s) done`);
  } catch (e) {
    failed.push(`lists: ${String(e?.message ?? e)} (nothing written for them)`);
  }
}

const done = [];
for (const m of failed.length > 0 ? [] : applied) {
  try {
    const out = await sql.begin(async (tx) => {
      const [p] = await tx`
        SELECT p.id::text AS id, p.so_doc_no, p.company_id, p.version, ${tx(EDITABLE)}
          FROM scm.mfg_sales_order_payments p
         WHERE p.id::text = ${m.id} AND p.company_id = ${COMPANY_ID}
           FOR UPDATE`;
      if (!p || p.method !== 'transfer' || !isVoucherPayment(p.method, p.online_type) || Number(p.version) !== m.version
        || Number(p.amount_sen) !== m.amount_sen || dayOf(p.paid_at) !== m.day) {
        throw new Error('the payment changed since the plan — plan again');
      }
      const was = await tx`
        SELECT je_no FROM scm.journal_entries
         WHERE company_id = ${COMPANY_ID} AND source_type = 'SOPAY' AND source_doc_no = ${m.id} AND posted AND NOT reversed`;
      if (was.length !== 1 || String(was[0].je_no) !== m.je_no) throw new Error(`its live entry is no longer ${m.je_no} — plan again`);

      const before = { ...p, amount_sen: Number(p.amount_sen) };
      const next = { ...before, method: 'voucher', online_type: null };
      const up = await tx`
        UPDATE scm.mfg_sales_order_payments
           SET method = 'voucher', online_type = NULL, version = ${m.version + 1}, updated_at = now()
         WHERE id::text = ${m.id} AND company_id = ${COMPANY_ID} AND version = ${m.version}`;
      if (up.count !== 1) throw new Error('not re-keyed: version conflict — plan again');

      const db = rebankTxClient(tx);
      let ledger = { originalJeNo: null, contraJeNo: null, jeNo: null };
      if (m.from) {
        const r = await repostSoPaymentEdit(db, {
          before: ledgerFactsOf(before),
          after: { id: m.id, so_doc_no: p.so_doc_no, company_id: COMPANY_ID, paid_at: next.paid_at, method: next.method, merchant_provider: next.merchant_provider, online_type: null, amount_sen: next.amount_sen },
        });
        if (!r.ok || r.status !== 'reposted') throw new Error(`not re-posted: ${r.status}${r.reason ? ` ${r.reason}` : ''}`);
        ledger = { originalJeNo: r.originalJeNo, contraJeNo: r.contraJeNo, jeNo: r.jeNo };
      }
      const receipt = await followPaymentEdit(db, {
        source: 'SOPAY', paymentId: m.id, companyId: COMPANY_ID,
        next: { amountSen: next.amount_sen, paidAt: m.day, method: 'voucher' },
        why: `Payment on ${p.so_doc_no} re-keyed to the Voucher method`, actor: WHO,
      });
      if (!receipt.ok) throw new Error(`its receipt did not follow: ${receipt.reason}`);
      await recordSoAudit(db, {
        docNo: p.so_doc_no, action: 'UPDATE_PAYMENT', actorId: null, actorName: WHO, paymentId: m.id,
        fieldChanges: [...soPaymentFieldChanges(before, next), ...ledgerFieldChange(ledger), ...receiptFieldChange(receipt.touch)],
        source: AMEND_SOURCE, note: `${WHO}: ${REASON}`,
      });
      await settleScmStatements(tx);
      return ledger;
    });
    done.push(m);
    console.log(`  changed ${m.so_doc_no} payment ${m.id.slice(0, 8)} to Voucher${out.jeNo ? `: ${m.je_no} reversed by ${out.contraJeNo}, booked again as ${out.jeNo} on ${target}` : ''}`);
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
  if (steps.length > 0 && !failed.some((f) => f.startsWith('lists:'))) problems.push(...listProblems(...split(await readLists(check))));
  const ids = done.map((d) => d.id);
  if (ids.length > 0) {
    const payments = await check`
      SELECT id::text AS id, method, online_type, version FROM scm.mfg_sales_order_payments
       WHERE company_id = ${COMPANY_ID} AND id::text IN ${check(ids)}`;
    const receipts = await check`
      SELECT payment_id, status, method FROM scm.acc_official_receipts
       WHERE company_id = ${COMPANY_ID} AND payment_source = 'SOPAY' AND payment_id IN ${check(ids)} AND status <> 'CANCELLED'`;
    const entries = await check`
      SELECT id::text AS id, je_no, source_doc_no, posted, reversed, entry_date FROM scm.journal_entries
       WHERE company_id = ${COMPANY_ID} AND source_type = 'SOPAY' AND source_doc_no IN ${check(ids)}`;
    const entryIds = entries.map((e) => e.id);
    const lines = entryIds.length === 0 ? [] : await check`
      SELECT journal_entry_id::text AS journal_entry_id, account_code, debit_sen, credit_sen FROM scm.journal_entry_lines
       WHERE journal_entry_id::text IN ${check(entryIds)}`;
    for (const d of done) {
      problems.push(...movedProblems({
        want: { id: d.id, day: d.day, amount_sen: d.amount_sen, version: d.version, je_no: d.je_no, moved: d.from !== null, target },
        payment: payments.find((x) => x.id === d.id) ?? null,
        receipt: receipts.find((x) => String(x.payment_id) === d.id) ?? null,
        entries: entries.filter((e) => String(e.source_doc_no) === d.id)
          .map((e) => ({ ...e, lines: lines.filter((l) => l.journal_entry_id === e.id) })),
      }));
    }
  }
} finally {
  await check.end();
}
if (problems.length > 0) stop(`VERIFY FAILED after the run:\n  ${problems.join('\n  ')}`);
console.log(`Verified on a fresh connection: the lists${steps.length > 0 ? ' changed as planned' : ' unchanged'}; ${done.length} payment(s) the Voucher method, each with one live entry on its own day, Dr ${target} / one credit, for its amount.`);
if (failed.length > 0) process.exit(1);
