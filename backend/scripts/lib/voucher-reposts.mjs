// What repost-voucher-payments.mjs changes, and what a changed payment and the
// company's lists must look like read back. Pure: the script reads and writes,
// this decides.

import { createHash } from 'node:crypto';

/** The Voucher method's row value: the key every app maps the method on. */
export const VOUCHER_VALUE = 'Voucher';

/** The day of a date or timestamp given as text; anything else is no day. */
export const dayOf = (v) => {
  const d = String(v ?? '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};

const isVoucherSubType = (value) => /voucher/i.test(String(value ?? ''));

/**
 * What a run changes: 'lists' (the company's lists only; its older voucher
 * payments stay as they are, owner 2026-12-04: 只加 Voucher) or 'all' (the
 * lists and those payments). Anything else is no scope: the script stops.
 */
export function scopeOf(value) {
  const scope = String(value ?? '').trim().toLowerCase();
  return scope === 'lists' || scope === 'all' ? scope : null;
}

/** The payments a run of `scope` changes: none for 'lists'. */
export const movesIn = (scope, moves) => (scope === 'all' ? moves : []);

/**
 * What the company's two lists need (owner 2026-12-04: voucher 也是一个大类):
 * the Voucher payment method on, and no voucher sub-type under Bank transfer
 * left to pick. `methods` are its payment_method rows, `subTypes` its
 * online_type rows, each { id, value, sort_order, active }. Steps: add the
 * Voucher method after the last method, or turn it on; turn every voucher
 * sub-type that is on off.
 */
export function listSteps(methods, subTypes) {
  const steps = [];
  const voucher = methods.find((m) => m.value === VOUCHER_VALUE);
  if (!voucher) {
    const last = methods.reduce((n, m) => Math.max(n, Number(m.sort_order) || 0), 0);
    steps.push({ kind: 'add_method', value: VOUCHER_VALUE, label: VOUCHER_VALUE, sort_order: last + 1 });
  } else if (voucher.active !== true) {
    steps.push({ kind: 'method_on', id: String(voucher.id) });
  }
  for (const t of subTypes) {
    if (t.active === true && isVoucherSubType(t.value)) steps.push({ kind: 'sub_type_off', id: String(t.id), value: String(t.value) });
  }
  return steps;
}

/**
 * Which voucher payments change. `rows` are the company's order payments that
 * are vouchers, the Voucher method or an older transfer keyed with the Voucher
 * sub-type, each { id, so_doc_no, method, version, paid_on, amount_sen, live:
 * [{ je_no, entry_date, debits: [account code per debit line] }], held:
 * [reason] }. `target` is the company's VOUCHER RECEIVED account.
 * An older one is re-keyed to the Voucher method; its entry moves too when it
 * debits anything but `target` (the re-post books the payment's day, so its
 * entry must be on that day and one debit). One by the Voucher method on
 * `target` is done and not listed. No live entry or several, a split debit,
 * another day, anything holding the payment, or one by the Voucher method off
 * `target` is refused and named, never guessed.
 */
export function voucherMoves(rows, target) {
  const moves = [];
  const refused = [];
  for (const r of rows) {
    const who = { id: String(r.id), so_doc_no: String(r.so_doc_no) };
    const rekey = r.method !== 'voucher';
    const live = r.live ?? [];
    if (live.length !== 1) { refused.push({ ...who, why: `${live.length} live payment entries, not 1` }); continue; }
    const e = live[0];
    const debits = e.debits ?? [];
    const onTarget = debits.length === 1 && debits[0] === target;
    if (!rekey && onTarget) continue;
    if (!rekey) { refused.push({ ...who, why: `keyed Voucher, but its entry ${e.je_no} debits ${debits.join(', ') || 'nothing'}` }); continue; }
    if (!onTarget && debits.length !== 1) { refused.push({ ...who, why: `its entry ${e.je_no} has ${debits.length} debit lines, not 1` }); continue; }
    if (!onTarget && dayOf(e.entry_date) !== dayOf(r.paid_on)) {
      refused.push({ ...who, why: `its entry ${e.je_no} is dated ${dayOf(e.entry_date)}, the payment ${dayOf(r.paid_on)}` });
      continue;
    }
    const held = r.held ?? [];
    if (held.length > 0) { refused.push({ ...who, why: `its entry ${e.je_no}: ${held.join('; ')}` }); continue; }
    moves.push({
      ...who, amount_sen: Number(r.amount_sen), day: dayOf(r.paid_on), version: Number(r.version),
      je_no: String(e.je_no), from: onTarget ? null : String(debits[0]),
    });
  }
  const order = (a, b) => a.so_doc_no.localeCompare(b.so_doc_no) || a.id.localeCompare(b.id);
  return { moves: moves.sort(order), refused: refused.sort(order) };
}

/** The plan's id: the scope, the list steps, the payments and the account they go to, in a fixed order. */
export function planId(steps, moves, target, scope) {
  const lines = [
    ...steps.map((s) => `list|${s.kind}|${s.id ?? ''}|${s.value ?? ''}|${s.sort_order ?? ''}`),
    ...moves.map((m) => `pay|${m.id}|${m.so_doc_no}|${m.day}|${m.amount_sen}|${m.version}|${m.je_no}|${m.from ?? ''}`),
  ];
  return createHash('sha256').update([`scope|${scope}`, `target|${target}`, ...lines.sort()].join('\n')).digest('hex').slice(0, 12);
}

/**
 * What one changed payment must look like on a fresh read. `want` is { id,
 * day, amount_sen, version (the plan's), je_no (the entry it had), moved (its
 * entry left another account), target }; `payment` its row { method,
 * online_type, version }; `receipt` its live receipt { status, method } or
 * null; `entries` its SOPAY journals, each { je_no, posted, reversed,
 * entry_date, lines: [{ account_code, debit_sen, credit_sen }] }. Problems as
 * text; none when it is right.
 */
export function movedProblems({ want, payment, receipt, entries }) {
  const out = [];
  const who = `payment ${want.id}`;
  if (!payment || payment.method !== 'voucher' || payment.online_type !== null || Number(payment.version) !== want.version + 1) {
    out.push(`${who}: it is not the Voucher method with no sub-type at version ${want.version + 1}`);
  }
  if (receipt && receipt.status === 'DRAFT' && receipt.method !== 'voucher') out.push(`${who}: its draft receipt still says ${receipt.method}`);
  const old = entries.find((e) => String(e.je_no) === want.je_no);
  if (want.moved && (!old || old.reversed !== true)) out.push(`${who}: its old entry ${want.je_no} is not reversed`);
  if (!want.moved && (!old || old.reversed === true)) out.push(`${who}: its entry ${want.je_no} is not live any more`);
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

/** What the company's lists must look like on a fresh read: one Voucher method, on; no voucher sub-type on. */
export function listProblems(methods, subTypes) {
  const out = [];
  const voucher = methods.filter((m) => m.value === VOUCHER_VALUE);
  if (voucher.length !== 1 || voucher[0].active !== true) out.push(`the Voucher payment method is not one row, on (${voucher.length} found)`);
  for (const t of subTypes) if (t.active === true && isVoucherSubType(t.value)) out.push(`the sub-type ${t.value} is still on`);
  return out;
}
