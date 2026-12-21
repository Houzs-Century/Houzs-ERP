// month-corrections.mjs — the pure part of correct-sales-and-purchase-months.mjs:
// what each step takes and what it leaves, the plan's id, and what each
// corrected paper must look like when it is read back. No database here
// (tests/monthCorrections.test.mjs).

import { createHash } from 'node:crypto';
import { autoCountCostSen } from '../../src/acc/autocount-deposit-note.ts';
import { depositCostReleaseSen } from '../../src/acc/deposit-cost.ts';
import { deliveryBookDay } from '../../src/scm/lib/auto-final-invoice.ts';
import { invoiceDayOf } from '../../src/scm/lib/delivery-invoice-flow.ts';
import { toMyrSen } from '../../src/scm/lib/fx.ts';

/** The text every audit row this tool writes starts with, so a later run finds its own work. */
export const AUDIT_TAG = 'correct-sales-and-purchase-months';

/** The day of a date or timestamp given as text; anything else is no day. */
export const dayOf = (v) => {
  const d = String(v ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};

/** The month (YYYY-MM) of a day. */
export const monthOf = (d) => (d ? d.slice(0, 7) : null);

/** Rows by key, in the order they came. */
export function groupBy(rows, keyOf) {
  const out = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    const at = out.get(k);
    if (at) at.push(r); else out.set(k, [r]);
  }
  return out;
}

const sumOf = (rows, senOf) => rows.reduce((t, r) => t + Number(senOf(r) ?? 0), 0);
const laterDay = (a, b) => (a > b ? a : b);

/** The plan's id: the step, the company and exactly what one run would write. Order-independent. */
export function planId(step, companyId, items) {
  return createHash('sha256').update([`${step}|${companyId}`, ...items.map((i) => i.key).sort()].join('\n')).digest('hex').slice(0, 12);
}

/** What a run takes of the step's items: the ones on SKIP left out, then the months asked for, then the first LIMIT. */
export function shareOf(items, { skip, months, limit }) {
  const wanted = items.filter((i) => !skip.has(i.doc) && (!months || months.has(i.month)));
  return {
    take: limit == null ? wanted : wanted.slice(0, limit),
    skipped: items.filter((i) => skip.has(i.doc)).map((i) => i.doc),
    waiting: limit == null ? 0 : Math.max(0, wanted.length - limit),
  };
}

/**
 * Money that left an order while its deposit invoice was left standing: moved to
 * another order, or refunded, with no note against the deposit invoice, or notes
 * for part of it only. The sale then counts twice (moved) or once too often (refunded).
 *   takers    { kind: 'convert' | 'refund', paymentId, pvId, doc, to, amountSen, notedSen, day, cancelled }
 *             notedSen: what its posted notes answer for; cancelled: the refund's voucher is
 *   deposits  the live deposit invoices of those orders { di_number, so_doc_no, payment_id, invoice_date, amount_sen, taken_sen }
 *   payments  those orders' payment rows { id, so_doc_no, method, amount_sen }
 * An order is taken only when its deposit invoices stand above the money still on
 * it by exactly what left it, and those dated by the day the first of it left
 * stand for all of it; otherwise all of it is left, with the reason.
 */
export function movedMoney({ takers, deposits, payments }) {
  const items = [];
  const left = [];
  for (const [doc, list] of groupBy(takers, (t) => t.doc)) {
    const dis = deposits.filter((d) => d.so_doc_no === doc);
    const covered = new Set(dis.map((d) => String(d.payment_id)));
    const restOf = (d) => Number(d.amount_sen) - Number(d.taken_sen);
    const standing = sumOf(dis, restOf);
    const missing = sumOf(list, (t) => t.amountSen - t.notedSen);
    const first = list.map((t) => t.day).sort()[0];
    const own = sumOf(payments.filter((p) => p.so_doc_no === doc && p.method !== 'imported'
      && (Number(p.amount_sen) < 0 || covered.has(String(p.id)))), (p) => p.amount_sen);
    if (list.some((t) => t.cancelled)) left.push({ doc, why: 'a cancelled refund is still among its payments: a person must look' });
    else if (list.some((t) => !t.day)) left.push({ doc, why: 'the day its money left is not on file' });
    else if (standing - own !== missing) {
      left.push({ doc, why: 'its deposit invoices do not stand above its money by exactly what left it: a person must look' });
    } else if (sumOf(dis.filter((d) => dayOf(d.invoice_date) <= first), restOf) < missing) {
      left.push({ doc, why: 'its deposit invoices of the day its money left do not stand for all of it: a person must look' });
    } else {
      for (const t of list) {
        items.push({
          ...t, key: `${t.kind}|${t.paymentId}|${doc}|${t.to}|${t.amountSen}|${t.day}`,
          lane: doc, month: monthOf(t.day), text: `${doc} -> ${t.to}, dated ${t.day}`,
        });
      }
    }
  }
  return { items: items.sort((a, b) => a.day.localeCompare(b.day) || a.key.localeCompare(b.key)), left };
}

/**
 * The automatic sales invoices dated in another month than the goods they charge
 * for were delivered. `rows`: one per (invoice, delivery it bills):
 *   { id, invoice_number, so_doc_no, invoice_date, total_sen, charged,
 *     do_date, customer_delivery_date, delivered_at, customer_delivered_date,
 *     other_live, ac_note_sen, ac_rule_sen }
 * `charged`: the invoice bills money on that delivery. An invoice beside another
 * live one, or whose AutoCount deposit note is not the rule's amount, is left.
 */
export function invoicesToMove(rows, { today, booksStart }) {
  const items = [];
  const left = [];
  for (const [doc, list] of groupBy(rows, (r) => String(r.invoice_number))) {
    const si = list[0];
    const from = dayOf(si.invoice_date);
    const to = invoiceDayOf(list.map((d) => ({ day: deliveryBookDay(d, today), charged: d.charged === true })));
    if (!from || !to || monthOf(from) === monthOf(to)) continue;
    if (booksStart && to < booksStart) left.push({ doc, why: `its goods went out on ${to}, before the books start` });
    else if (Number(si.other_live) > 0) left.push({ doc, why: 'its order has another live invoice: a person must look' });
    else if (Number(si.ac_note_sen) !== Number(si.ac_rule_sen)) left.push({ doc, why: "its AutoCount deposit note is not the rule's amount: a person must look" });
    else {
      const totalSen = Number(si.total_sen);
      items.push({
        kind: 'move', key: `move|${doc}|${from}|${to}|${totalSen}`, doc, lane: String(si.so_doc_no), month: monthOf(to),
        soDocNo: String(si.so_doc_no), from, to, totalSen, text: `${doc} ${from} -> ${to}`,
      });
    }
  }
  return { items: items.sort((a, b) => a.to.localeCompare(b.to) || a.doc.localeCompare(b.doc)), left };
}

/**
 * The live sales invoices a cut-off run left half done: no standing entry, a
 * deposit invoice of the order still open, or, for one this tool moved, no note
 * for the order's AutoCount deposit. Posting again finishes each.
 *   { invoice_number, so_doc_no, invoice_date, total_sen, entries, open_deposits, tagged, ac_note_sen, ac_rule_sen }
 */
export function halfDone(rows) {
  return rows
    .filter((r) => Number(r.entries) === 0 || Number(r.open_deposits) > 0
      || (r.tagged === true && Number(r.ac_rule_sen) > 0 && Number(r.ac_note_sen) === 0))
    .map((r) => {
      const day = dayOf(r.invoice_date);
      const totalSen = Number(r.total_sen);
      return {
        kind: 'post', key: `post|${r.invoice_number}|${day}|${totalSen}`, doc: String(r.invoice_number), lane: String(r.so_doc_no),
        month: monthOf(day), soDocNo: String(r.so_doc_no), siNo: String(r.invoice_number), day, totalSen,
        text: `${r.invoice_number} (half done by an earlier run)`,
      };
    });
}

/**
 * The live purchase invoices the ledger does not follow: no standing entry, one
 * in another month than the invoice's date, or one for another amount than the
 * invoice's total in ringgit. `bills`: { invoice_number, invoice_date, total_sen,
 * exchange_rate, entries: its standing entries { je_no, entry_date, total_debit_sen } }.
 */
export function billsToBook(bills, { booksStart }) {
  const items = [];
  const left = [];
  for (const b of bills) {
    const doc = String(b.invoice_number);
    const day = dayOf(b.invoice_date);
    const myrSen = toMyrSen(Number(b.total_sen), b.exchange_rate);
    const [e] = b.entries;
    const fault = !e ? 'missing'
      : monthOf(dayOf(e.entry_date)) !== monthOf(day) ? 'month'
        : Number(e.total_debit_sen) !== myrSen ? 'amount' : null;
    if (!fault && b.entries.length === 1) continue;
    if (!day) left.push({ doc, why: 'it has no date' });
    else if (b.entries.length > 1) left.push({ doc, why: `${b.entries.length} standing entries: a person must look` });
    else if (booksStart && day < booksStart) left.push({ doc, why: `dated ${day}, before the books start` });
    else {
      items.push({
        fault, key: `bill|${doc}|${day}|${myrSen}|${e?.je_no ?? ''}`, doc, lane: doc, month: monthOf(day), day, myrSen,
        text: `${doc} (${{ missing: 'not in the ledger', month: `in ${monthOf(dayOf(e?.entry_date))}`, amount: 'another amount' }[fault]})`,
      });
    }
  }
  return { items: items.sort((a, b) => a.day.localeCompare(b.day) || a.doc.localeCompare(b.doc)), left };
}

const standing = (entries, type, no) => entries.filter((e) => e.source_type === type && e.source_doc_no === no && e.posted === true && e.reversed !== true);
const netOf = (lines, e, account) => sumOf(lines.filter((l) => String(l.journal_entry_id) === String(e.id) && l.account_code === account),
  (l) => Number(l.debit_sen) - Number(l.credit_sen));
const liveNotes = (notes) => notes.filter((n) => n.kind === 'CN' && n.status !== 'CANCELLED');

function noteProblems(note, day, { against, roles, entries, lines }) {
  const who = String(note.note_number);
  if (note.status !== 'POSTED') return [`${who}: is ${note.status}, not posted`];
  const live = standing(entries, 'CN', who);
  if (live.length !== 1) return [`${who}: ${live.length} standing entries, expected one`];
  const out = [];
  if (dayOf(note.note_date) !== day || dayOf(live[0].entry_date) !== day) out.push(`${who}: the note or its entry is not dated ${day}`);
  const amount = Number(note.total_sen);
  if (netOf(lines, live[0], against) !== amount || netOf(lines, live[0], roles.AR) !== -amount) {
    out.push(`${who}: its entry is not Dr ${against} / Cr ${roles.AR} for its amount`);
  }
  return out;
}

function depositProblems(di, { notes, roles, entries, lines }) {
  const who = String(di.di_number);
  const mine = liveNotes(notes).filter((n) => n.source_doc_no === who);
  const taken = sumOf(mine, (n) => n.total_sen);
  const amount = Number(di.amount_sen);
  const out = [];
  if (taken > amount) out.push(`${who}: its notes take back more than it is for`);
  if (taken < amount && di.credit_note_id != null) out.push(`${who}: closed while part of it stands`);
  if (taken >= amount && !mine.some((n) => String(n.id) === String(di.credit_note_id))) out.push(`${who}: taken back in full but not closed`);
  const released = -sumOf(mine.flatMap((n) => standing(entries, 'CN', n.note_number)), (e) => netOf(lines, e, roles.DEPOSIT_COST));
  if (released !== depositCostReleaseSen({ costSen: Number(di.cost_sen ?? 0), amountSen: amount, priorSen: 0, thisSen: taken })) {
    out.push(`${who}: its notes do not release its cost`);
  }
  return out;
}

/** One move or refund, read back: its notes are posted on their day, add up to its amount, and leave each deposit invoice they name right. */
export function movedMoneyProblems(want, read) {
  const mine = liveNotes(read.notes).filter((n) => (want.kind === 'refund' ? String(n.refund_pv_id) === want.pvId : String(n.converted_payment_id) === want.paymentId));
  const who = `${want.doc} -> ${want.to}`;
  if (sumOf(mine, (n) => n.total_sen) !== want.amountSen) return [`${who}: its notes do not add up to what left the order`];
  const named = new Set(mine.map((n) => n.source_doc_no));
  return [
    ...mine.flatMap((n) => noteProblems(n, want.day, { ...read, against: read.roles.DEPOSIT_INCOME })),
    ...read.deposits.filter((d) => named.has(d.di_number)).flatMap((d) => depositProblems(d, read)),
  ];
}

/**
 * One sales invoice, read back: live, on its order, dated its day, for the total
 * the plan read (`totalSen`); one standing entry on that day for it; every deposit
 * invoice of the order closed by a posted note of this invoice, dated the later of
 * the two days; and the order's AutoCount deposit (`autoCountSen`) taken back by
 * one posted note. An invoice of RM 0 books nothing and closes nothing.
 */
export function invoiceProblems(want, read) {
  const who = `${want.siNo} (${want.soDocNo})`;
  const si = read.invoices.find((r) => r.invoice_number === want.siNo);
  if (!si) return [`${who}: not found`];
  const out = [];
  if (['DRAFT', 'CANCELLED'].includes(String(si.status))) out.push(`${who}: is ${si.status}`);
  if (si.so_doc_no !== want.soDocNo) out.push(`${who}: is on ${si.so_doc_no}`);
  if (dayOf(si.invoice_date) !== want.day) out.push(`${who}: is dated ${dayOf(si.invoice_date)}, not ${want.day}`);
  const total = Number(si.total_sen);
  if (total !== want.totalSen) out.push(`${who}: is not for the amount the plan read`);
  const live = standing(read.entries, 'SI', want.siNo);
  if (total <= 0) return live.length === 0 ? out : [...out, `${who}: bills nothing but has an entry`];
  if (live.length !== 1) return [...out, `${who}: ${live.length} standing entries, expected one`];
  if (dayOf(live[0].entry_date) !== want.day) out.push(`${who}: ${live[0].je_no} is dated ${dayOf(live[0].entry_date)}, not ${want.day}`);
  if (Number(live[0].total_debit_sen) !== total || netOf(read.lines, live[0], read.roles.AR) !== total) out.push(`${who}: ${live[0].je_no} is not for its total`);

  const notes = liveNotes(read.notes);
  for (const di of read.deposits.filter((d) => d.so_doc_no === want.soDocNo)) {
    out.push(...depositProblems(di, read));
    const rest = Number(di.amount_sen) - sumOf(notes.filter((n) => n.source_doc_no === di.di_number && (n.refund_pv_id != null || n.converted_payment_id != null)), (n) => n.total_sen);
    if (rest <= 0) continue;
    const closing = notes.filter((n) => n.source_doc_no === di.di_number && String(n.sales_invoice_id) === String(si.id));
    if (closing.length !== 1 || Number(closing[0].total_sen) !== rest) out.push(`${who}: ${di.di_number} is not closed by one note of this invoice for what stood on it`);
    else out.push(...noteProblems(closing[0], laterDay(want.day, dayOf(di.invoice_date)), { ...read, against: read.roles.DEPOSIT_INCOME }));
  }

  const autoCount = notes.filter((n) => n.source_doc_no === read.autoCountRef && n.so_doc_no === want.soDocNo);
  if (sumOf(autoCount, (n) => n.total_sen) !== want.autoCountSen || autoCount.length > 1) out.push(`${who}: its order's AutoCount deposit is not taken back by one note for its amount`);
  for (const n of autoCount.filter((x) => String(x.sales_invoice_id) === String(si.id))) {
    out.push(...noteProblems(n, want.day, { ...read, against: read.roles.AUTOCOUNT_DEPOSIT_SALES }));
    const released = -sumOf(standing(read.entries, 'CN', n.note_number), (e) => netOf(read.lines, e, read.roles.AUTOCOUNT_DEPOSIT_COST));
    if (released !== autoCountCostSen(Number(n.total_sen))) out.push(`${n.note_number}: does not release the AutoCount deposit's cost`);
  }
  return out;
}

/** One purchase invoice, read back: one standing entry on the invoice's day for its total in ringgit, and every entry taken back has its posted contra. */
export function billProblems(want, read) {
  const bill = read.bills.find((b) => b.invoice_number === want.doc);
  if (!bill) return [`${want.doc}: not found`];
  const live = standing(read.entries, 'PI', want.doc);
  if (live.length !== 1) return [`${want.doc}: ${live.length} standing entries, expected one`];
  const out = [];
  const myrSen = toMyrSen(Number(bill.total_sen), bill.exchange_rate);
  if (dayOf(live[0].entry_date) !== dayOf(bill.invoice_date)) out.push(`${want.doc}: ${live[0].je_no} is dated ${dayOf(live[0].entry_date)}, not the invoice's day`);
  const owed = [read.roles.AP, read.roles.AP_OTHER].reduce((t, code) => t - netOf(read.lines, live[0], code), 0);
  if (Number(live[0].total_debit_sen) !== myrSen || owed !== myrSen) out.push(`${want.doc}: ${live[0].je_no} is not for the invoice's total`);
  for (const old of read.entries.filter((e) => e.source_type === 'PI' && e.source_doc_no === want.doc && e.reversed === true)) {
    const contra = read.entries.find((e) => e.source_type === 'PI_REVERSAL' && String(e.reversed_by_je) === String(old.id));
    if (!contra || contra.posted !== true) out.push(`${want.doc}: ${old.je_no} was taken back without a posted contra`);
  }
  return out;
}
