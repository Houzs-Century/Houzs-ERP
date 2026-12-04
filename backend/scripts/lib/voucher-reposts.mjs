// What repost-voucher-payments.mjs moves, and what a moved payment must look
// like read back. Pure: the script reads and writes, this decides.

import { createHash } from 'node:crypto';

/** The day of a date or timestamp given as text; anything else is no day. */
export const dayOf = (v) => {
  const d = String(v ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};

/**
 * Which voucher payments move. `rows` are the company's order payments keyed
 * transfer + Voucher, each { id, so_doc_no, paid_on, amount_sen, live: [{ je_no,
 * entry_date, debits: [account code per debit line] }], held: [reason] }.
 * `target` is the company's VOUCHER RECEIVED account.
 * One already debiting `target` is done and not listed. One with no live entry
 * or several, a split debit, an entry on another day than the payment (the
 * re-post books the payment's day) or anything holding its entry is refused
 * and named, never guessed.
 */
export function voucherMoves(rows, target) {
  const moves = [];
  const refused = [];
  for (const r of rows) {
    const who = { id: String(r.id), so_doc_no: String(r.so_doc_no) };
    const live = r.live ?? [];
    if (live.length !== 1) { refused.push({ ...who, why: `${live.length} live payment entries, not 1` }); continue; }
    const e = live[0];
    const debits = e.debits ?? [];
    if (debits.length === 1 && debits[0] === target) continue;
    if (debits.length !== 1) { refused.push({ ...who, why: `its entry ${e.je_no} has ${debits.length} debit lines, not 1` }); continue; }
    if (dayOf(e.entry_date) !== dayOf(r.paid_on)) {
      refused.push({ ...who, why: `its entry ${e.je_no} is dated ${dayOf(e.entry_date)}, the payment ${dayOf(r.paid_on)}` });
      continue;
    }
    const held = r.held ?? [];
    if (held.length > 0) { refused.push({ ...who, why: `its entry ${e.je_no}: ${held.join('; ')}` }); continue; }
    moves.push({ ...who, amount_sen: Number(r.amount_sen), day: dayOf(e.entry_date), je_no: String(e.je_no), from: String(debits[0]) });
  }
  const order = (a, b) => a.so_doc_no.localeCompare(b.so_doc_no) || a.id.localeCompare(b.id);
  return { moves: moves.sort(order), refused: refused.sort(order) };
}

/** The plan's id: the moves and the account they go to, in a fixed order. */
export function planId(moves, target) {
  const lines = moves.map((m) => `move|${m.id}|${m.so_doc_no}|${m.day}|${m.amount_sen}|${m.je_no}|${m.from}`);
  return createHash('sha256').update([`target|${target}`, ...lines.sort()].join('\n')).digest('hex').slice(0, 12);
}

/**
 * What one moved payment must look like on a fresh read. `want` is { id, day,
 * amount_sen, je_no (the entry it had), target }; `entries` its SOPAY journals,
 * each { je_no, posted, reversed, entry_date, lines: [{ account_code,
 * debit_sen, credit_sen }] }. Problems as text; none when it is right.
 */
export function movedProblems({ want, entries }) {
  const out = [];
  const who = `payment ${want.id}`;
  const old = entries.find((e) => String(e.je_no) === want.je_no);
  if (!old || old.reversed !== true) out.push(`${who}: its old entry ${want.je_no} is not reversed`);
  const live = entries.filter((e) => e.posted === true && e.reversed !== true);
  if (live.length !== 1) return [...out, `${who}: ${live.length} live payment entries, not 1`];
  const e = live[0];
  if (dayOf(e.entry_date) !== want.day) out.push(`${who}: its entry is dated ${dayOf(e.entry_date)}, not ${want.day}`);
  const lines = e.lines ?? [];
  const dr = lines.filter((l) => Number(l.debit_sen) > 0);
  const cr = lines.filter((l) => Number(l.credit_sen) > 0);
  if (dr.length !== 1 || dr[0].account_code !== want.target || Number(dr[0].debit_sen) !== want.amount_sen) {
    out.push(`${who}: its entry is not one debit of the payment's amount on ${want.target}`);
  }
  if (cr.length !== 1 || Number(cr[0].credit_sen) !== want.amount_sen) out.push(`${who}: its entry is not one credit of the payment's amount`);
  return out;
}
