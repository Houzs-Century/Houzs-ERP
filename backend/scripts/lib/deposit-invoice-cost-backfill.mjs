// deposit-invoice-cost-backfill.mjs — the pure part of
// backfill-deposit-invoice-cost.mjs: the cost one invoice books, the plan's
// id, the name of the account it is booked on, and what an invoice and the
// notes against it, posted again with the cost, must look like read back. No
// database here (tests/depositInvoiceCostBackfill.test.mjs).

import { createHash } from 'node:crypto';
import { depositCostReleaseSen, depositCostSen } from '../../src/acc/deposit-cost.ts';

const day = (v) => String(v ?? '').slice(0, 10);

/** A deposit's cost at that share, in whole sen, as the app books it. */
export const costOf = (amountSen, pct) => depositCostSen(Number(amountSen), pct);

/** The share an account's name carries in brackets — "… BASED ON DEPOSIT (34%)" — made this one; a name without one stays. */
export const nameWithShare = (name, pct) => String(name).replace(/\(\d+(?:\.\d+)?%\)/, `(${pct}%)`);

/**
 * The plan's id: the share and every invoice to post again, by number, amount
 * and current entry, each with the notes against it in the order they were
 * posted. The same for the invoices in any order.
 */
export function planId(pct, invoices) {
  const papers = invoices
    .map((d) => [[d.di_number, d.amount_sen, d.je_no], ...d.notes.map((n) => [n.note_number, n.total_sen, n.je_no])]
      .map(([no, sen, jeNo]) => `${no}|${Number(sen)}|${jeNo ?? ''}`).join('+'))
    .sort();
  return createHash('sha256').update(`${pct}\n${papers.join('\n')}`).digest('hex').slice(0, 12);
}

/**
 * Whether an entry's lines are a deposit invoice's and nothing else: Dr AR with
 * the invoice's party and Cr DEPOSIT_INCOME for the deposit and, when it books a
 * cost, Dr DEPOSIT_COST / Cr DEPOSIT_COST_ACCRUAL for it.
 */
export function isDepositEntry(lines, { amount, cost, partyCode, roles }) {
  const one = (code, dr, cr, party) => lines.filter((l) => l.account_code === code && Number(l.debit_sen) === dr && Number(l.credit_sen) === cr
    && (party === undefined || (l.party_code ?? null) === party)).length === 1;
  return lines.length === (cost > 0 ? 4 : 2)
    && one(roles.AR, amount, 0, partyCode ?? null) && one(roles.DEPOSIT_INCOME, 0, amount)
    && (cost === 0 || (one(roles.DEPOSIT_COST, cost, 0) && one(roles.DEPOSIT_COST_ACCRUAL, 0, cost)));
}

const linesOf = (lines, entry) => lines.filter((l) => String(l.journal_entry_id) === String(entry.id));

/** A paper's one standing entry, and what is wrong with it: exactly one, the one the paper names, posted, on the paper's day. */
function standingEntry(who, type, mine, { jeNo, onDay }) {
  const live = mine.filter((e) => e.source_type === type && e.reversed !== true);
  if (live.length !== 1) return { entry: null, problems: [`${who}: ${live.length} standing ${type} entries, expected one`] };
  const [e] = live;
  const problems = [];
  if (e.je_no !== jeNo) problems.push(`${who}: names ${jeNo}, but its standing entry is ${e.je_no}`);
  if (e.posted !== true) problems.push(`${who}: ${e.je_no} is not posted`);
  if (day(e.entry_date) !== day(onDay)) problems.push(`${who}: ${e.je_no} is dated ${day(e.entry_date)}, not the paper's day`);
  return { entry: e, problems };
}

/** What is wrong with the entry a paper had before: it must be reversed, by a posted contra on its own day. */
function oldEntryProblems(who, type, mine, oldJeNo) {
  const old = mine.find((e) => e.je_no === oldJeNo);
  if (!old || old.reversed !== true) return [`${who}: the old entry ${oldJeNo} is not reversed`];
  const contra = mine.find((e) => e.source_type === `${type}_REVERSAL` && String(e.reversed_by_je) === String(old.id));
  if (!contra || contra.posted !== true || day(contra.entry_date) !== day(old.entry_date)) return [`${who}: the old entry ${oldJeNo} has no posted contra on its own day`];
  return [];
}

/**
 * What one invoice posted again must look like: it names the new entry and
 * records its cost; the new entry is its only standing one, posted on the
 * invoice day, four lines — Dr AR with the invoice's party and Cr DEPOSIT_INCOME
 * for the deposit, Dr DEPOSIT_COST and Cr DEPOSIT_COST_ACCRUAL for its cost; the
 * old entry is reversed by a posted contra on its own day. Problems as text,
 * never with an amount; none when it is right.
 */
export function repostProblems({ di, oldJeNo, entries, lines, roles, pct }) {
  const who = di.di_number;
  const amount = Number(di.amount_sen);
  const cost = costOf(amount, pct);
  const out = Number(di.cost_sen) === cost ? [] : [`${who}: does not record ${pct}% of the deposit as its cost`];
  const mine = entries.filter((e) => e.source_doc_no === who);
  const { entry, problems } = standingEntry(who, 'DI', mine, { jeNo: di.je_no, onDay: di.invoice_date });
  out.push(...problems);
  if (!entry) return out;
  if (oldJeNo && oldJeNo !== entry.je_no) out.push(...oldEntryProblems(who, 'DI', mine, oldJeNo));
  if (!isDepositEntry(linesOf(lines, entry), { amount, cost, partyCode: di.party_code ?? null, roles })) {
    out.push(`${who}: ${entry.je_no} is not Dr ${roles.AR} (the invoice's party) / Cr ${roles.DEPOSIT_INCOME} for the deposit and Dr ${roles.DEPOSIT_COST} / Cr ${roles.DEPOSIT_COST_ACCRUAL} for ${pct}% of it`);
  }
  return out;
}

const lineText = (l) => [l.account_code, Number(l.debit_sen), Number(l.credit_sen), l.party_code ?? '', l.project_id ?? ''].join('|');

/**
 * What the notes against an invoice posted again must look like. Each posted one
 * stands on one entry, posted on the note's day, that releases its share of the
 * invoice's cost: Dr DEPOSIT_COST_ACCRUAL / Cr DEPOSIT_COST. One posted again
 * (`renewed`: { noteNumber, oldJeNo }) had an entry before, now reversed by a
 * posted contra on its own day, and every other line of the new one is as it was.
 * `notes`: the posted notes naming the invoice, in the order they were posted.
 * The shares are of what is taken back up to each, so once the deposit is taken
 * back in full they add up to its cost.
 */
export function noteProblems({ di, notes, renewed, entries, lines, roles }) {
  const out = [];
  let takenSen = 0;
  for (const n of notes) {
    const who = n.note_number;
    const thisSen = Number(n.total_sen);
    const share = depositCostReleaseSen({ costSen: Number(di.cost_sen), amountSen: Number(di.amount_sen), priorSen: takenSen, thisSen });
    takenSen += thisSen;
    const release = share > 0
      ? [{ account_code: roles.DEPOSIT_COST_ACCRUAL, debit_sen: share, credit_sen: 0 }, { account_code: roles.DEPOSIT_COST, debit_sen: 0, credit_sen: share }].map(lineText)
      : [];
    const mine = entries.filter((e) => e.source_doc_no === who);
    const { entry, problems } = standingEntry(who, 'CN', mine, { jeNo: n.je_no, onDay: n.note_date });
    out.push(...problems);
    if (!entry) continue;
    const have = linesOf(lines, entry).map(lineText).sort();
    const before = renewed.find((r) => r.noteNumber === who);
    if (!before) {
      const costs = [roles.DEPOSIT_COST_ACCRUAL, roles.DEPOSIT_COST];
      const booked = linesOf(lines, entry).filter((l) => costs.includes(l.account_code)).map(lineText).sort();
      if (booked.join('\n') !== [...release].sort().join('\n')) out.push(`${who}: does not release its share of the cost of ${di.di_number}`);
      continue;
    }
    const old = mine.find((e) => e.je_no === before.oldJeNo);
    if (!old) {
      out.push(`${who}: had no entry of its own to post again`);
      continue;
    }
    out.push(...oldEntryProblems(who, 'CN', mine, before.oldJeNo));
    const wanted = [...linesOf(lines, old).map(lineText), ...release].sort();
    if (have.join('\n') !== wanted.join('\n')) out.push(`${who}: ${entry.je_no} is not ${before.oldJeNo} with its share of the cost released`);
  }
  for (const r of renewed) if (!notes.some((n) => n.note_number === r.noteNumber)) out.push(`${r.noteNumber}: was posted again, but is not a posted note of ${di.di_number}`);
  return out;
}
