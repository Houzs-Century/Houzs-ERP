// month-correction-steps.mjs — the four steps of correct-sales-and-purchase-months.mjs:
// what each reads from the database, does through the app's own functions, and
// reads back. The rules themselves are pure, in month-corrections.mjs. Driven on
// a real Postgres by tests-pg/monthCorrections.pg.test.ts.
//
// Every step has three parts:
//   read(ctx)          -> { items, left, oneByOne }: what it would do, what it leaves and why, and whether two
//                         items may not run side by side (a customer's credit is spent on the first invoice that asks)
//   run(ctx, item)     -> { done } | { left } | { refused }: refused = the app said no; a throw = it broke on the way.
//                         Runs inside the caller's transaction, on ctx.sb alone: only what is done is kept
//   verify(ctx, done)  -> problems as text, read on ctx.sql: the item's own transaction, then a fresh connection
// ctx: { sql, sb, companyId, who, today, books: { booksStart, openingDate, from }, roles }

import { AUTOCOUNT_DEPOSIT_REF, releaseAutoCountDepositFromInvoice } from '../../src/acc/autocount-deposits.ts';
import { releaseDepositInvoicesFromInvoice } from '../../src/acc/deposit-invoices.ts';
import { takeFromDepositInvoices } from '../../src/acc/deposit-refunds.ts';
import { autoFinalInvoiceForOrder, deliveredUninvoiced } from '../../src/scm/lib/auto-final-invoice.ts';
import { compactChanges, fieldChange, recordEntityAudit } from '../../src/scm/lib/entity-audit.ts';
import { storeBlankPiLineGroups } from '../../src/scm/lib/pi-line-groups.ts';
import { postSiRevenue, reverseSiRevenue } from '../../src/scm/lib/post-si-revenue.ts';
import { resyncPiAccounting } from '../../src/scm/routes/accounting.ts';
import {
  AUDIT_TAG, billProblems, billsToBook, dayOf, groupBy, halfDone, invoiceProblems, invoicesToMove, monthOf, movedMoney, movedMoneyProblems,
} from './month-corrections.mjs';

/** The four steps, in the order they are run. */
export const STEPS = {
  'moved-money': {
    what: 'credit note(s) for money that left an order while its deposit invoice was left standing',
    read: readMovedMoney, run: takeMovedMoney,
    verify: async (ctx, done) => {
      const read = await ordersRead(ctx, [...new Set(done.map((d) => d.doc))]);
      return done.flatMap((d) => movedMoneyProblems(d, read));
    },
  },
  'sales-invoices': {
    what: 'sales invoice(s) for orders delivered without one', read: readSalesInvoices, run: raiseSalesInvoice, verify: verifyInvoices,
  },
  'invoice-dates': {
    what: 'sales invoice(s) to date the day the goods they charge for were delivered', read: readInvoiceDates, run: moveInvoice, verify: verifyInvoices,
  },
  'purchase-invoices': {
    what: 'purchase invoice(s) the ledger does not follow', read: readBills, run: bookBill, verify: verifyBills,
  },
};

const AUTO_INVOICE_NOTE = 'Auto: final invoice at delivery of %';
const WORD = "on the owner's word 2026-12-21 (「一起修」)";

async function trail(sb, row) {
  const r = await recordEntityAudit(sb, { action: 'UPDATE', source: 'script', ...row });
  if (!r.recorded) throw new Error(`changed, but its history row was not written: ${r.reason ?? ''}`);
}

/** An order's AutoCount money by the rule: its imported payments dated on or before the books' opening day. */
const autoCountRule = (sql, companyId, openingDate, soDocNo) => (openingDate == null ? sql`0::bigint` : sql`
  COALESCE((SELECT SUM(p.amount_sen) FROM scm.mfg_sales_order_payments p
             WHERE p.company_id = ${companyId} AND p.so_doc_no = ${soDocNo} AND p.method = 'imported'
               AND p.amount_sen > 0 AND p.paid_at <= ${openingDate}::date), 0)::bigint`);

async function notesEntriesLines(sql, companyId, notes, more) {
  const nos = [...new Set([...notes.map((n) => n.note_number), ...more])];
  const entries = nos.length === 0 ? [] : await sql`
    SELECT id::text AS id, je_no, source_type, source_doc_no, posted, reversed, entry_date, total_debit_sen, reversed_by_je::text AS reversed_by_je
      FROM scm.journal_entries
     WHERE company_id = ${companyId} AND source_doc_no IN ${sql(nos)} AND source_type IN ('CN', 'SI', 'PI', 'PI_REVERSAL')`;
  const ids = entries.filter((e) => e.posted === true && e.reversed !== true).map((e) => e.id);
  const lines = ids.length === 0 ? [] : await sql`
    SELECT journal_entry_id::text AS journal_entry_id, account_code, debit_sen, credit_sen
      FROM scm.journal_entry_lines WHERE company_id = ${companyId} AND journal_entry_id::text IN ${sql(ids)}`;
  return { entries, lines };
}

/** Everything the read-backs of the money side look at, for these orders: their sales invoices, live deposit invoices, notes, and those papers' entries. */
async function ordersRead({ sql, companyId, roles }, orders) {
  const invoices = await sql`
    SELECT id::text AS id, invoice_number, so_doc_no, invoice_date, total_sen, status::text AS status
      FROM scm.sales_invoices WHERE company_id = ${companyId} AND so_doc_no IN ${sql(orders)}`;
  const deposits = await sql`
    SELECT di_number, so_doc_no, invoice_date, amount_sen, cost_sen, credit_note_id::text AS credit_note_id
      FROM scm.acc_deposit_invoices WHERE company_id = ${companyId} AND so_doc_no IN ${sql(orders)} AND status <> 'CANCELLED'`;
  const notes = await sql`
    SELECT id::text AS id, kind, note_number, source_doc_no, so_doc_no, sales_invoice_id::text AS sales_invoice_id, note_date, total_sen, status,
           refund_pv_id::text AS refund_pv_id, converted_payment_id::text AS converted_payment_id
      FROM scm.acc_credit_notes WHERE company_id = ${companyId} AND so_doc_no IN ${sql(orders)}`;
  const books = await notesEntriesLines(sql, companyId, notes, invoices.map((i) => i.invoice_number));
  return { invoices, deposits, notes, ...books, roles, autoCountRef: AUTOCOUNT_DEPOSIT_REF };
}

async function readMovedMoney({ sql, companyId }) {
  const takers = await sql`
    WITH open_orders AS (
      SELECT DISTINCT so_doc_no FROM scm.acc_deposit_invoices
       WHERE company_id = ${companyId} AND status <> 'CANCELLED' AND credit_note_id IS NULL),
    left_them AS (
      SELECT 'convert' AS kind, p.id::text AS payment_id, NULL::text AS pv_id, p.converted_from_so_doc_no AS doc, p.so_doc_no AS "to", p.amount_sen::bigint AS amount_sen,
             COALESCE((SELECT MIN(d.invoice_date) FROM scm.acc_deposit_invoices d
                        WHERE d.company_id = p.company_id AND d.payment_id = p.id::text AND d.status <> 'CANCELLED'),
                      (p.created_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date) AS day,
             COALESCE((SELECT SUM(n.total_sen) FROM scm.acc_credit_notes n
                        WHERE n.company_id = p.company_id AND n.converted_payment_id = p.id AND n.status = 'POSTED'), 0)::bigint AS noted_sen,
             FALSE AS cancelled
        FROM scm.mfg_sales_order_payments p JOIN open_orders o ON o.so_doc_no = p.converted_from_so_doc_no
       WHERE p.company_id = ${companyId} AND p.method = 'converted' AND p.amount_sen > 0
      UNION ALL
      SELECT 'refund', p.id::text, v.id::text, p.so_doc_no, v.pv_number, (-p.amount_sen)::bigint, v.voucher_date,
             COALESCE((SELECT SUM(n.total_sen) FROM scm.acc_credit_notes n
                        WHERE n.company_id = p.company_id AND n.refund_pv_id = p.refund_pv_id AND n.status = 'POSTED'), 0)::bigint,
             v.status::text = 'CANCELLED'
        FROM scm.mfg_sales_order_payments p JOIN open_orders o ON o.so_doc_no = p.so_doc_no
        JOIN scm.payment_vouchers v ON v.id = p.refund_pv_id AND v.company_id = p.company_id
       WHERE p.company_id = ${companyId} AND p.amount_sen < 0)
    SELECT * FROM left_them WHERE noted_sen < amount_sen`;
  if (takers.length === 0) return { items: [], left: [] };
  const orders = [...new Set(takers.map((t) => t.doc))];
  const deposits = await sql`
    SELECT d.di_number, d.so_doc_no, d.payment_id::text AS payment_id, d.invoice_date, d.amount_sen::bigint AS amount_sen,
           COALESCE((SELECT SUM(n.total_sen) FROM scm.acc_credit_notes n
                      WHERE n.company_id = d.company_id AND n.kind = 'CN' AND n.source_doc_no = d.di_number AND n.status <> 'CANCELLED'), 0)::bigint AS taken_sen
      FROM scm.acc_deposit_invoices d
     WHERE d.company_id = ${companyId} AND d.so_doc_no IN ${sql(orders)} AND d.status <> 'CANCELLED'`;
  const payments = await sql`
    SELECT id::text AS id, so_doc_no, method, amount_sen FROM scm.mfg_sales_order_payments
     WHERE company_id = ${companyId} AND so_doc_no IN ${sql(orders)}`;
  return movedMoney({
    takers: takers.map((t) => ({
      kind: t.kind, paymentId: t.payment_id, pvId: t.pv_id, doc: t.doc, to: t.to, amountSen: Number(t.amount_sen), notedSen: Number(t.noted_sen), day: dayOf(t.day), cancelled: t.cancelled === true,
    })),
    deposits, payments,
  });
}

async function takeMovedMoney({ sb, companyId, who }, i) {
  const r = await takeFromDepositInvoices(sb, {
    companyId, noteDate: i.day, soDocNo: i.doc, amountSen: i.amountSen, actor: who,
    taker: i.kind === 'refund' ? { kind: 'refund', pvId: i.pvId, pvNumber: i.to } : { kind: 'convert', paymentId: i.paymentId, toDocNo: i.to },
  });
  if (!r.ok) throw new Error(r.reason);
  if (r.uncoveredSen > 0) throw new Error('its deposit invoices did not cover the whole amount');
  return { done: i };
}

const LIVE_INVOICES = (sql, companyId, books) => sql`
  SELECT s.id, s.company_id, s.invoice_number, s.so_doc_no, s.invoice_date, s.total_sen,
         EXISTS (SELECT 1 FROM scm.entity_audit_log a WHERE a.company_id = s.company_id AND a.entity_type = 'SALES_INVOICE'
                  AND a.entity_id = s.id::text AND a.note LIKE ${`${AUDIT_TAG}:%`}) AS tagged,
         COALESCE((SELECT SUM(n.total_sen) FROM scm.acc_credit_notes n
                    WHERE n.company_id = s.company_id AND n.kind = 'CN' AND n.so_doc_no = s.so_doc_no
                      AND n.source_doc_no = ${AUTOCOUNT_DEPOSIT_REF} AND n.status <> 'CANCELLED'), 0)::bigint AS ac_note_sen,
         ${autoCountRule(sql, companyId, books.openingDate, sql`s.so_doc_no`)} AS ac_rule_sen
    FROM scm.sales_invoices s
   WHERE s.company_id = ${companyId} AND s.so_doc_no IS NOT NULL AND s.status::text NOT IN ('DRAFT', 'CANCELLED') AND s.total_sen > 0
     AND NOT COALESCE(s.migrated_no_stock, FALSE) AND s.invoice_date >= ${books.from}::date`;

async function readHalfDone({ sql, companyId, books }) {
  const rows = await sql`
    WITH si AS (${LIVE_INVOICES(sql, companyId, books)})
    SELECT si.*,
           (SELECT COUNT(*) FROM scm.journal_entries e WHERE e.company_id = si.company_id AND e.source_type = 'SI'
                AND e.source_doc_no = si.invoice_number AND e.posted AND NOT COALESCE(e.reversed, FALSE))::int AS entries,
           (SELECT COUNT(*) FROM scm.acc_deposit_invoices d WHERE d.company_id = si.company_id AND d.so_doc_no = si.so_doc_no
                AND d.status <> 'CANCELLED' AND d.credit_note_id IS NULL)::int AS open_deposits
      FROM si`;
  return halfDone(rows);
}

async function finishInvoice({ sb }, i) {
  const r = await postSiRevenue(sb, i.siNo);
  return r.ok ? { done: { siNo: i.siNo, soDocNo: i.soDocNo, day: i.day, totalSen: i.totalSen } } : { refused: `${r.status}${r.reason ? `: ${r.reason}` : ''}` };
}

const LEFT_TO_PERSON = {
  invoice_drafted: 'an invoice of it is still a draft',
  invoice_cancelled: 'a person cancelled its invoice',
  delivery_price_differs_from_order: 'its deliveries charge another amount than the order',
  delivery_not_marked: 'a delivery of it was never marked delivered',
};

async function readSalesInvoices(ctx) {
  const backlog = await deliveredUninvoiced(ctx.sb, ctx.companyId);
  if (!backlog.ok) throw new Error(backlog.reason);
  const [credit] = await ctx.sql`
    SELECT debtor_code FROM scm.customer_credits WHERE company_id = ${ctx.companyId} GROUP BY debtor_code HAVING SUM(amount_sen) > 0 LIMIT 1`;
  const items = await readHalfDone(ctx);
  const left = [];
  for (const o of backlog.orders) {
    if (o.leftToPerson) left.push({ doc: o.docNo, why: LEFT_TO_PERSON[o.leftToPerson] });
    else if (!o.deliveredOn) left.push({ doc: o.docNo, why: 'its deliveries carry no day' });
    else {
      items.push({
        kind: 'invoice', key: `invoice|${o.docNo}|${o.deliveredOn}|${o.deliveredSen}`, doc: o.docNo, lane: o.docNo, month: monthOf(o.deliveredOn),
        soDocNo: o.docNo, day: o.deliveredOn, totalSen: o.deliveredSen, text: `${o.docNo}, delivered ${o.deliveredOn}`,
      });
    }
  }
  return { items, left, oneByOne: credit != null };
}

async function raiseSalesInvoice(ctx, i) {
  if (i.kind === 'post') return finishInvoice(ctx, i);
  const r = await autoFinalInvoiceForOrder(ctx.sb, { docNo: i.soDocNo, companyId: ctx.companyId, actorId: null });
  if (!r.ok) return { refused: `${r.status}: ${r.body?.message ?? r.reason}` };
  if (r.status !== 'invoiced') return { left: r.status };
  if (r.revenue !== 'posted' && !(r.revenue === 'zero_total' && i.totalSen === 0)) return { refused: `its revenue does not post: ${r.revenue}` };
  return { done: { siNo: r.invoiceNumber, soDocNo: i.soDocNo, day: i.day, totalSen: i.totalSen } };
}

async function readInvoiceDates(ctx) {
  const { sql, companyId, books, today } = ctx;
  const rows = await sql`
    WITH si AS (${LIVE_INVOICES(sql, companyId, books)}),
    billed AS (
      SELECT i.sales_invoice_id, l.delivery_order_id, BOOL_OR(i.line_total_sen > 0) AS charged
        FROM scm.sales_invoice_items i JOIN scm.delivery_order_items l ON l.id = i.do_item_id JOIN si ON si.id = i.sales_invoice_id
       GROUP BY 1, 2)
    SELECT si.*, billed.charged, d.do_date, d.customer_delivery_date, d.delivered_at, d.customer_delivered_date,
           (SELECT COUNT(*) FROM scm.sales_invoices o WHERE o.company_id = si.company_id AND o.so_doc_no = si.so_doc_no AND o.id <> si.id
                AND o.status::text NOT IN ('DRAFT', 'CANCELLED') AND o.total_sen > 0)::int AS other_live
      FROM si JOIN billed ON billed.sales_invoice_id = si.id JOIN scm.delivery_orders d ON d.id = billed.delivery_order_id
     WHERE EXISTS (SELECT 1 FROM scm.entity_audit_log a WHERE a.company_id = si.company_id AND a.entity_type = 'SALES_INVOICE'
                    AND a.entity_id = si.id::text AND a.action = 'CREATE' AND a.note LIKE ${AUTO_INVOICE_NOTE})`;
  const { items, left } = invoicesToMove(rows, { today, booksStart: books.booksStart });
  return { items: [...await readHalfDone(ctx), ...items], left };
}

async function moveInvoice(ctx, i) {
  if (i.kind === 'post') return finishInvoice(ctx, i);
  const { sb, companyId, who } = ctx;
  const must = (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.status ? `${r.status}: ` : ''}${r.reason ?? ''}`); };
  const { data: si, error } = await sb.from('sales_invoices').select('id, invoice_date, status, total_sen')
    .eq('company_id', companyId).eq('invoice_number', i.doc).maybeSingle();
  if (error) return { refused: `read: ${error.message}` };
  if (!si || dayOf(si.invoice_date) !== i.from || Number(si.total_sen) !== i.totalSen || ['DRAFT', 'CANCELLED'].includes(String(si.status))) {
    return { left: 'it changed since the plan' };
  }
  must(await reverseSiRevenue(sb, i.doc), 'its entry was not reversed');
  must(await releaseDepositInvoicesFromInvoice(sb, { companyId, siId: si.id, actor: who }), 'its deposit notes were not taken back');
  must(await releaseAutoCountDepositFromInvoice(sb, { companyId, siId: si.id, actor: who }), 'its AutoCount deposit note was not taken back');
  const { data: moved, error: upErr } = await sb.from('sales_invoices').update({ invoice_date: i.to, updated_at: new Date().toISOString() })
    .eq('company_id', companyId).eq('id', si.id).eq('invoice_date', i.from).select('id').maybeSingle();
  if (upErr || !moved) throw new Error(`its date was not changed: ${upErr?.message ?? 'it changed meanwhile'}`);
  await trail(sb, {
    entityType: 'SALES_INVOICE', entityId: String(si.id), entityDocNo: i.doc, actor: { name: who }, companyId,
    statusSnapshot: String(si.status), fieldChanges: compactChanges([fieldChange('invoiceDate', i.from, i.to)]),
    note: `${AUDIT_TAG}: dated the day the goods it charges for were delivered, not the day a free gift followed, ${WORD}.`,
  });
  must(await postSiRevenue(sb, i.doc), 'not posted on its new day');
  return { done: { siNo: i.doc, soDocNo: i.soDocNo, day: i.to, totalSen: i.totalSen } };
}

async function verifyInvoices(ctx, done) {
  const read = await ordersRead(ctx, [...new Set(done.map((d) => d.soDocNo))]);
  const rule = await ctx.sql`
    SELECT so.doc_no, ${autoCountRule(ctx.sql, ctx.companyId, ctx.books.openingDate, ctx.sql`so.doc_no`)} AS sen
      FROM scm.mfg_sales_orders so WHERE so.company_id = ${ctx.companyId} AND so.doc_no IN ${ctx.sql([...new Set(done.map((d) => d.soDocNo))])}`;
  const senOf = new Map(rule.map((r) => [r.doc_no, Number(r.sen)]));
  return done.flatMap((d) => invoiceProblems({ ...d, autoCountSen: senOf.get(d.soDocNo) ?? 0 }, read));
}

async function readBills({ sql, companyId, books }) {
  const bills = await sql`
    SELECT invoice_number, invoice_date, total_sen, exchange_rate FROM scm.purchase_invoices
     WHERE company_id = ${companyId} AND status::text NOT IN ('DRAFT', 'CANCELLED') AND total_sen > 0 AND NOT COALESCE(migrated_no_stock, FALSE)`;
  const entries = await sql`
    SELECT source_doc_no, je_no, entry_date, total_debit_sen FROM scm.journal_entries
     WHERE company_id = ${companyId} AND source_type = 'PI' AND posted AND NOT COALESCE(reversed, FALSE)`;
  const byDoc = groupBy(entries, (e) => e.source_doc_no);
  return billsToBook(bills.map((b) => ({ ...b, entries: byDoc.get(b.invoice_number) ?? [] })), { booksStart: books.booksStart });
}

async function bookBill({ sb, companyId, who }, i) {
  const { data: pi, error } = await sb.from('purchase_invoices').select('id, status')
    .eq('company_id', companyId).eq('invoice_number', i.doc).maybeSingle();
  if (error || !pi) return { refused: `read: ${error?.message ?? 'not found'}` };
  const { data: lines, error: lErr } = await sb.from('purchase_invoice_items')
    .select('id, grn_item_id, item_code, material_kind, item_group').eq('purchase_invoice_id', pi.id);
  if (lErr) return { refused: `lines: ${lErr.message}` };
  await storeBlankPiLineGroups(sb, companyId, lines ?? []);
  const r = await resyncPiAccounting(sb, i.doc);
  if (!r.ok) {
    const why = `${r.status}${r.reason ? `: ${r.reason}` : ''}`;
    if (i.fault !== 'missing' && !r.stale) throw new Error(`its old entry is taken back and the new one is not posted: ${why}`);
    return { refused: why };
  }
  if (r.status !== 'resynced') return { left: r.status };
  await trail(sb, {
    entityType: 'PURCHASE_INVOICE', entityId: String(pi.id), entityDocNo: i.doc, action: 'POST', actor: { name: who }, companyId,
    statusSnapshot: String(pi.status),
    note: `${AUDIT_TAG}: ledger entry ${r.jeNo} says what the invoice says (${{ missing: 'it had none', month: 'it stood in another month', amount: 'it stood at another amount' }[i.fault]}), ${WORD}.`,
  });
  return { done: { doc: i.doc } };
}

async function verifyBills({ sql, companyId, roles }, done) {
  const nos = done.map((d) => d.doc);
  const bills = await sql`
    SELECT invoice_number, invoice_date, total_sen, exchange_rate FROM scm.purchase_invoices
     WHERE company_id = ${companyId} AND invoice_number IN ${sql(nos)}`;
  const books = await notesEntriesLines(sql, companyId, [], nos);
  return done.flatMap((d) => billProblems(d, { bills, ...books, roles }));
}
