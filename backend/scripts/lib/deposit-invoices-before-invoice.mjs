// deposit-invoices-before-invoice.mjs — the pure part of
// issue-deposit-invoices-before-invoice.mjs: which payments get their deposit
// invoice now, which orders are left alone and why, the plan's id, how each
// month's income moves, and what a closing note must look like read back.
// No database here (tests/depositInvoicesBeforeInvoice.test.mjs).

import { createHash } from 'node:crypto';
import { dayOf } from './deposit-invoice-backlog.mjs';

const monthOf = (day) => String(day).slice(0, 7);
const sen = (v) => Number(v ?? 0);
const laterDay = (a, b) => (a > b ? a : b);

/** Not the customer's money on this order: AutoCount's, or money moved over from another order. */
const NOT_THIS_ORDERS_MONEY = new Set(['imported', 'converted']);

/** The order's first live invoice: invoice day, then number (si-order-deposit's order). Undated ones never count. */
export function firstInvoice(invoices, absorbs) {
  const live = invoices.filter((s) => absorbs(s.status) && dayOf(s.invoice_date));
  live.sort((a, b) => {
    const [x, y] = [dayOf(a.invoice_date), dayOf(b.invoice_date)];
    if (x !== y) return x < y ? -1 : 1;
    return String(a.invoice_number) < String(b.invoice_number) ? -1 : 1;
  });
  return live[0] ?? null;
}

const group = (rows, key) => {
  const m = new Map();
  for (const r of rows) {
    const k = String(r[key]);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
};

/**
 * Which money gets its deposit invoice now. A payment qualifies when it is the
 * customer's money on the order itself (not imported from AutoCount, not moved
 * over from another order, not a mirror row), above nought, dated on or after
 * the company's start day, with no deposit invoice of any status, and paid in a
 * month BEFORE the month of the order's first live invoice: the money the books
 * counted only at delivery. Money paid in the invoice's own month is left as
 * it is: its deposit invoice and closing note would fall in one month and move
 * nothing.
 *
 * An order with such money is left alone, by name, when:
 *   - it is not a live order (`notAnOrder`);
 *   - a deposit invoice already stands open on it, since the close-out would
 *     close that one too;
 *   - money left it (a refund, a move to another order) on or before its
 *     first invoice's day: had the invoices stood, that money would have come
 *     off them on its own day (deposit-refunds.ts), which this does not do;
 *   - its first invoice is not posted;
 *   - its first invoice cannot take the money: what credit notes already took
 *     off that invoice (an AutoCount deposit, a deposit invoice closed there)
 *     plus the new money is more than the invoice, as on a part delivery;
 *   - the new money is more than all the money the order holds now, refunds
 *     and moves counted.
 *
 * `payments` are ALL the rows of the orders looked at. Answers
 * { take: [{ soDocNo, invoice: { id, number, day, totalSen }, payments, sen }],
 *   skip: [{ soDocNo, why, payments, sen }] }, both by order number.
 */
export function selectBackfill({ fromDate, payments, orders, invoices, depositInvoices, notes, postedInvoiceIds, notAnOrder, absorbs }) {
  const orderOf = new Map(orders.map((o) => [String(o.doc_no), o]));
  const invoicesOf = group(invoices, 'so_doc_no');
  const notesOn = group(notes.filter((n) => n.sales_invoice_id != null), 'sales_invoice_id');
  const withInvoice = new Set(depositInvoices.map((d) => String(d.payment_id)));
  const take = [];
  const skip = [];
  for (const [soDocNo, rows] of [...group(payments, 'so_doc_no')].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const inv = firstInvoice(invoicesOf.get(soDocNo) ?? [], absorbs);
    if (!inv) continue;
    const invDay = dayOf(inv.invoice_date);
    const due = rows
      .map((p) => ({ p, day: dayOf(p.paid_at) }))
      .filter(({ p, day }) => p.mirror_of_payment_id == null
        && !NOT_THIS_ORDERS_MONEY.has(String(p.method ?? '').toLowerCase())
        && sen(p.amount_sen) > 0
        && day != null && (!fromDate || day >= fromDate)
        && monthOf(day) < monthOf(invDay)
        && !withInvoice.has(String(p.id)))
      .map(({ p, day }) => ({ id: String(p.id), so_doc_no: soDocNo, day, amount_sen: sen(p.amount_sen), method: p.method ?? null }))
      .sort((a, b) => (a.day !== b.day ? (a.day < b.day ? -1 : 1) : a.id < b.id ? -1 : 1));
    if (due.length === 0) continue;
    const total = due.reduce((t, p) => t + p.amount_sen, 0);
    const leave = (why) => skip.push({ soDocNo, why, payments: due.length, sen: total });
    const order = orderOf.get(soDocNo);
    if (!order) { leave('the order does not read back'); continue; }
    if (notAnOrder.has(String(order.status ?? '').toUpperCase())) { leave(`not a live order (${order.status})`); continue; }
    if (depositInvoices.some((d) => String(d.so_doc_no) === soDocNo && d.status !== 'CANCELLED' && !d.credit_note_id)) {
      leave('a deposit invoice already stands open on it');
      continue;
    }
    if (rows.some((p) => sen(p.amount_sen) < 0 && (dayOf(p.paid_at) ?? '') <= invDay)) { leave('money left it before its invoice (a refund or a move)'); continue; }
    if (!postedInvoiceIds.has(String(inv.id))) { leave(`its first invoice ${inv.invoice_number} is not posted`); continue; }
    const taken = (notesOn.get(String(inv.id)) ?? [])
      .filter((n) => n.kind === 'CN' && n.status !== 'CANCELLED')
      .reduce((t, n) => t + sen(n.total_sen), 0);
    if (taken + total > sen(inv.total_sen)) { leave(`its first invoice ${inv.invoice_number} cannot take it`); continue; }
    const held = rows.reduce((t, p) => t + sen(p.amount_sen), 0);
    if (total > held) { leave('more than the money the order holds now'); continue; }
    take.push({ soDocNo, invoice: { id: String(inv.id), number: inv.invoice_number, day: invDay, totalSen: sen(inv.total_sen) }, payments: due, sen: total });
  }
  return { take, skip };
}

/** The plan's id: every payment one run would write, with its order, first invoice, day and amount. Order-independent. */
export function planIdOf(take) {
  const lines = take.flatMap((o) => o.payments.map((p) => `${o.soDocNo}|${o.invoice.id}|${p.id}|${p.day}|${p.amount_sen}`));
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex').slice(0, 12);
}

/**
 * How each month's income moves: the money comes in on its payment's month
 * (`addSen`) and comes off its first invoice's month (`offSen`). Ascending by
 * month; `netSen` is the change.
 */
export function monthMoves(take) {
  const by = new Map();
  const at = (m) => {
    if (!by.has(m)) by.set(m, { month: m, addSen: 0, offSen: 0, payments: 0 });
    return by.get(m);
  };
  for (const o of take) {
    for (const p of o.payments) {
      const row = at(monthOf(p.day));
      row.addSen += p.amount_sen;
      row.payments += 1;
    }
    at(monthOf(o.invoice.day)).offSen += o.sen;
  }
  return [...by.values()].sort((a, b) => (a.month < b.month ? -1 : 1)).map((r) => ({ ...r, netSen: r.addSen - r.offSen }));
}

/**
 * Whether a closing note's entry is that and nothing else: Dr DEPOSIT_INCOME
 * and Cr AR with the invoice's party for the deposit and, when the deposit
 * invoice booked a cost, Dr DEPOSIT_COST_ACCRUAL / Cr DEPOSIT_COST for it.
 */
export function isClosingEntry(lines, { amount, cost, partyCode, roles }) {
  const one = (code, dr, cr, party) => lines.filter((l) => l.account_code === code && Number(l.debit_sen) === dr && Number(l.credit_sen) === cr
    && (party === undefined || (l.party_code ?? null) === party)).length === 1;
  return lines.length === (cost > 0 ? 4 : 2)
    && one(roles.DEPOSIT_INCOME, amount, 0) && one(roles.AR, 0, amount, partyCode ?? null)
    && (cost === 0 || (one(roles.DEPOSIT_COST_ACCRUAL, cost, 0) && one(roles.DEPOSIT_COST, 0, cost)));
}

/**
 * What the note closing one payment's deposit invoice at the order's first
 * invoice must look like, read back: linked from the deposit invoice, a
 * posted customer note on that invoice and order, naming the deposit invoice,
 * dated the invoice's day (or the money's, were it later), for the deposit's
 * amount and party; its entry posted and standing, source CN / the note's
 * number, on the note's day, with the closing lines. Problems as text; none
 * when it is right.
 */
export function closingNoteProblems({ payment, invoice, di, note, entries, lines, roles }) {
  const who = `payment ${payment.id} (${payment.so_doc_no}, ${payment.day})`;
  if (!di) return [`${who}: no deposit invoice`];
  if (!di.credit_note_id) return [`${who}: ${di.di_number} is not closed by a note`];
  if (!note) return [`${who}: ${di.di_number}'s closing note does not read back`];
  const out = [];
  const amount = Number(payment.amount_sen);
  const day = laterDay(invoice.day, payment.day);
  if (note.kind !== 'CN') out.push(`${who}: ${note.note_number} is a ${note.kind}, not a customer credit note`);
  if (note.status !== 'POSTED') out.push(`${who}: ${note.note_number} is ${note.status}`);
  if (note.source_doc_no !== di.di_number) out.push(`${who}: ${note.note_number} names ${note.source_doc_no}, not ${di.di_number}`);
  if (String(note.sales_invoice_id ?? '') !== String(invoice.id)) out.push(`${who}: ${note.note_number} is not on ${invoice.number}`);
  if (note.so_doc_no !== payment.so_doc_no) out.push(`${who}: ${note.note_number} is on ${note.so_doc_no}`);
  if (dayOf(note.note_date) !== day) out.push(`${who}: ${note.note_number} is dated ${dayOf(note.note_date)}, not ${day}`);
  if (Number(note.total_sen) !== amount) out.push(`${who}: ${note.note_number} is not the deposit's amount`);
  if ((note.party_code ?? null) !== (di.party_code ?? null)) out.push(`${who}: ${note.note_number} is not on the deposit invoice's party`);
  if (!note.je_no) return [...out, `${who}: ${note.note_number} has no journal`];
  const je = entries.filter((e) => e.je_no === note.je_no);
  if (je.length !== 1) return [...out, `${who}: ${note.note_number}'s journal ${note.je_no} reads back ${je.length} times`];
  const e = je[0];
  if (e.posted !== true || e.reversed === true) out.push(`${who}: ${note.je_no} is not a posted, standing entry`);
  if (e.source_type !== 'CN' || e.source_doc_no !== note.note_number) out.push(`${who}: ${note.je_no} is not the entry of ${note.note_number}`);
  if (dayOf(e.entry_date) !== day) out.push(`${who}: ${note.je_no} is dated ${dayOf(e.entry_date)}, not the note's day`);
  const ls = lines.filter((l) => String(l.journal_entry_id) === String(e.id));
  const cost = Number(di.cost_sen ?? 0);
  if (!isClosingEntry(ls, { amount, cost, partyCode: di.party_code ?? null, roles })) {
    out.push(`${who}: ${note.je_no} is not Dr ${roles.DEPOSIT_INCOME} / Cr ${roles.AR} (the party) for the deposit`
      + (cost > 0 ? ` and Dr ${roles.DEPOSIT_COST_ACCRUAL} / Cr ${roles.DEPOSIT_COST} for its cost` : ', two lines'));
  }
  return out;
}
