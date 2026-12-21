#!/usr/bin/env node
/* A confirmed merchant report line that lost its payment link: put the link back.

   WHY. Confirming a card line on Merchant Recon books its fee and keeps the
   line's link to the payment it settled (acc/settlement.ts). Unmatched reads
   only that link (acc/unmatched-payments.ts), so a confirmed line without it
   leaves its paid payment listed as not on a merchant report, and the matcher
   may offer that payment to another report line. Owner 2026-12-11 (你来接回去):
   put the one link back. The fee entry already stands; nothing is posted or
   reversed.

   WHAT IS REFUSED: lib/settlement-relink.mjs. The line must be confirmed and
   MATCHED, hold no link and name a live fee entry; the payment must be a card
   payment of the same company, amount, merchant and approval code as the line,
   on an order that is not cancelled, linked to no other line, not taken in by
   a bank movement and not marked as another company's money.

   MODE=plan (default) prints the checks and writes nothing. MODE=apply needs
   CONFIRM="I HAVE REVIEWED THE DRY-RUN" and writes the link in one transaction
   that locks the line and decides again from what it reads there. Then a fresh
   connection reads the line and the payment back and checks the link's values.

   OUTPUT is public in Actions: ids, the order number and yes / no. No amounts,
   no card reference.

   Env: COMPANY, LINE_ID (the report line's id), PAYMENT_ID (the order payment's id).

   RE-RUN: inert. Once the line holds the link the plan stops at "already
   linked"; a failed apply rolled back, so a re-run plans from the same state. */
import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { planSettlementRelink, relinkShapeProblems } from './lib/settlement-relink.mjs';

const DSN = process.env.DATABASE_URL;
if (!DSN) { console.error('need DATABASE_URL'); process.exit(2); }
const COMPANY = Number(process.env.COMPANY);
const LINE_ID = Number(process.env.LINE_ID);
const PAYMENT_ID = String(process.env.PAYMENT_ID ?? '').trim().toLowerCase();
const APPLY = (process.env.MODE || 'plan').toLowerCase() === 'apply';
const CONFIRM_PHRASE = 'I HAVE REVIEWED THE DRY-RUN';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const say = (m) => console.log(m);
const note = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);
const bad = (m) => console.log(process.env.GITHUB_ACTIONS ? `::error::${m}` : `ERROR ${m}`);

if (APPLY && process.env.CONFIRM !== CONFIRM_PHRASE) {
  bad(`MODE=apply requires CONFIRM="${CONFIRM_PHRASE}"`);
  process.exit(2);
}
if (!Number.isInteger(COMPANY) || COMPANY <= 0 || !Number.isInteger(LINE_ID) || LINE_ID <= 0 || !UUID_RE.test(PAYMENT_ID)) {
  bad('COMPANY and LINE_ID must be positive whole numbers and PAYMENT_ID a payment id.');
  process.exit(2);
}

const sql = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
const yes = (b) => (b ? 'yes' : 'no');

async function readState(db, lock) {
  const [line] = await db`
    SELECT id::int AS id, company_id::int AS company_id, batch_id::int AS batch_id, line_no, acquirer_code,
           txn_date::text AS txn_date, ref, gross_sen::text AS gross_sen, bucket, confirmed_at::text AS confirmed_at,
           posted_je_no, channel, sold_by_company_id::text AS sold_by_company_id, sold_by_account_code
      FROM scm.acc_settlement_rows
     WHERE id = ${LINE_ID} AND company_id = ${COMPANY}
     ${lock ? db`FOR UPDATE` : db``}`;
  const [payment] = await db`
    SELECT id::text AS id, company_id::int AS company_id, so_doc_no, amount_sen::text AS amount_sen, method,
           merchant_provider, approval_code
      FROM scm.mfg_sales_order_payments
     WHERE id::text = ${PAYMENT_ID} AND company_id = ${COMPANY}`;
  const [order] = payment ? await db`
    SELECT doc_no, status::text AS status FROM scm.mfg_sales_orders
     WHERE doc_no = ${payment.so_doc_no} AND company_id = ${COMPANY}` : [];
  const [journal] = line?.posted_je_no ? await db`
    SELECT je_no, posted, reversed FROM scm.journal_entries
     WHERE je_no = ${line.posted_je_no} AND company_id = ${COMPANY}` : [];
  const lineLinks = await db`
    SELECT settlement_row_id::int AS settlement_row_id, payment_source, payment_id
      FROM scm.acc_settlement_matches WHERE settlement_row_id = ${LINE_ID} AND company_id = ${COMPANY}`;
  const paymentLinks = await db`
    SELECT settlement_row_id::int AS settlement_row_id
      FROM scm.acc_settlement_matches WHERE payment_source = 'SOPAY' AND payment_id = ${PAYMENT_ID} AND company_id = ${COMPANY}`;
  const [bank] = await db`
    SELECT count(*)::int AS n FROM scm.acc_bank_card_settlements
     WHERE payment_source = 'SOPAY' AND payment_id = ${PAYMENT_ID} AND company_id = ${COMPANY}`;
  const [elsewhere] = await db`
    SELECT count(*)::int AS n FROM scm.acc_money_at_company
     WHERE payment_source = 'SOPAY' AND payment_id = ${PAYMENT_ID} AND company_id = ${COMPANY}`;
  return {
    line: line ? { ...line, sold_by_company_id: line.sold_by_company_id ?? null } : null,
    payment: payment ?? null, order: order ?? null, journal: journal ?? null,
    lineLinks, paymentLinks, bankTaken: bank.n > 0, atCompany: elsewhere.n > 0,
  };
}

function printState(s) {
  const { line, payment, order, journal } = s;
  say('\n=== the report line ===');
  if (line) {
    say(`  line ${line.id} (report ${line.batch_id}, line ${line.line_no}) ${line.acquirer_code} ${line.txn_date}: ${line.bucket}, confirmed ${yes(line.confirmed_at)}, links held ${s.lineLinks.length}`);
    say(`  fee entry ${line.posted_je_no ?? '(none)'}: ${journal ? `posted ${yes(journal.posted)}, reversed ${yes(journal.reversed)}` : 'not found'}`);
  }
  say('\n=== the payment ===');
  if (payment) {
    say(`  ${payment.id} on ${payment.so_doc_no} (${order ? order.status : 'order not found'}): ${payment.method}, tagged ${payment.merchant_provider ?? '(none)'}, linked to ${s.paymentLinks.length} line(s)`);
    if (line) {
      say(`  same amount as the line: ${yes(Number(payment.amount_sen) === Number(line.gross_sen))}`);
      say(`  line reference equals the approval code: ${yes(String(line.ref ?? '').trim() !== '' && String(line.ref).trim() === String(payment.approval_code ?? '').trim())}`);
    }
    say(`  taken in by a bank movement: ${yes(s.bankTaken)}; marked as another company's money: ${yes(s.atCompany)}`);
  }
}

async function main() {
  note(`mode=${APPLY ? 'APPLY' : 'PLAN (writes nothing)'} company=${COMPANY} line=${LINE_ID} payment=${PAYMENT_ID}`);
  const state = await readState(sql, false);
  printState(state);
  const plan = planSettlementRelink(state);
  if (plan.nothing) { note('Already linked: nothing to do.'); await sql.end({ timeout: 5 }); return; }
  if (plan.refusals.length) {
    for (const r of plan.refusals) bad(`REFUSED: ${r}`);
    await sql.end({ timeout: 5 });
    process.exit(1);
  }
  if (!APPLY) {
    note(`PLAN ONLY: nothing written. Line ${LINE_ID} would be linked to the payment on ${plan.link.doc_no}.`);
    await sql.end({ timeout: 5 });
    return;
  }

  say('\n=== APPLYING IN ONE TRANSACTION ===');
  await sql.begin(async (tx) => {
    const again = planSettlementRelink(await readState(tx, true));
    if (again.nothing || again.refusals.length || !again.link) {
      throw new Error(`the line changed since the plan (${again.nothing ? 'already linked' : again.refusals.join('; ')}) — rolled back`);
    }
    const l = again.link;
    const wrote = await tx`
      INSERT INTO scm.acc_settlement_matches (settlement_row_id, company_id, payment_source, payment_id, doc_no, amount_sen)
      VALUES (${l.settlement_row_id}, ${l.company_id}, ${l.payment_source}, ${l.payment_id}, ${l.doc_no}, ${l.amount_sen})
      RETURNING id`;
    if (wrote.length !== 1) throw new Error(`${wrote.length} links written, planned 1 — rolled back`);
  });
  await sql.end({ timeout: 5 });

  const problems = await verify(plan.link, state.line.posted_je_no);
  if (problems.length) {
    for (const p of problems) bad(p);
    process.exit(1);
  }
  note(`Done: line ${LINE_ID} is linked to the payment on ${plan.link.doc_no} again, still confirmed on its fee entry.`);
}

/** Re-read on a connection that did not write: the line's link and its values,
 *  the payment's links, and the line still confirmed on the same fee entry. */
async function verify(link, jeNoBefore) {
  const check = postgres(DSN, { ssl: 'require', prepare: false, max: 1 });
  try {
    say('\n=== VERIFIED ON A FRESH CONNECTION ===');
    const [line] = await check`
      SELECT confirmed_at::text AS confirmed_at, posted_je_no FROM scm.acc_settlement_rows
       WHERE id = ${LINE_ID} AND company_id = ${COMPANY}`;
    const lineLinks = await check`
      SELECT company_id::int AS company_id, payment_source, payment_id, doc_no, amount_sen::text AS amount_sen
        FROM scm.acc_settlement_matches WHERE settlement_row_id = ${LINE_ID} AND company_id = ${COMPANY}`;
    const paymentLinks = await check`
      SELECT settlement_row_id::int AS settlement_row_id FROM scm.acc_settlement_matches
       WHERE payment_source = 'SOPAY' AND payment_id = ${PAYMENT_ID} AND company_id = ${COMPANY}`;
    const problems = relinkShapeProblems(link, { line: line ?? null, jeNoBefore, lineLinks, paymentLinks });
    say(`  ${problems.length ? 'BAD' : 'ok '} line ${LINE_ID}: ${lineLinks.length} link(s), confirmed ${yes(line?.confirmed_at)}, fee entry ${line?.posted_je_no ?? '(none)'}`);
    say(`  ${problems.length ? 'BAD' : 'ok '} payment ${PAYMENT_ID}: linked to line(s) ${paymentLinks.map((p) => p.settlement_row_id).join(', ') || 'none'}`);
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
