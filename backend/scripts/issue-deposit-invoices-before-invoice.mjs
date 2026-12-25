#!/usr/bin/env node
// issue-deposit-invoices-before-invoice.mjs — the deposit invoices the start
// day's back-fill left out because the order was already invoiced.
//
// WHY. The owner, 2026-12-22: 「我的pnl应该也是根据实际收的钱recognized as
// 当月income」 — money received is that month's income. Since the switch went
// on, every payment received before an order's invoice gets a deposit invoice,
// but the back-fill that turned it on with a past start day
// (issue-missing-deposit-invoices.mjs, and the page's button) took only orders
// with no live sales invoice. Money paid in one month on an order invoiced in
// a later month before that back-fill ran has none, so the books count it only
// at delivery: the month it came in reads low and the invoice's month high.
// Asked whether to issue them he answered 「houzs的主要确定一下就是有没有记得
// 单，那些要比较小心」, was shown that check, and said 「做」.
//
// WHAT. Each such payment gets the deposit invoice it would have had: dated
// the day the money came in, numbered in that month, posted through the app's
// postDepositInvoice (Dr AR the customer / Cr DEPOSIT_INCOME, and the
// deposit's cost where the company books one). Then the app's close-out,
// applyDepositInvoicesToInvoice, closes them at the order's FIRST live
// invoice, the one that would have closed them had they stood, with one credit
// note each, dated that invoice's day, releasing the cost. The income moves
// from the invoice's month to the month the money came in; the total does not
// change. The commission release works its months out again by itself every
// night (acc/commission-release.ts).
//
// WHICH (lib/deposit-invoices-before-invoice.mjs, selectBackfill): the
// customer's own money on the order (not AutoCount's, not money moved over,
// not a mirror row), dated on or after the company's start day, with no
// deposit invoice of any status, paid in a month BEFORE its order's first live
// invoice. Money paid in the invoice's own month is left as it is: it would
// move nothing. An order is left alone, by name, when it is no live order,
// already has an open deposit invoice, money left it (a refund, a move) on or
// before its first invoice's day, that invoice is not posted, that invoice
// cannot take the money (credit notes already on it plus the new money above
// its total: a part delivery, or AutoCount money counted again), or the money
// is more than the order holds now.
//
// HOW.
// MODE=plan (the default) reads and prints how many payments and orders it
// would do, how each month's income moves, which orders it leaves alone and
// why, and the plan's id; it writes nothing.
// MODE=apply (APPLY=1) with CONFIRM="ISSUE DEPOSIT INVOICES BEFORE INVOICE"
// and the plan's PLAN_ID: stops, writing nothing, if the selection is no
// longer the plan's. Then order by order, one after another, each in ONE
// transaction (lib/whole-or-nothing.mjs): its deposit invoices with their
// journals and their closing notes with theirs, read back before it is kept,
// or nothing of it. One the app refuses, or that breaks or reads back wrong,
// is named and nothing of it is written; the third that breaks stops the run.
// MAX_ORDERS caps one run (the first orders by number); the next run carries
// on with the rest.
// Then every order done is read back again on a FRESH connection: per
// payment, one live deposit invoice on it, for its amount, dated its day,
// numbered in its month, its journal posted and standing (Dr AR the party /
// Cr DEPOSIT_INCOME, and the cost); closed by a posted credit note on the
// order's first invoice, naming it, dated that invoice's day, for the same
// amount and party, its journal Dr DEPOSIT_INCOME / Cr AR (and the cost's
// release).
//
// RE-RUN: harmless. A payment with a deposit invoice is never selected again,
// so a second run finds only what the first did not finish, and an order that
// broke or was refused has nothing written.
//
// Env: COMPANY_ID (1 = Houzs Century, 2 = 2990), DATABASE_URL, PLAN_ID (apply),
//      MAX_ORDERS.
//   COMPANY_ID=1 npx tsx scripts/issue-deposit-invoices-before-invoice.mjs   # plan
//   COMPANY_ID=1 PLAN_ID=<from the plan> MODE=apply CONFIRM="ISSUE DEPOSIT INVOICES BEFORE INVOICE" npx tsx scripts/issue-deposit-invoices-before-invoice.mjs

import './lib/public-log-guard.mjs';
import postgres from 'postgres';
import { pgrestShim } from './lib/pgrest-shim.mjs';
import { depositInvoiceProblems } from './lib/deposit-invoice-backlog.mjs';
import { closingNoteProblems, monthMoves, planIdOf, selectBackfill } from './lib/deposit-invoices-before-invoice.mjs';
import { wholeOrNothing } from './lib/whole-or-nothing.mjs';
import { depositCostPct } from '../src/acc/deposit-cost.ts';
import { applyDepositInvoicesToInvoice, loadDepositInvoiceSettings, postDepositInvoice } from '../src/acc/deposit-invoices.ts';
import { customerPartyCode } from '../src/acc/payments.ts';
import { DEFAULT_ROLE_CODES } from '../src/acc/rules.ts';
import { companyCodeById, docMonthTag, mintMonthlyDocNo } from '../src/scm/lib/doc-no.ts';
import { docPrefixForCode } from '../src/scm/lib/companyScope.ts';
import { absorbsOrderDeposit } from '../src/scm/lib/si-order-deposit.ts';
import { SO_NOT_AN_ORDER } from '../src/scm/shared/so-deliverable-states.ts';

const MODE = String(process.env.MODE || 'plan').trim().toLowerCase();
const APPLY = MODE === 'apply' || process.env.APPLY === '1';
const PHRASE = 'ISSUE DEPOSIT INVOICES BEFORE INVOICE';
const COMPANY_ID = Number(process.env.COMPANY_ID);
const WHO = 'Claude, for the owner (2026-12-22)';
const BROKEN_STOPS_AT = 3;

const stop = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (!Number.isInteger(COMPANY_ID) || COMPANY_ID <= 0) stop('COMPANY_ID is required (1 = Houzs Century, 2 = 2990).', 2);
const confirm = (process.env.CONFIRM ?? '').trim();
if (APPLY && confirm !== PHRASE) stop(`CONFIRM must be exactly "${PHRASE}" to apply. Nothing was written.`, 2);
const PLAN_ID = (process.env.PLAN_ID ?? '').trim();
if (APPLY && !/^[0-9a-f]{12}$/.test(PLAN_ID)) stop('PLAN_ID (the id the plan printed) is required to apply. Nothing was written.', 2);
if (!process.env.DATABASE_URL) stop('DATABASE_URL is not set.', 2);
const capText = String(process.env.MAX_ORDERS ?? '').trim();
if (capText !== '' && !/^[1-9]\d*$/.test(capText)) stop('MAX_ORDERS must be a whole number above nought.', 2);
const MAX_ORDERS = capText === '' ? null : Number(capText);

/* A DATE comes back as its 'YYYY-MM-DD' text, as PostgREST hands it to the app
   (issue-missing-deposit-invoices.mjs): postgres.js would hand it a Date. */
const DATE_AS_TEXT = { dateText: { to: 1082, from: [1082], serialize: (x) => x, parse: (x) => x } };
const secs = (t0) => `${Math.round((Date.now() - t0) / 1000)}s`;
const rm = (sen) => {
  const v = Math.abs(sen) / 100;
  const [whole, cents] = v.toFixed(2).split('.');
  return `${sen < 0 ? '-' : ''}RM ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
};

/** The codes a deposit invoice and its note book to (roles, else the defaults), the cost's two only where the company books one; each a live account of the company. */
async function roleCodes(db, withCost) {
  const wanted = ['AR', 'DEPOSIT_INCOME', ...(withCost ? ['DEPOSIT_COST', 'DEPOSIT_COST_ACCRUAL'] : [])];
  const rows = await db`SELECT role, account_code FROM scm.acc_account_roles WHERE company_id = ${COMPANY_ID} AND role = ANY(${wanted}::text[])`;
  const by = new Map(rows.map((r) => [r.role, r.account_code]));
  const roles = Object.fromEntries(wanted.map((k) => [k, by.get(k) ?? DEFAULT_ROLE_CODES[k]]));
  const chart = await db`SELECT account_code FROM scm.accounts WHERE company_id = ${COMPANY_ID} AND is_active AND account_code = ANY(${Object.values(roles)}::text[])`;
  const live = new Set(chart.map((r) => r.account_code));
  const missing = [...new Set(Object.values(roles))].filter((c) => !live.has(c));
  if (missing.length > 0) throw new Error(`company ${COMPANY_ID} has no live account ${missing.join(', ')} — nothing to book on.`);
  return roles;
}

/** Everything selectBackfill reads, for the orders with money that may qualify. */
async function readSelection(db, fromDate) {
  const docRows = await db`
    SELECT DISTINCT p.so_doc_no
      FROM scm.mfg_sales_order_payments p
     WHERE p.company_id = ${COMPANY_ID} AND p.mirror_of_payment_id IS NULL AND p.amount_sen > 0
       AND lower(p.method::text) NOT IN ('imported', 'converted') AND p.paid_at >= ${fromDate}
       AND NOT EXISTS (SELECT 1 FROM scm.acc_deposit_invoices d WHERE d.company_id = ${COMPANY_ID} AND d.payment_id = p.id::text)
       AND EXISTS (SELECT 1 FROM scm.sales_invoices s WHERE s.company_id = ${COMPANY_ID} AND s.so_doc_no = p.so_doc_no
                    AND s.status::text NOT IN ('DRAFT', 'CANCELLED'))`;
  const docNos = docRows.map((r) => r.so_doc_no);
  if (docNos.length === 0) return { payments: [], orders: [], invoices: [], depositInvoices: [], notes: [], postedInvoiceIds: new Set() };
  const [payments, orders, invoices, depositInvoices] = await Promise.all([
    db`SELECT id::text AS id, so_doc_no, paid_at, amount_sen, method::text AS method, mirror_of_payment_id::text AS mirror_of_payment_id
         FROM scm.mfg_sales_order_payments WHERE company_id = ${COMPANY_ID} AND so_doc_no IN ${db(docNos)}`,
    db`SELECT doc_no, status::text AS status FROM scm.mfg_sales_orders WHERE company_id = ${COMPANY_ID} AND doc_no IN ${db(docNos)}`,
    db`SELECT id::text AS id, so_doc_no, invoice_number, invoice_date, total_sen, status::text AS status
         FROM scm.sales_invoices WHERE company_id = ${COMPANY_ID} AND so_doc_no IN ${db(docNos)}`,
    db`SELECT payment_id, so_doc_no, status, credit_note_id::text AS credit_note_id
         FROM scm.acc_deposit_invoices WHERE company_id = ${COMPANY_ID} AND so_doc_no IN ${db(docNos)}`,
  ]);
  const invoiceIds = invoices.map((s) => s.id);
  const [notes, posted] = await Promise.all([
    invoiceIds.length === 0 ? [] : db`SELECT so_doc_no, sales_invoice_id::text AS sales_invoice_id, kind, status, total_sen
         FROM scm.acc_credit_notes WHERE company_id = ${COMPANY_ID} AND sales_invoice_id::text IN ${db(invoiceIds)}`,
    db`SELECT s.id::text AS id
         FROM scm.sales_invoices s
         JOIN scm.journal_entries j ON j.company_id = s.company_id AND j.source_type = 'SI' AND j.source_doc_no = s.invoice_number
        WHERE s.company_id = ${COMPANY_ID} AND s.so_doc_no IN ${db(docNos)} AND j.posted AND NOT coalesce(j.reversed, false)`,
  ]);
  return { payments, orders, invoices, depositInvoices, notes, postedInvoiceIds: new Set(posted.map((r) => r.id)) };
}

// ── Plan ─────────────────────────────────────────────────────────────────────
const sql = postgres(process.env.DATABASE_URL, { max: 4, prepare: false, types: DATE_AS_TEXT });
const planSb = pgrestShim(sql, 'scm');
let settings, picked, roles, pct, prefix;
try {
  const st = await loadDepositInvoiceSettings(planSb, COMPANY_ID);
  if (!st.ok) throw new Error(`settings: ${st.reason}`);
  settings = st.settings;
  if (!settings.enabled || !settings.fromDate) throw new Error(`company ${COMPANY_ID}'s deposit invoices are switched off — nothing to issue. Nothing was written.`);
  const read = await readSelection(sql, settings.fromDate);
  picked = selectBackfill({ fromDate: settings.fromDate, ...read, notAnOrder: SO_NOT_AN_ORDER, absorbs: absorbsOrderDeposit });
  const cost = await depositCostPct(planSb, COMPANY_ID);
  if (!cost.ok) throw new Error(`deposit cost: ${cost.reason}`);
  pct = cost.pct;
  roles = await roleCodes(sql, pct != null);
  const code = await companyCodeById(planSb, COMPANY_ID);
  if (!code) throw new Error(`company ${COMPANY_ID} has no code to number under`);
  prefix = docPrefixForCode(code);
  if (planSb.__gaps.length > 0) throw new Error(`the shim met a method it does not implement: ${planSb.__gaps.join(' | ')}`);
} catch (e) {
  await sql.end();
  stop(String(e?.message ?? e));
}

const run = MAX_ORDERS == null ? picked.take : picked.take.slice(0, MAX_ORDERS);
const id = planIdOf(run);
const sumSen = (list) => list.reduce((t, o) => t + o.sen, 0);
const paymentsIn = (list) => list.reduce((t, o) => t + o.payments.length, 0);
console.log(`Company ${COMPANY_ID}, deposit invoices from ${settings.fromDate}: money paid in a month before its order's first invoice, with no deposit invoice.`);
console.log(`  To issue: ${paymentsIn(picked.take)} payment(s) on ${picked.take.length} order(s), ${rm(sumSen(picked.take))}.`);
if (run.length < picked.take.length) console.log(`  This run (MAX_ORDERS=${MAX_ORDERS}): ${paymentsIn(run)} payment(s) on ${run.length} order(s), ${rm(sumSen(run))}; the rest next run.`);
console.log('  Income by month for this run (in on the month the money came, off on the first invoice\'s month):');
for (const m of monthMoves(run)) console.log(`    ${m.month}: in ${rm(m.addSen)} (${m.payments} payment(s)), off ${rm(m.offSen)}, change ${rm(m.netSen)}`);
if (picked.skip.length > 0) {
  console.log(`  Left alone: ${picked.skip.length} order(s), ${picked.skip.reduce((t, s) => t + s.payments, 0)} payment(s), ${rm(sumSen(picked.skip))}:`);
  for (const s of picked.skip) console.log(`    ${s.soDocNo}: ${s.why} (${s.payments} payment(s))`);
}
console.log(`PLAN_ID ${id}`);

if (run.length === 0) {
  await sql.end();
  console.log('Nothing to do.');
  process.exit(0);
}
if (!APPLY) {
  await sql.end();
  console.log(`\nPLAN only — nothing was written. To do it: MODE=apply, CONFIRM="${PHRASE}", PLAN_ID=${id}${MAX_ORDERS == null ? '' : `, MAX_ORDERS=${MAX_ORDERS}`}.`);
  process.exit(0);
}
if (PLAN_ID !== id) {
  await sql.end();
  stop(`PLAN_ID ${PLAN_ID} is not this plan (${id}): the selection moved since it was read. Plan again. Nothing was written.`, 2);
}

// ── Apply ────────────────────────────────────────────────────────────────────
/** What these orders' deposit invoices and closing notes look like in the database, against what they must. */
async function readBack(db, orders) {
  const wanted = orders.flatMap((o) => o.payments.map((p) => ({ p, o })));
  const ids = wanted.map(({ p }) => p.id);
  const invoices = await db`
    SELECT id::text AS id, payment_id, payment_source, so_doc_no, amount_sen, cost_sen, invoice_date, di_number, status, je_no, party_code,
           credit_note_id::text AS credit_note_id
      FROM scm.acc_deposit_invoices
     WHERE company_id = ${COMPANY_ID} AND payment_source = 'SOPAY' AND payment_id IN ${db(ids)}`;
  const noteIds = [...new Set(invoices.map((d) => d.credit_note_id).filter(Boolean))];
  const notes = noteIds.length === 0 ? [] : await db`
    SELECT id::text AS id, note_number, kind, status, source_doc_no, sales_invoice_id::text AS sales_invoice_id, so_doc_no, note_date, total_sen, party_code, je_no
      FROM scm.acc_credit_notes
     WHERE company_id = ${COMPANY_ID} AND id::text IN ${db(noteIds)}`;
  const jeNos = [...new Set([...invoices.map((d) => d.je_no), ...notes.map((n) => n.je_no)].filter(Boolean))];
  const entries = jeNos.length === 0 ? [] : await db`
    SELECT id::text AS id, je_no, posted, reversed, source_type, source_doc_no, entry_date
      FROM scm.journal_entries
     WHERE company_id = ${COMPANY_ID} AND je_no IN ${db(jeNos)}`;
  const lines = jeNos.length === 0 ? [] : await db`
    SELECT l.journal_entry_id::text AS journal_entry_id, l.account_code, l.debit_sen, l.credit_sen, l.party_code
      FROM scm.journal_entry_lines l JOIN scm.journal_entries j ON j.id = l.journal_entry_id
     WHERE j.company_id = ${COMPANY_ID} AND j.je_no IN ${db(jeNos)}`;
  return wanted.flatMap(({ p, o }) => {
    const bad = depositInvoiceProblems({ payment: p, invoices, entries, lines, roles, pct });
    if (bad.length > 0) return bad;
    const di = invoices.find((d) => String(d.payment_id) === p.id && d.status !== 'CANCELLED');
    const note = notes.find((n) => n.id === di.credit_note_id) ?? null;
    return closingNoteProblems({ payment: p, invoice: o.invoice, di, note, entries, lines, roles });
  });
}

const t0 = Date.now();
const attempt = wholeOrNothing(sql);
const done = [];
const refused = [];
const broken = [];

/** One order: its deposit invoices, then the close-out at its first invoice, all of it or none. */
async function issueOrder(o) {
  const r = await attempt(async (sb, tx) => {
    const { data: order, error: oErr } = await sb.from('mfg_sales_orders')
      .select('debtor_name, customer_id, debtor_code, status').eq('company_id', COMPANY_ID).eq('doc_no', o.soDocNo).maybeSingle();
    if (oErr) throw new Error(`order: ${oErr.message}`);
    if (!order) return { refused: 'the order does not read back' };
    if (SO_NOT_AN_ORDER.has(String(order.status ?? '').toUpperCase())) return { refused: `no longer a live order (${order.status})` };
    const partyCode = customerPartyCode(order.debtor_code, order.customer_id);
    const partyName = order.debtor_name ?? null;
    const issued = [];
    for (const p of o.payments) {
      const { data: have, error: hErr } = await sb.from('acc_deposit_invoices')
        .select('di_number').eq('company_id', COMPANY_ID).eq('payment_source', 'SOPAY').eq('payment_id', p.id);
      if (hErr) throw new Error(`payment ${p.id}: ${hErr.message}`);
      if ((have ?? []).length > 0) return { refused: `payment ${p.id} has deposit invoice ${have.map((h) => h.di_number).join(', ')} by now` };
      const diNumber = await mintMonthlyDocNo(sb, 'acc_deposit_invoices', 'di_number', `${prefix}DI-${docMonthTag(p.day)}`);
      const { data: row, error: insErr } = await sb.from('acc_deposit_invoices').insert({
        company_id: COMPANY_ID,
        di_number: diNumber,
        payment_source: 'SOPAY',
        payment_id: p.id,
        so_doc_no: o.soDocNo,
        party_code: partyCode,
        party_name: partyName,
        invoice_date: p.day,
        amount_sen: p.amount_sen,
        method: p.method,
        status: 'ISSUED',
        je_no: null,
        created_by: WHO,
      }).select('id, di_number').single();
      if (insErr || !row) throw new Error(`payment ${p.id}: ${insErr?.message ?? 'the insert returned nothing'}`);
      const posted = await postDepositInvoice(sb, {
        id: String(row.id), companyId: COMPANY_ID, diNumber, soDocNo: o.soDocNo, partyCode, partyName, amountSen: p.amount_sen, invoiceDate: p.day,
      });
      if (!posted.ok) return { refused: `${diNumber} does not post: ${posted.reason}` };
      issued.push(diNumber);
    }
    const closed = await applyDepositInvoicesToInvoice(sb, {
      companyId: COMPANY_ID, siId: o.invoice.id, siNumber: o.invoice.number, soDocNo: o.soDocNo, invoiceDate: o.invoice.day, actor: WHO,
    });
    if (!closed.ok) return { refused: `close-out at ${o.invoice.number}: ${closed.reason}` };
    if (closed.skipped.length > 0) return { refused: `close-out at ${o.invoice.number} skipped ${closed.skipped.map((s) => `${s.diNumber} (${s.why})`).join(', ')}` };
    const closedNos = closed.applied.map((a) => a.diNumber).sort();
    if (closedNos.join() !== [...issued].sort().join()) return { refused: `close-out at ${o.invoice.number} closed ${closedNos.join(', ') || 'nothing'}, not ${issued.join(', ')}` };
    const unposted = closed.applied.filter((a) => !a.jeNo);
    if (unposted.length > 0) return { refused: `closing note ${unposted.map((a) => a.noteNumber).join(', ')} does not post` };
    const wrong = await readBack(tx, [o]);
    if (wrong.length > 0) throw new Error(`it reads back wrong: ${wrong.join('; ')}`);
    return { done: o };
  });
  return r;
}

for (const o of run) {
  if (broken.length >= BROKEN_STOPS_AT) break;
  try {
    const r = await issueOrder(o);
    if (r.done) done.push(r.done);
    else refused.push(`${o.soDocNo}: ${r.refused ?? r.left}`);
  } catch (e) {
    broken.push(`${o.soDocNo}: ${String(e?.message ?? e)}`);
  }
}
await sql.end();

const untouched = run.length - done.length - refused.length - broken.length;
console.log(`\nDone: ${done.length} order(s), ${paymentsIn(done)} deposit invoice(s) and closing note(s); refused: ${refused.length}; broke: ${broken.length}; not started: ${untouched}; ${secs(t0)}. Nothing is written for any but the done.`);
for (const r of refused) console.log(`  REFUSED ${r}`);
if (broken.length >= BROKEN_STOPS_AT) console.log(`  STOPPED: ${broken.length} broke on the way.`);
for (const b of broken) console.log(`  BROKEN ${b}`);

// ── Verify, on a FRESH connection ────────────────────────────────────────────
const check = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, types: DATE_AS_TEXT });
const problems = [];
try {
  for (let i = 0; i < done.length; i += 100) problems.push(...await readBack(check, done.slice(i, i + 100)));
} finally {
  await check.end();
}
if (problems.length > 0) stop(`VERIFY FAILED after the run:\n  ${problems.join('\n  ')}`);
console.log(`Verified on a fresh connection: ${paymentsIn(done)} deposit invoice(s) on ${done.length} order(s), each the one live invoice on its payment, posted on the payment's day, and closed by a posted note on its order's first invoice, dated that invoice's day.`);
const left = picked.take.length - run.length;
if (left > 0) console.log(`${left} order(s) left for the next run: plan again with the same MAX_ORDERS.`);
if (refused.length > 0 || broken.length > 0) process.exit(1);
