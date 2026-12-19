#!/usr/bin/env node
/* Posted supplier payments written to the wrong supplier: move them to the
   supplier whose bills they pay.

   WHY. A supplier group of two companies is paid into one company's bank account
   for the other company's bills, and each payment was written to the company that
   received the money. One supplier then reads overpaid and the other unpaid, on
   its page, in AP aging and in the forecast cash flow. A posted voucher cannot be
   edited and a hand journal may not touch a creditor control (acc/engine.ts), so
   no screen can put this right. Owner 2026-12-19 (帮我改): put the payments on
   the supplier whose bills they pay.

   WHAT MOVES: the voucher's supplier and payee name, the supplier and that name
   on its journal, and its supplier advance. WHAT STAYS: number, day, amount,
   accounts, the bank account it was paid into, the journal's number and its bank
   match. Nothing is paid, posted or reversed. Each voucher gets an
   entity_audit_log row that keeps the old payee.

   WHAT IS REFUSED: lib/voucher-supplier-move.mjs. Each voucher must be a posted
   MYR supplier payment on FROM_CODE with one live journal wholly on that
   supplier, its whole amount still an unused advance, no bill settled and no
   payment request behind it; both suppliers must book to the same creditor
   control. One voucher refused stops the whole run.

   MODE=plan (default) prints what would move and writes nothing. MODE=apply needs
   CONFIRM="I HAVE REVIEWED THE DRY-RUN" and writes in ONE transaction that locks
   the rows, decides again from what it reads there, and rolls back unless the two
   balances move by exactly the payments and the control stands still. Then a
   fresh connection reads every moved row back.

   OUTPUT is public in Actions: codes, voucher and journal numbers, days and
   counts, with the RM figures hidden there by the public-log guard. No names.

   Env: COMPANY, FROM_CODE, TO_CODE, VOUCHERS (numbers separated by commas),
   NOTE (optional, kept on the audit rows).

   RE-RUN: inert. A voucher already on TO_CODE is skipped, and a failed apply
   rolled back, so a re-run plans from the same state. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { creditorControls } from './lib/supplier-recode.mjs';
import { balanceProblems, moveShapeProblems, parseVoucherList, planVoucherSupplierMove, readSupplierCode } from './lib/voucher-supplier-move.mjs';
import { apControlRole } from '../src/acc/rules.ts';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const COMPANY = Number(process.env.COMPANY);
const FROM = readSupplierCode(process.env.FROM_CODE);
const TO = readSupplierCode(process.env.TO_CODE);
const LIST = parseVoucherList(process.env.VOUCHERS);
const EXTRA_NOTE = String(process.env.NOTE ?? '').trim();
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';
const ACTOR = 'move-vouchers-to-supplier script';

const say = (m) => console.log(m);
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}
if (!Number.isInteger(COMPANY) || COMPANY <= 0 || !FROM || !TO) {
  bad('COMPANY must be a company id, FROM_CODE and TO_CODE creditor codes like 400-A001.');
  process.exit(2);
}
if (!LIST.ok) { bad(LIST.reason); process.exit(2); }

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const rm = (sen) => `RM ${(Math.abs(Number(sen)) / 100).toFixed(2)}`;
const owed = (sen) => (sen === 0 ? 'nothing owed' : `${rm(sen)} ${sen < 0 ? 'owed to it' : 'paid ahead'}`);
const whole = (rows, ...fields) => rows.map((r) => ({ ...r, ...Object.fromEntries(fields.map((f) => [f, Number(r[f])])) }));

/** Every row of the listed vouchers the move reads, changes or must leave alone. */
async function readState(db, lock) {
  const locked = lock ? db`FOR UPDATE` : db``;
  const suppliers = await db`
    SELECT id::text AS id, code, name FROM scm.suppliers
     WHERE company_id = ${COMPANY} AND code IN ${db([FROM, TO])}`;
  const controls = creditorControls(await db`
    SELECT role, account_code FROM scm.acc_account_roles
     WHERE company_id = ${COMPANY} AND role IN ('AP', 'AP_OTHER')`);
  const vouchers = whole(await db`
    SELECT id::text AS id, pv_number, voucher_date::text AS voucher_date, payee_name, supplier_id::text AS supplier_id,
           status::text AS status, purpose::text AS purpose, currency, total_sen, credit_account_code, notes,
           pay_to_bank_name, pay_to_account_no, pay_to_account_name
      FROM scm.payment_vouchers
     WHERE company_id = ${COMPANY} AND pv_number IN ${db(LIST.numbers)}
     ORDER BY voucher_date, pv_number ${locked}`, 'total_sen');
  const ids = vouchers.map((v) => v.id);
  const journals = await db`
    SELECT id::text AS id, je_no, entry_date::text AS entry_date, source_doc_no, narration, posted, reversed
      FROM scm.journal_entries
     WHERE company_id = ${COMPANY} AND source_type = 'PV' AND source_doc_no IN ${db(LIST.numbers)} ORDER BY id ${locked}`;
  const entryIds = journals.map((j) => j.id);
  return {
    fromCode: FROM, toCode: TO, controls, numbers: LIST.numbers, vouchers, journals,
    from: suppliers.find((s) => s.code === FROM) ?? null,
    to: suppliers.find((s) => s.code === TO) ?? null,
    voucherLines: ids.length ? whole(await db`
      SELECT id::text AS id, pv_id::text AS pv_id, description, debit_account_code, amount_sen
        FROM scm.payment_voucher_lines WHERE company_id = ${COMPANY} AND pv_id IN ${db(ids)} ORDER BY id ${locked}`, 'amount_sen') : [],
    journalLines: entryIds.length ? whole(await db`
      SELECT id::text AS id, journal_entry_id::text AS journal_entry_id, account_code, debit_sen, credit_sen, party_code, party_name, notes
        FROM scm.journal_entry_lines WHERE company_id = ${COMPANY} AND journal_entry_id IN ${db(entryIds)} ORDER BY id ${locked}`, 'debit_sen', 'credit_sen') : [],
    advances: ids.length ? whole(await db`
      SELECT id::text AS id, pv_id, supplier_id, amount_sen, applied_sen
        FROM scm.acc_supplier_advances WHERE company_id = ${COMPANY} AND pv_id IN ${db(ids)} ORDER BY id ${locked}`, 'amount_sen', 'applied_sen') : [],
    allocations: ids.length ? await db`
      SELECT pv_id::text AS pv_id FROM scm.pv_allocations WHERE pv_id IN ${db(ids)}` : [],
    requests: ids.length ? await db`
      SELECT pv_id::text AS pv_id FROM scm.acc_payment_requests WHERE company_id = ${COMPANY} AND pv_id IN ${db(ids)}` : [],
  };
}

/** Debit less credit on the creditor control: each supplier's, and everybody's. */
async function readBalances(db, control) {
  const [r] = await db`
    SELECT COALESCE(sum(l.debit_sen::bigint - l.credit_sen), 0)::text AS control_sen,
           COALESCE(sum(l.debit_sen::bigint - l.credit_sen) FILTER (WHERE l.party_code = ${FROM}), 0)::text AS from_sen,
           COALESCE(sum(l.debit_sen::bigint - l.credit_sen) FILTER (WHERE l.party_code = ${TO}), 0)::text AS to_sen
      FROM scm.journal_entry_lines l
      JOIN scm.journal_entries e ON e.id = l.journal_entry_id AND e.company_id = ${COMPANY}
     WHERE l.company_id = ${COMPANY} AND l.account_code = ${control} AND e.posted`;
  return { from: Number(r.from_sen), to: Number(r.to_sen), control: Number(r.control_sen) };
}

function printPlan(state, plan, balances) {
  say('\n=== payments that move ===');
  for (const m of plan.moves) {
    say(`  ${m.pvNumber} of ${m.voucherDate}, journal ${m.jeNo} (${m.journalLines.length} lines), ${m.voucherLines.length} voucher line(s): ${rm(m.totalSen)}`);
  }
  if (plan.already.length) say(`  already on ${TO}: ${plan.already.join(', ')}`);
  say('\n=== what each supplier is owed ===');
  say(`  ${FROM}: ${owed(balances.from)} -> ${owed(balances.from - plan.totalSen)}`);
  say(`  ${TO}: ${owed(balances.to)} -> ${owed(balances.to + plan.totalSen)}`);
  say(`  ${state.controls[apControlRole(FROM)]} as a whole: unchanged`);
}

async function write(tx, state, plan) {
  const { from, to } = state;
  const auditNote = `Written to ${FROM} but pays the bills of ${TO}: moved to ${TO}. Number, day, amount and the bank account paid into are unchanged.${EXTRA_NOTE ? ` ${EXTRA_NOTE}` : ''}`;
  const one = (rows, what) => { if (rows.length !== 1) throw new Error(`${what}: ${rows.length} rows changed, planned 1 — rolled back`); };
  for (const m of plan.moves) {
    one(await tx`
      UPDATE scm.payment_vouchers SET supplier_id = ${to.id}, payee_name = ${to.name}, updated_at = now()
       WHERE id = ${m.pvId} AND company_id = ${COMPANY} AND supplier_id = ${from.id} AND status = 'POSTED' RETURNING id`, m.pvNumber);
    for (const l of m.voucherLines) {
      one(await tx`
        UPDATE scm.payment_voucher_lines SET description = ${l.description}
         WHERE id = ${l.id} AND company_id = ${COMPANY} RETURNING id`, `a line of ${m.pvNumber}`);
    }
    one(await tx`
      UPDATE scm.journal_entries SET narration = ${m.narration}
       WHERE id = ${m.journalId} AND company_id = ${COMPANY} RETURNING id`, m.jeNo);
    for (const l of m.journalLines) {
      one(await tx`
        UPDATE scm.journal_entry_lines SET party_code = ${to.code}, party_name = ${to.name}, notes = ${l.notes}
         WHERE id = ${l.id} AND company_id = ${COMPANY} AND party_code = ${from.code} RETURNING id`, `a line of ${m.jeNo}`);
    }
    one(await tx`
      UPDATE scm.acc_supplier_advances SET supplier_id = ${to.id}, updated_at = now()
       WHERE id = ${m.advanceId} AND company_id = ${COMPANY} AND supplier_id = ${from.id} AND applied_sen = 0 RETURNING id`, `the advance of ${m.pvNumber}`);
    const changes = [
      { field: 'payeeName', from: m.payeeFrom, to: to.name },
      { field: 'supplierId', from: from.code, to: to.code },
    ];
    await tx`
      INSERT INTO scm.entity_audit_log (company_id, entity_type, entity_id, entity_doc_no, action, actor_name_snapshot, status_snapshot, field_changes, source, note)
      VALUES (${COMPANY}, 'PAYMENT_VOUCHER', ${m.pvId}, ${m.pvNumber}, 'UPDATE', ${ACTOR}, 'POSTED',
              ${JSON.stringify(changes)}::text::jsonb, 'script', ${auditNote})`;
  }
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${COMPANY} from=${FROM} to=${TO} vouchers=${LIST.numbers.length}`);
  const state = await readState(sql, false);
  const plan = planVoucherSupplierMove(state);
  if (plan.refusals.length) {
    for (const r of plan.refusals) bad(`REFUSED: ${r}`);
    bad(`${plan.refusals.length} refusal(s): nothing written.`);
    await sql.end({ timeout: 5 });
    process.exit(1);
  }
  const control = state.controls[apControlRole(FROM)];
  printPlan(state, plan, await readBalances(sql, control));
  if (!plan.moves.length) { note(`Every listed voucher is already on ${TO}: nothing to do.`); await sql.end({ timeout: 5 }); return; }
  if (!APPLY) {
    note(`PLAN ONLY: nothing written. ${plan.moves.length} of ${LIST.numbers.length} voucher(s) would move from ${FROM} to ${TO}.`);
    await sql.end({ timeout: 5 });
    return;
  }

  say('\n=== APPLYING IN ONE TRANSACTION ===');
  const before = await sql.begin('isolation level repeatable read', async (tx) => {
    const locked = await readState(tx, true);
    const again = planVoucherSupplierMove(locked);
    if (JSON.stringify(again) !== JSON.stringify(plan)) throw new Error('a voucher changed since the plan — rolled back');
    const was = await readBalances(tx, control);
    await write(tx, locked, again);
    const problems = balanceProblems(was, await readBalances(tx, control), again.totalSen);
    if (problems.length) throw new Error(`${problems.join('; ')} — rolled back`);
    return locked;
  });
  say(`  written: ${plan.moves.length} voucher(s)`);
  await sql.end({ timeout: 5 });

  const problems = await verify(plan, before);
  if (problems.length) {
    for (const p of problems) bad(p);
    process.exit(1);
  }
  note(`Done: ${plan.moves.length} voucher(s) are on ${TO}; their numbers, days, amounts and bank are unchanged.`);
}

/** Re-read on a connection that did not write: every moved row's values against
 *  the plan and the rows as they were, and the shape of the audit rows. */
async function verify(plan, before) {
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    say('\n=== VERIFIED ON A FRESH CONNECTION ===');
    const problems = moveShapeProblems(plan.moves, before, await readState(check, false));
    for (const m of plan.moves) say(`  ${problems.some((p) => p.startsWith(`${m.pvNumber}:`)) ? 'BAD' : 'ok '} ${m.pvNumber}`);
    const audit = await check`
      SELECT entity_doc_no, jsonb_typeof(field_changes) AS shape
        FROM scm.entity_audit_log
       WHERE company_id = ${COMPANY} AND entity_type = 'PAYMENT_VOUCHER' AND actor_name_snapshot = ${ACTOR}
         AND entity_doc_no IN ${check(plan.moves.map((m) => m.pvNumber))}`;
    for (const m of plan.moves) {
      const row = audit.find((a) => a.entity_doc_no === m.pvNumber);
      if (row?.shape !== 'array') problems.push(`${m.pvNumber}: its history row is ${row ? `a ${row.shape}` : 'missing'}`);
    }
    say(`  ${audit.length} history row(s)`);
    return problems;
  } finally {
    await check.end({ timeout: 5 });
  }
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
