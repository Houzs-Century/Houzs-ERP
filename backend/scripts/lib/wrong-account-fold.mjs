/* An account opened by mistake, whose every use was undone: which rows move to
   the right account, which settings go with it, and every reason to refuse.
   Pure (no database): scripts/remove-wrong-account.mjs reads the rows and
   writes the plan, tests/wrongAccountFold.test.mjs pins the rules.

   Only UNDONE uses move: a cancelled payment voucher, and journal entries that
   come as a reversal pair (each names the other in reversed_by_je) netting to
   zero per company. Moving those changes no balance anywhere. A live posting on
   the wrong account is a decision about money, and this fold refuses it. */

export const ACCOUNT_CODE_RE = /^\d{3}-[0-9A-Z]{4}$/;

/** Columns this fold clears. Any other column holding the code is a refusal:
 *  deleting the account would leave that row pointing at nothing. */
export const MOVED_HOMES = ['journal_entry_lines.account_code', 'payment_vouchers.credit_account_code'];
export const DELETED_HOMES = ['accounts.account_code', 'acc_bank_letters.account_code'];
const CHECKED_ELSEWHERE = ['accounts.parent_code'];

const monthOf = (isoDate) => String(isoDate).slice(0, 7);

/**
 * @param {object} input
 * @param {string} input.from  the account opened by mistake
 * @param {string} input.to    the account its undone uses move to
 * @param {Array<{company_id:number, account_name:string, account_type:string, parent_code:string|null, is_active:boolean}>} input.fromRows
 * @param {Array<{company_id:number, account_name:string, account_type:string, parent_code:string|null, is_active:boolean}>} input.toRows
 * @param {Array<{company_id:number, account_code:string, parent_code:string}>} input.children  rows whose parent is `from`, `to` or one of `from`'s parents
 * @param {Array<{table:string, column:string, n:number}>} input.homes  every column holding `from`
 * @param {Array<{id:string, company_id:number, journal_entry_id:string, debit_sen:number, credit_sen:number}>} input.lines  journal lines on `from`
 * @param {Array<{id:string, company_id:number, je_no:string, entry_date:string, posted:boolean, reversed:boolean, reversed_by_je:string|null}>} input.journals  the entries of those lines
 * @param {Array<{id:string, company_id:number, pv_number:string, voucher_date:string, status:string, total_sen:number}>} input.pvs  vouchers paid from `from`
 * @param {Array<{company_id:number, letter:string}>} input.bankLetters  the voucher-number letter set for `from`
 * @param {Array<{company_id:number, month:string}>} input.toLocks  unreleased bank month locks on `to` (month = YYYY-MM)
 */
export function planWrongAccountFold(input) {
  const { from, to, fromRows, toRows, children, homes, lines, journals, pvs, bankLetters, toLocks } = input;
  const refusals = [];
  const empty = { refusals, nothing: false, moveLines: [], movePvs: [], deleteLetters: [], deleteAccounts: [], leafAgain: [] };

  if (!ACCOUNT_CODE_RE.test(from) || !ACCOUNT_CODE_RE.test(to) || from === to) {
    refusals.push('FROM_CODE and TO_CODE must be two different NNN-XXXX account codes.');
    return empty;
  }
  if (fromRows.length === 0) return { ...empty, nothing: true };

  for (const k of children.filter((r) => r.parent_code === from)) {
    refusals.push(`${from} has a sub-account ${k.account_code} in company ${k.company_id}: move or delete it first.`);
  }
  const known = new Set([...MOVED_HOMES, ...DELETED_HOMES, ...CHECKED_ELSEWHERE]);
  for (const h of homes) {
    if (h.n > 0 && !known.has(`${h.table}.${h.column}`)) {
      refusals.push(`${from} is also held by ${h.table}.${h.column} (${h.n} row(s)); this fold does not clear that column.`);
    }
  }

  const byId = new Map(journals.map((j) => [j.id, j]));
  const onFrom = new Set(lines.map((l) => l.journal_entry_id));
  const partnerOf = (j) => {
    const p = j?.reversed_by_je ? byId.get(j.reversed_by_je) : undefined;
    return p && p.reversed_by_je === j.id && (j.reversed || p.reversed) && onFrom.has(p.id) ? p : undefined;
  };
  const moveLines = [];
  const pairNet = new Map();
  for (const l of lines) {
    const j = byId.get(l.journal_entry_id);
    const partner = partnerOf(j);
    if (!partner) {
      refusals.push(`${j?.je_no ?? l.journal_entry_id} is a live posting on ${from} (not one half of a reversal pair): moving it moves money.`);
      continue;
    }
    const key = [j.id, partner.id].sort().join('|');
    const pair = pairNet.get(key) ?? { names: [j.je_no, partner.je_no].sort().join(' / '), net: 0 };
    pair.net += l.debit_sen - l.credit_sen;
    pairNet.set(key, pair);
    moveLines.push({ id: l.id, company_id: l.company_id, je_no: j.je_no, entry_date: j.entry_date, debit_sen: l.debit_sen, credit_sen: l.credit_sen });
  }
  for (const { names, net } of pairNet.values()) {
    if (net !== 0) refusals.push(`${names} do not cancel on ${from} (${net} sen): the reversal is not a mirror of its original.`);
  }
  const net = new Map();
  for (const l of lines) net.set(l.company_id, (net.get(l.company_id) ?? 0) + l.debit_sen - l.credit_sen);
  for (const [co, n] of net) {
    if (n !== 0) refusals.push(`${from} does not net to zero in company ${co} (${n} sen): something on it is still live.`);
  }

  const movePvs = [];
  for (const p of pvs) {
    if (p.status !== 'CANCELLED') {
      refusals.push(`${p.pv_number} (${p.status}) still pays from ${from}: only a cancelled voucher moves.`);
      continue;
    }
    movePvs.push(p);
  }

  const companies = new Set([...moveLines.map((l) => l.company_id), ...movePvs.map((p) => p.company_id)]);
  for (const co of companies) {
    const t = toRows.find((r) => r.company_id === co);
    const f = fromRows.find((r) => r.company_id === co);
    if (!t) { refusals.push(`${to} does not exist in company ${co}.`); continue; }
    if (t.is_active !== true) refusals.push(`${to} is switched off in company ${co}.`);
    if (f && t.account_type !== f.account_type) refusals.push(`${to} is ${t.account_type} but ${from} is ${f.account_type} in company ${co}.`);
    if (children.some((k) => k.parent_code === to && k.company_id === co)) {
      refusals.push(`${to} has sub-accounts in company ${co}: a header takes no postings.`);
    }
  }
  for (const l of moveLines) {
    if (toLocks.some((k) => k.company_id === l.company_id && k.month === monthOf(l.entry_date))) {
      refusals.push(`${to}'s bank month ${monthOf(l.entry_date)} is locked in company ${l.company_id}, and ${l.je_no} would land in it.`);
    }
  }

  const leafAgain = [];
  for (const f of fromRows) {
    if (!f.parent_code) continue;
    const others = children.filter((k) => k.parent_code === f.parent_code && k.company_id === f.company_id && k.account_code !== from);
    if (others.length === 0) leafAgain.push({ company_id: f.company_id, code: f.parent_code });
  }

  return {
    refusals,
    nothing: false,
    moveLines,
    movePvs,
    deleteLetters: bankLetters.map((b) => ({ company_id: b.company_id, letter: b.letter })),
    deleteAccounts: fromRows.map((r) => ({ ...r })),
    leafAgain,
  };
}
