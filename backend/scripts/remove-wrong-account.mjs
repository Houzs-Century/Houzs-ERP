#!/usr/bin/env node
/* An account opened by mistake: move its undone uses to the right account, then
   delete it from every company's chart.

   WHY. A sub-account opened under a bank account that is in use turns that bank
   account into a header, and the posting gate refuses a header even when the
   sub-account is hidden (acc/engine.ts checkAccounts). The chart will not delete
   a code that anything references (owner 2026-09-03: only a never-used code
   dies), so a mistaken account whose only use is a cancelled voucher and its
   reversed entry stays, and keeps blocking its parent. Owner 2026-12-10 (option
   B for 310-0061): move that undone history to the account the voucher was
   re-keyed on, then delete the code.

   WHAT MOVES, WHAT IS REFUSED: lib/wrong-account-fold.mjs. Journal lines of a
   reversal pair and cancelled vouchers move to TO_CODE; the voucher-number letter
   set for FROM_CODE and FROM_CODE's chart rows are deleted. Every column in scm
   that holds FROM_CODE is found by scanning, not from a list, and a column the
   fold does not clear is a refusal. A reversal pair counts in no statement,
   ledger or bank reconciliation (acc/reversal-pairs.ts), so the move changes no
   balance of TO_CODE in any period.

   MODE=plan (default) prints every row and writes nothing. MODE=apply needs
   CONFIRM="I HAVE REVIEWED THE DRY-RUN" and writes in ONE transaction; a
   statement that touches a different number of rows than planned rolls it all
   back. Each moved voucher and deleted chart row gets an entity_audit_log row.
   Then a fresh connection re-reads the moved rows' values, checks they still net
   to zero on TO_CODE, and scans for FROM_CODE again.

   OUTPUT is public in Actions: codes, document numbers and RM figures, with the
   figures hidden there by the public-log guard. Account names are not printed: a
   bank account's name carries its number.

   Env: FROM_CODE, TO_CODE (required); NOTE (optional, kept on the audit rows).

   RE-RUN: inert. After a successful apply FROM_CODE no longer exists, so the plan
   stops at "nothing to fold"; a failed apply rolled back, so a re-run plans from
   the same state. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { ACCOUNT_CODE_RE, planWrongAccountFold } from './lib/wrong-account-fold.mjs';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const FROM = String(process.env.FROM_CODE ?? '').trim();
const TO = String(process.env.TO_CODE ?? '').trim();
const EXTRA_NOTE = String(process.env.NOTE ?? '').trim();
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';
const ACTOR = 'remove-wrong-account script';

const say = (m) => console.log(m);
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}
if (!ACCOUNT_CODE_RE.test(FROM) || !ACCOUNT_CODE_RE.test(TO) || FROM === TO) {
  bad('FROM_CODE and TO_CODE must be two different NNN-XXXX account codes.');
  process.exit(2);
}

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const rm = (sen) => `RM ${(Number(sen) / 100).toFixed(2)}`;
const qi = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** Every scm column holding `code`: text columns named like an account code,
 *  and the json / array columns of the accounting and settings tables. */
async function homesOf(client, code) {
  const cols = await client`
    SELECT c.table_name, c.column_name, c.data_type
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema = 'scm'
       AND ((c.data_type IN ('text', 'character varying') AND (c.column_name ILIKE '%account%' OR c.column_name = 'parent_code'))
         OR (c.data_type IN ('jsonb', 'json', 'ARRAY') AND (c.table_name ILIKE 'acc%' OR c.table_name ~* '(setting|config|layout|rule)')))
     ORDER BY 1, 2`;
  const out = [];
  for (const c of cols) {
    const plain = c.data_type === 'text' || c.data_type === 'character varying';
    const [r] = await client.unsafe(
      plain
        ? `SELECT count(*)::int AS n FROM scm.${qi(c.table_name)} WHERE ${qi(c.column_name)} = $1`
        : `SELECT count(*)::int AS n FROM scm.${qi(c.table_name)} WHERE ${qi(c.column_name)}::text LIKE '%' || $1 || '%'`,
      [code]);
    if (r.n > 0) out.push({ table: c.table_name, column: c.column_name, n: r.n });
  }
  return out;
}

async function readState() {
  const acct = (rows) => rows.map((r) => ({ ...r, company_id: Number(r.company_id) }));
  const fromRows = acct(await sql`
    SELECT company_id, account_name, account_type, parent_code, is_active
      FROM scm.accounts WHERE account_code = ${FROM} ORDER BY company_id`);
  const toRows = acct(await sql`
    SELECT company_id, account_name, account_type, parent_code, is_active
      FROM scm.accounts WHERE account_code = ${TO} ORDER BY company_id`);
  const parents = [...new Set(fromRows.map((r) => r.parent_code).filter(Boolean))];
  const children = acct(await sql`
    SELECT company_id, account_code, parent_code FROM scm.accounts
     WHERE parent_code IN ${sql([FROM, TO, ...parents])}`);
  const homes = fromRows.length ? await homesOf(sql, FROM) : [];
  const lines = (await sql`
    SELECT id::text AS id, company_id, journal_entry_id::text AS journal_entry_id, debit_sen::text AS dr, credit_sen::text AS cr
      FROM scm.journal_entry_lines WHERE account_code = ${FROM}`)
    .map((l) => ({ id: l.id, company_id: Number(l.company_id), journal_entry_id: l.journal_entry_id, debit_sen: Number(l.dr), credit_sen: Number(l.cr) }));
  const jeIds = [...new Set(lines.map((l) => l.journal_entry_id))];
  const journals = jeIds.length ? (await sql`
    SELECT id::text AS id, company_id, je_no, entry_date::text AS entry_date, posted, reversed, reversed_by_je::text AS reversed_by_je
      FROM scm.journal_entries WHERE id IN ${sql(jeIds)}`).map((j) => ({ ...j, company_id: Number(j.company_id) })) : [];
  const pvs = (await sql`
    SELECT id::text AS id, company_id, pv_number, voucher_date::text AS voucher_date, status, total_sen::text AS total
      FROM scm.payment_vouchers WHERE credit_account_code = ${FROM} ORDER BY pv_number`)
    .map((p) => ({ id: p.id, company_id: Number(p.company_id), pv_number: p.pv_number, voucher_date: p.voucher_date, status: p.status, total_sen: Number(p.total) }));
  const bankLetters = (await sql`SELECT company_id, letter FROM scm.acc_bank_letters WHERE account_code = ${FROM}`)
    .map((b) => ({ company_id: Number(b.company_id), letter: b.letter }));
  const toLocks = (await sql`
    SELECT company_id, to_char(period_month, 'YYYY-MM') AS month
      FROM scm.acc_bank_month_locks WHERE account_code = ${TO} AND released_at IS NULL`)
    .map((k) => ({ company_id: Number(k.company_id), month: k.month }));
  return { from: FROM, to: TO, fromRows, toRows, children, homes, lines, journals, pvs, bankLetters, toLocks };
}

function printPlan(state, plan) {
  const shape = (r) => `${r.account_type}, under ${r.parent_code ?? '(top)'}, ${r.is_active ? 'ticked' : 'unticked'}`;
  say(`\n=== ${FROM} (the account opened by mistake) ===`);
  for (const r of state.fromRows) say(`  company ${r.company_id}: ${shape(r)}`);
  say(`\n=== ${TO} (where its undone uses go) ===`);
  for (const r of state.toRows) say(`  company ${r.company_id}: ${shape(r)}`);
  say(`\n=== every column holding ${FROM} ===`);
  for (const h of state.homes) say(`  ${h.table}.${h.column}: ${h.n}`);
  say(`\n=== journal lines that move to ${TO} ===`);
  for (const l of plan.moveLines) {
    say(`  company ${l.company_id} ${l.je_no} ${l.entry_date} line ${l.id}  Dr ${rm(l.debit_sen)}  Cr ${rm(l.credit_sen)}`);
  }
  say(`\n=== cancelled vouchers whose bank becomes ${TO} ===`);
  for (const p of plan.movePvs) say(`  company ${p.company_id} ${p.pv_number} ${p.voucher_date} ${p.status} ${rm(p.total_sen)}`);
  say(`\n=== deleted ===`);
  for (const b of plan.deleteLetters) say(`  voucher-number letter "${b.letter}" of ${FROM}, company ${b.company_id}`);
  for (const a of plan.deleteAccounts) say(`  chart row ${FROM}, company ${a.company_id}`);
  say(`\n=== takes postings again (no sub-account left under it) ===`);
  for (const p of plan.leafAgain) say(`  ${p.code}, company ${p.company_id}`);
  for (const r of plan.refusals) bad(`REFUSED: ${r}`);
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} from=${FROM} to=${TO}`);
  const state = await readState();
  const plan = planWrongAccountFold(state);
  if (plan.nothing) { note(`${FROM} does not exist: nothing to fold.`); await sql.end({ timeout: 5 }); return; }
  printPlan(state, plan);
  if (plan.refusals.length) {
    bad(`${plan.refusals.length} refusal(s): nothing written.`);
    await sql.end({ timeout: 5 });
    process.exit(1);
  }
  if (!APPLY) {
    note(`PLAN ONLY: nothing written. ${plan.moveLines.length} journal line(s) and ${plan.movePvs.length} voucher(s) would move to ${TO}; ${plan.deleteLetters.length} letter(s) and ${plan.deleteAccounts.length} chart row(s) of ${FROM} would be deleted.`);
    await sql.end({ timeout: 5 });
    return;
  }

  const auditNote = `${FROM} was opened by mistake; its undone uses moved to ${TO} and the code was deleted.${EXTRA_NOTE ? ` ${EXTRA_NOTE}` : ''}`;
  say(`\n=== APPLYING IN ONE TRANSACTION ===`);
  await sql.begin(async (tx) => {
    const one = (rows, what) => { if (rows.length !== 1) throw new Error(`${what}: ${rows.length} rows changed, planned 1 — rolled back`); };
    for (const l of plan.moveLines) {
      one(await tx`
        UPDATE scm.journal_entry_lines SET account_code = ${TO}
         WHERE id = ${l.id} AND company_id = ${l.company_id} AND account_code = ${FROM} RETURNING id`, `journal line of ${l.je_no}`);
    }
    for (const p of plan.movePvs) {
      one(await tx`
        UPDATE scm.payment_vouchers SET credit_account_code = ${TO}, updated_at = now()
         WHERE id = ${p.id} AND company_id = ${p.company_id} AND credit_account_code = ${FROM} AND status = 'CANCELLED'
        RETURNING id`, p.pv_number);
      await tx`
        INSERT INTO scm.entity_audit_log (company_id, entity_type, entity_id, entity_doc_no, action, actor_name_snapshot, field_changes, source, note)
        VALUES (${p.company_id}, 'PAYMENT_VOUCHER', ${p.id}, ${p.pv_number}, 'UPDATE', ${ACTOR},
                ${JSON.stringify([{ field: 'creditAccountCode', from: FROM, to: TO }])}::text::jsonb, 'script', ${auditNote})`;
    }
    for (const b of plan.deleteLetters) {
      one(await tx`
        DELETE FROM scm.acc_bank_letters WHERE company_id = ${b.company_id} AND account_code = ${FROM} RETURNING company_id`,
      `voucher-number letter of company ${b.company_id}`);
    }
    for (const a of plan.deleteAccounts) {
      one(await tx`
        DELETE FROM scm.accounts WHERE company_id = ${a.company_id} AND account_code = ${FROM} RETURNING company_id`,
      `chart row of company ${a.company_id}`);
      const changes = [
        { field: 'account_name', from: a.account_name, to: null },
        { field: 'account_type', from: a.account_type, to: null },
        { field: 'parent_code', from: a.parent_code, to: null },
        { field: 'is_active', from: a.is_active, to: null },
      ];
      await tx`
        INSERT INTO scm.entity_audit_log (company_id, entity_type, entity_id, entity_doc_no, action, actor_name_snapshot, field_changes, source, note)
        VALUES (${a.company_id}, 'GL_ACCOUNT', ${FROM}, ${FROM}, 'DELETE', ${ACTOR},
                ${JSON.stringify(changes)}::text::jsonb, 'script', ${auditNote})`;
    }
    const left = await homesOf(tx, FROM);
    if (left.length) throw new Error(`still held after the moves: ${left.map((h) => `${h.table}.${h.column}`).join(', ')} — rolled back`);
  });
  say(`  written: ${plan.moveLines.length} journal line(s), ${plan.movePvs.length} voucher(s), ${plan.deleteLetters.length} letter(s), ${plan.deleteAccounts.length} chart row(s)`);
  await sql.end({ timeout: 5 });

  const problems = await verify(plan);
  if (problems.length) {
    for (const p of problems) bad(p);
    process.exit(1);
  }
  note(`Done: ${FROM} is gone, its undone uses read ${TO} and still net to zero there.`);
}

/** Re-read on a connection that did not write: the moved rows' values, their
 *  net on TO, FROM's last trace, the freed parents and the audit rows' shape. */
async function verify(plan) {
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  const problems = [];
  try {
    say(`\n=== VERIFIED ON A FRESH CONNECTION ===`);
    if (plan.moveLines.length) {
      const ids = plan.moveLines.map((l) => l.id);
      const back = await check`
        SELECT id::text AS id, account_code, debit_sen::text AS dr, credit_sen::text AS cr
          FROM scm.journal_entry_lines WHERE id IN ${check(ids)}`;
      for (const l of plan.moveLines) {
        const r = back.find((x) => x.id === l.id);
        const ok = r && r.account_code === TO && Number(r.dr) === l.debit_sen && Number(r.cr) === l.credit_sen;
        say(`  ${ok ? 'ok ' : 'BAD'} ${l.je_no}: ${r ? `${r.account_code} Dr ${rm(r.dr)} Cr ${rm(r.cr)}` : 'line missing'}`);
        if (!ok) problems.push(`${l.je_no} does not read ${TO} with its planned amounts`);
      }
      const nets = await check`
        SELECT company_id, account_code, (sum(debit_sen) - sum(credit_sen))::text AS net_sen
          FROM scm.journal_entry_lines WHERE id IN ${check(ids)} GROUP BY company_id, account_code ORDER BY company_id`;
      for (const n of nets) {
        const ok = n.account_code === TO && Number(n.net_sen) === 0;
        say(`  ${ok ? 'ok ' : 'BAD'} moved lines on ${n.account_code}, company ${n.company_id}: net ${rm(n.net_sen)}`);
        if (!ok) problems.push(`the moved lines do not net to zero on ${TO} in company ${n.company_id}`);
      }
    }
    if (plan.movePvs.length) {
      const back = await check`
        SELECT id::text AS id, pv_number, credit_account_code, status
          FROM scm.payment_vouchers WHERE id IN ${check(plan.movePvs.map((p) => p.id))}`;
      for (const p of plan.movePvs) {
        const r = back.find((x) => x.id === p.id);
        const ok = r && r.credit_account_code === TO && r.status === 'CANCELLED';
        say(`  ${ok ? 'ok ' : 'BAD'} ${p.pv_number}: ${r ? `${r.credit_account_code}, ${r.status}` : 'voucher missing'}`);
        if (!ok) problems.push(`${p.pv_number} does not read ${TO}, CANCELLED`);
      }
    }
    const left = await homesOf(check, FROM);
    for (const h of left) problems.push(`${h.table}.${h.column} still holds ${FROM} (${h.n})`);
    say(`  ${left.length ? 'BAD' : 'ok '} columns still holding ${FROM}: ${left.length}`);
    for (const p of plan.leafAgain) {
      const kids = await check`SELECT account_code FROM scm.accounts WHERE parent_code = ${p.code} AND company_id = ${p.company_id}`;
      say(`  ${kids.length ? 'BAD' : 'ok '} ${p.code} company ${p.company_id}: ${kids.length ? `still a header over ${kids.map((k) => k.account_code).join(', ')}` : 'no sub-account, takes postings'}`);
      if (kids.length) problems.push(`${p.code} is still a header in company ${p.company_id}`);
    }
    const audit = await check`
      SELECT entity_type, entity_doc_no, action, jsonb_typeof(field_changes) AS shape
        FROM scm.entity_audit_log WHERE actor_name_snapshot = ${ACTOR} AND created_at > now() - interval '1 hour'
         AND entity_doc_no IN ${check([FROM, ...plan.movePvs.map((p) => p.pv_number)])}`;
    for (const r of audit) {
      say(`  ${r.shape === 'array' ? 'ok ' : 'BAD'} audit ${r.entity_type} ${r.entity_doc_no} ${r.action}: field_changes is ${r.shape}`);
      if (r.shape !== 'array') problems.push(`audit row for ${r.entity_doc_no} has field_changes of shape ${r.shape}`);
    }
    if (audit.length !== plan.movePvs.length + plan.deleteAccounts.length) {
      problems.push(`${audit.length} audit rows, expected ${plan.movePvs.length + plan.deleteAccounts.length}`);
    }
  } finally {
    await check.end({ timeout: 5 });
  }
  return problems;
}

main().catch(async (e) => {
  bad(e.message);
  try { await sql.end({ timeout: 5 }); } catch { /* already closed */ }
  process.exit(1);
});
