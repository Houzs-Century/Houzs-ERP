// ----------------------------------------------------------------------------
// bank-card-match — one bank credit taken against entries already on the bank
// AND card payments no merchant report carries; what the bank did not pay of
// those card payments is the charge.
//
// Owner, 2026-11-17, on 2990's Hong Leong credit of RM 26,308.81 (Houzs's
// HC-HPV-2611-052): eight customer transfers already on the bank, plus three of
// 2990's instalment sales swiped on Houzs's AEON terminal and paid back less
// AEON's MDR and subvention fee — 「我在bank recon时可以选刷卡的transaction，然后
// 差额就直接去terminal charges」, then 「照这样做」. No 2990 report will ever carry
// those swipes, so the bank movement takes them in itself:
//
//     Dr Bank                card payments less the charge
//     Dr Terminal charges    the charge
//         Cr Card clearing   each payment's gross, from the account its own
//                            receipt put it on
//
// The charge is the difference, and a difference is guarded: the bank paying
// MORE than was ticked is never a charge, and one past 10% of the card
// payments is a wrong tick, not a fee (AEON's MDR and subvention together
// reached 8.46% at most, 5.22% typically, over 98 of Houzs's AEON reports).
//
// Cash payments are taken in the same way (owner 2026-11-30: recon 时也要包括
// cash, 因为sales person可能会放错): a CDM deposit, or a transfer the till keyed
// as cash, credits the cash account its receipt debited. Cash goes into the
// bank whole, so the charge cap reads the card payments alone and a credit
// short of cash it ticked is a wrong tick, never a charge.
// Pure: which lines. acc/bank-card-settle writes them.
// ----------------------------------------------------------------------------

import type { RuleLine } from './rules';
import { fmtSen } from '../scm/shared/format';

/** The most a charge may be, as a percentage of the card payments ticked. */
export const MAX_CARD_CHARGE_PCT = 10;

export type CardForMatch = {
  source: 'SOPAY' | 'SIPAY';
  id: string;
  docNo: string | null;
  approvalCode: string | null;
  grossSen: number;
  clearingAccountCode: string;
  isCash: boolean;
};

export type EntryForMatch = { jeNo: string; sen: number };

export type CardMatchPlan = {
  ok: true;
  entriesSen: number;
  cardsSen: number;
  chargeSen: number;
  bankSen: number;
  chargePct: number;
  lines: RuleLine[];
};

export type CardMatchRefusal = { ok: false; status: string; message: string };

export const chargePctOf = (chargeSen: number, cardsSen: number): number =>
  cardsSen > 0 ? Math.round((chargeSen * 10000) / cardsSen) / 100 : 0;

/** What was ticked, in words: card payments, cash, or both. */
export const tickedNoun = (cards: readonly Pick<CardForMatch, 'isCash'>[]): string => {
  const cash = cards.filter((c) => c.isCash).length;
  if (cash === 0) return 'card payments';
  return cash === cards.length ? 'cash payments' : 'card and cash payments';
};

export function planCardMatch(p: {
  lineSen: number;
  entries: readonly EntryForMatch[];
  cards: readonly CardForMatch[];
  bankAccountCode: string;
  feeAccountCode: string | null;
  bankRef: string | null;
}): CardMatchPlan | CardMatchRefusal {
  if (!(p.lineSen > 0)) {
    return { ok: false, status: 'not_a_credit', message: 'This movement takes money out of the account — only money coming in can take card or cash payments in.' };
  }
  if (p.cards.length === 0) {
    return { ok: false, status: 'no_card_payments', message: 'Tick the card or cash payments this money is for, or match it to its entries without them.' };
  }
  const bad = p.cards.find((c) => !(c.grossSen > 0));
  if (bad) return { ok: false, status: 'bad_amount', message: `${bad.docNo ?? bad.id} has no amount to take in.` };

  const noun = tickedNoun(p.cards);
  const entriesSen = p.entries.reduce((s, e) => s + e.sen, 0);
  const cardsSen = p.cards.reduce((s, c) => s + c.grossSen, 0);
  const cardOnlySen = p.cards.filter((c) => !c.isCash).reduce((s, c) => s + c.grossSen, 0);
  const chargeSen = entriesSen + cardsSen - p.lineSen;
  const ticked = `the entries ${fmtSen(entriesSen)} and the ${noun} ${fmtSen(cardsSen)}`;
  if (chargeSen < 0) {
    return {
      ok: false, status: 'bank_got_more',
      message: `The bank received ${fmtSen(p.lineSen)}, ${fmtSen(-chargeSen)} more than ${ticked}. A difference that way is not a charge — tick what the rest of this money is.`,
    };
  }
  if (chargeSen > 0 && cardOnlySen === 0) {
    return {
      ok: false, status: 'cash_short',
      message: `The bank received ${fmtSen(p.lineSen)}, ${fmtSen(chargeSen)} less than ${ticked}. Cash goes into the bank whole, so the difference is not a charge — tick only what this money is.`,
    };
  }
  const chargePct = chargePctOf(chargeSen, cardOnlySen);
  if (chargeSen * 100 > MAX_CARD_CHARGE_PCT * cardOnlySen) {
    return {
      ok: false, status: 'charge_too_big',
      message: `${fmtSen(chargeSen)} would go to charges — ${chargePct}% of the card payments ticked. A card charge is never more than ${MAX_CARD_CHARGE_PCT}% and cash takes none, so a tick is wrong: check the entries and the ${noun} against ${fmtSen(p.lineSen)}.`,
    };
  }
  if (chargeSen > 0 && !p.feeAccountCode) {
    return { ok: false, status: 'no_fee_account', message: `${fmtSen(chargeSen)} would go to charges, but no charges account is set for this company's merchants (Merchant Recon → Setup).` };
  }
  const bankSen = cardsSen - chargeSen;
  const lines: RuleLine[] = [
    { accountCode: p.bankAccountCode, debitSen: bankSen, creditSen: 0, notes: `${noun.charAt(0).toUpperCase()}${noun.slice(1)} taken in${p.bankRef ? ` — ${p.bankRef}` : ''}` },
  ];
  if (chargeSen > 0 && p.feeAccountCode) {
    const cardCount = p.cards.filter((c) => !c.isCash).length;
    lines.push({
      accountCode: p.feeAccountCode, debitSen: chargeSen, creditSen: 0,
      notes: `Charges kept off ${cardCount} card payment${cardCount === 1 ? '' : 's'} (${chargePct}%)`,
    });
  }
  for (const c of p.cards) {
    lines.push({
      accountCode: c.clearingAccountCode, debitSen: 0, creditSen: c.grossSen,
      notes: [c.docNo ?? c.id, c.isCash ? 'keyed as cash' : null, c.approvalCode ? `approval ${c.approvalCode}` : null].filter(Boolean).join(' · '),
    });
  }
  return { ok: true, entriesSen, cardsSen, chargeSen, bankSen, chargePct, lines };
}
