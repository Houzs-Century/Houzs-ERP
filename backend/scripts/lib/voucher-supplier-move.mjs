// The rules of the tool that moves posted supplier payments from one supplier
// to another (scripts/move-vouchers-to-supplier.mjs), kept pure so the tests
// pin them.
//
// Owner 2026-12-19: payments written to one company of a supplier group pay the
// bills of its sister company, so both balances read wrong. The payment stays
// as it was made (number, day, amount, bank); only whose account it is on moves.

import { apControlRole } from '../../src/acc/rules.ts';

const SUPPLIER_CODE = /^[0-9]{3}-[A-Z0-9]+$/;
const VOUCHER_NO = /^[A-Z0-9]+(-[A-Z0-9]+)+$/;

/**
 * A supplier's creditor code as typed, or null when it is not one.
 *
 * @param {string | null | undefined} text
 * @returns {string | null}
 */
export function readSupplierCode(text) {
  const code = String(text ?? '').trim().toUpperCase();
  return SUPPLIER_CODE.test(code) ? code : null;
}

/**
 * Read VOUCHERS="NO,NO". Refuses an empty list, a number twice and a word that
 * is not a voucher number.
 *
 * @param {string | null | undefined} text
 * @returns {{ ok: true, numbers: string[] } | { ok: false, reason: string }}
 */
export function parseVoucherList(text) {
  const numbers = String(text ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (numbers.length === 0) return { ok: false, reason: 'VOUCHERS is empty: give voucher numbers separated by commas' };
  const wrong = numbers.find((n) => !VOUCHER_NO.test(n));
  if (wrong !== undefined) return { ok: false, reason: `"${wrong}" is not a voucher number` };
  const twice = numbers.find((n, i) => numbers.indexOf(n) !== i);
  if (twice !== undefined) return { ok: false, reason: `${twice} is listed twice` };
  return { ok: true, numbers };
}

/**
 * The text with one name in place of another; a text without the old name is
 * returned as it is.
 *
 * @param {string | null} text
 * @param {string} oldName
 * @param {string} newName
 * @returns {string | null}
 */
export function renameIn(text, oldName, newName) {
  return text == null || !oldName ? text : text.split(oldName).join(newName);
}

const sum = (rows, of) => rows.reduce((t, r) => t + of(r), 0);

/**
 * What moves and what stops it. `state` is what the script read for one
 * company: the two suppliers, the company's creditor controls, and for the
 * listed vouchers their header, lines, journals, journal lines, advances,
 * allocations and payment requests (amounts as whole sen).
 *
 * A voucher already on the new supplier is `already`, not a refusal, so a
 * second run has nothing to do.
 *
 * @param {any} state
 * @returns {{ moves: any[], already: string[], refusals: string[], totalSen: number }}
 */
export function planVoucherSupplierMove(state) {
  const { fromCode, toCode, from, to, controls, numbers, vouchers, voucherLines, journals, journalLines, advances, allocations, requests } = state;
  const refusals = [];
  const moves = [];
  const already = [];
  const result = () => ({ moves: refusals.length ? [] : moves, already, refusals, totalSen: refusals.length ? 0 : sum(moves, (m) => m.totalSen) });

  if (fromCode === toCode) refusals.push('the two supplier codes are the same');
  if (!from) refusals.push(`no supplier ${fromCode} in this company`);
  if (!to) refusals.push(`no supplier ${toCode} in this company`);
  if (refusals.length) return result();

  const control = controls[apControlRole(from.code)];
  if (control !== controls[apControlRole(to.code)]) {
    refusals.push(`${from.code} and ${to.code} book to different creditor controls, so the entries would have to change account: not this tool`);
    return result();
  }

  for (const no of numbers) {
    const found = vouchers.filter((v) => v.pv_number === no);
    if (found.length !== 1) { refusals.push(`${no}: ${found.length} vouchers with this number in this company`); continue; }
    const v = found[0];
    if (v.supplier_id === to.id) { already.push(no); continue; }

    const stops = [];
    if (v.supplier_id !== from.id) stops.push(`is not on ${from.code}`);
    if (v.status !== 'POSTED') stops.push(`is ${v.status}, not POSTED`);
    if (v.purpose !== 'SUPPLIER_PAYMENT') stops.push('is not a supplier payment');
    if (v.currency !== 'MYR') stops.push(`is in ${v.currency}: only MYR vouchers`);
    if (!String(v.payee_name ?? '').trim()) stops.push('has no payee name');
    const settled = allocations.filter((a) => a.pv_id === v.id);
    if (settled.length) stops.push(`already pays ${settled.length} bill(s) of ${from.code}`);
    const asked = requests.filter((r) => r.pv_id === v.id);
    if (asked.length) stops.push(`was made from ${asked.length} payment request(s), which would keep the old payee`);

    const entries = journals.filter((j) => j.source_doc_no === no && j.posted && !j.reversed);
    const entry = entries.length === 1 ? entries[0] : null;
    if (!entry) stops.push(`has ${entries.length} live journals, not 1`);
    const lines = entry ? journalLines.filter((l) => l.journal_entry_id === entry.id) : [];
    if (entry) {
      if (lines.some((l) => l.party_code !== from.code)) stops.push(`its journal ${entry.je_no} has a line that is not on ${from.code}`);
      const owed = sum(lines.filter((l) => l.account_code === control), (l) => l.debit_sen - l.credit_sen);
      if (owed !== v.total_sen) stops.push(`its journal ${entry.je_no} takes a different amount off ${control} than the voucher's total`);
    }

    const own = advances.filter((a) => a.pv_id === v.id);
    const advance = own.length === 1 ? own[0] : null;
    if (!advance) stops.push(`has ${own.length} supplier advances, not 1`);
    else if (advance.supplier_id !== from.id) stops.push(`its advance is not on ${from.code}`);
    else if (advance.applied_sen !== 0) stops.push('its advance is already used on a bill');
    else if (advance.amount_sen !== v.total_sen) stops.push('its advance is not the whole voucher');

    if (stops.length) { refusals.push(...stops.map((s) => `${no}: ${s}`)); continue; }
    const renamed = (text) => renameIn(text, v.payee_name, to.name);
    moves.push({
      pvId: v.id, pvNumber: no, voucherDate: v.voucher_date, totalSen: v.total_sen, payeeFrom: v.payee_name,
      voucherLines: voucherLines.filter((l) => l.pv_id === v.id).map((l) => ({ id: l.id, description: renamed(l.description) })),
      journalId: entry.id, jeNo: entry.je_no, narration: renamed(entry.narration),
      journalLines: lines.map((l) => ({ id: l.id, notes: renamed(l.notes) })),
      advanceId: advance.id,
    });
  }
  return result();
}

/** What the move may never change, as one comparable text per voucher. */
const untouched = (state, no) => {
  const v = state.vouchers.find((x) => x.pv_number === no);
  if (!v) return null;
  const entries = state.journals.filter((j) => j.source_doc_no === no);
  const ids = new Set(entries.map((j) => j.id));
  const byId = (a, b) => String(a.id).localeCompare(String(b.id));
  return JSON.stringify([
    [v.id, v.voucher_date, v.status, v.purpose, v.currency, v.total_sen, v.credit_account_code, v.notes, v.pay_to_bank_name, v.pay_to_account_no, v.pay_to_account_name],
    state.voucherLines.filter((l) => l.pv_id === v.id).sort(byId).map((l) => [l.id, l.debit_account_code, l.amount_sen]),
    [...entries].sort(byId).map((j) => [j.id, j.je_no, j.entry_date, j.posted, j.reversed]),
    state.journalLines.filter((l) => ids.has(l.journal_entry_id)).sort(byId).map((l) => [l.id, l.account_code, l.debit_sen, l.credit_sen]),
    state.advances.filter((a) => a.pv_id === v.id).sort(byId).map((a) => [a.id, a.amount_sen, a.applied_sen]),
  ]);
};

/** The database upper-cases a payee and a line description as it stores them. */
const sameText = (a, b) => String(a ?? '').toUpperCase() === String(b ?? '').toUpperCase();

/**
 * Read back after the move: every moved voucher is wholly on the new supplier
 * and reads its name, and its number, day, amount, accounts, bank and advance
 * are what they were.
 *
 * @param {any[]} moves
 * @param {any} before the state the plan was made from
 * @param {any} after the same rows, read again
 * @returns {string[]}
 */
export function moveShapeProblems(moves, before, after) {
  const { to } = before;
  const problems = [];
  for (const m of moves) {
    const no = m.pvNumber;
    const v = after.vouchers.find((x) => x.pv_number === no);
    if (!v) { problems.push(`${no}: the voucher is missing`); continue; }
    if (v.supplier_id !== to.id || !sameText(v.payee_name, to.name)) problems.push(`${no}: the voucher is not on ${to.code}`);
    const lines = after.journalLines.filter((l) => l.journal_entry_id === m.journalId);
    if (!lines.length || lines.some((l) => l.party_code !== to.code || l.party_name !== to.name)) problems.push(`${no}: journal ${m.jeNo} is not wholly on ${to.code}`);
    const advance = after.advances.filter((a) => a.pv_id === v.id);
    if (advance.length !== 1 || advance[0].supplier_id !== to.id) problems.push(`${no}: the advance is not on ${to.code}`);
    const reads = (rows, id, field, planned) => sameText(rows.find((r) => r.id === id)?.[field], planned);
    const texts = reads(after.journals, m.journalId, 'narration', m.narration)
      && m.voucherLines.every((l) => reads(after.voucherLines, l.id, 'description', l.description))
      && m.journalLines.every((l) => reads(after.journalLines, l.id, 'notes', l.notes));
    if (!texts) problems.push(`${no}: a text does not read as planned`);
    if (untouched(after, no) !== untouched(before, no)) problems.push(`${no}: something other than the supplier changed`);
  }
  return problems;
}

/**
 * The creditor balances around the move: the old supplier's falls by the moved
 * payments, the new one's rises by them, and the control as a whole stands.
 * Balances are debit less credit, in sen.
 *
 * @param {{ from: number, to: number, control: number }} before
 * @param {{ from: number, to: number, control: number }} after
 * @param {number} totalSen
 * @returns {string[]}
 */
export function balanceProblems(before, after, totalSen) {
  const problems = [];
  if (after.from !== before.from - totalSen) problems.push('the old supplier\'s balance did not change by the moved payments');
  if (after.to !== before.to + totalSen) problems.push('the new supplier\'s balance did not change by the moved payments');
  if (after.control !== before.control) problems.push('the creditor control changed');
  return problems;
}
