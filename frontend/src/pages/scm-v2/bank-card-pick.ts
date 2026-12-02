// ----------------------------------------------------------------------------
// bank-card-pick — what the bar at the foot of Bank Recon says once card
// payments are ticked with a movement (owner 2026-11-17, on Houzs's transfer of
// RM 26,308.81 for 2990's swipes on its AEON terminal: 「我在bank recon时可以选
// 刷卡的transaction，然后差额就直接去terminal charges」). The difference is what the
// bank did not pay of the card payments; the server books it to the charges
// account and decides again on its own (backend acc/bank-card-match), so this is
// only the screen saying it first. Cash ticked here (owner 2026-11-30: recon 时也
// 要包括cash) goes into the bank whole: the cap reads the card payments alone,
// and a credit short of the cash ticked is a wrong tick.
// ----------------------------------------------------------------------------

import type { BankCardPayment, BankLine } from './bank-queries';
import { fmt } from './settlement-ui';

export type CardPickState = {
  ok: boolean;
  differenceSen: number;
  pct: number;
  message: string;
};

const pctOf = (sen: number, of: number): number => (of > 0 ? Math.round((sen * 10000) / of) / 100 : 0);

export function cardPickState(p: {
  lines: readonly BankLine[];
  entryCount: number;
  entriesSen: number;
  cards: readonly BankCardPayment[];
  maxChargePct: number;
  feeAccount: { code: string; name: string | null } | null;
  feeProblem: string | null;
}): CardPickState {
  const cardsSen = p.cards.reduce((s, c) => s + c.amountSen, 0);
  const cardOnlySen = p.cards.filter((c) => c.kind !== 'cash').reduce((s, c) => s + c.amountSen, 0);
  const lineSen = p.lines.reduce((s, l) => s + l.amount_sen, 0);
  const differenceSen = p.entriesSen + cardsSen - lineSen;
  const pct = pctOf(differenceSen, cardOnlySen);
  const no = (message: string): CardPickState => ({ ok: false, differenceSen, pct, message });
  const cashCount = p.cards.filter((c) => c.kind === 'cash').length;
  const onlyCash = cashCount === p.cards.length;
  const noun = cashCount === 0 ? 'card payments' : onlyCash ? 'cash payments' : 'card and cash payments';
  if (p.lines.length === 0) return no(onlyCash ? 'Tick the movement(s) that banked this cash.' : `Tick the one movement that paid these ${noun} in.`);
  /* Owner 2026-11-30 (一张单的现金可以对两次存款): several deposits may bank one payment's cash —
     cash alone, with no entries, as the server takes it. */
  if (p.lines.length > 1 && !onlyCash) return no(`Tick the one movement that paid these ${noun} in — several movements take in cash only.`);
  if (p.lines.length > 1 && p.entryCount > 0) return no('Several movements take cash in on their own — untick the entries and match them separately.');
  if (p.lines.some((l) => !(l.amount_sen > 0))) return no('Only money coming in can take card or cash payments in.');
  if (p.lines.some((l) => l.kind === 'QR' || l.kind.startsWith('PAYOUT'))) {
    return no('This is a merchant\'s own payout — it is booked against its report, not against card or cash payments.');
  }
  if (differenceSen < 0) return no(`The bank received ${fmt(-differenceSen)} more than ticked — that is not a charge.`);
  if (differenceSen === 0) return { ok: true, differenceSen, pct, message: 'The totals agree — no charge.' };
  if (cardOnlySen === 0) return no(`The bank received ${fmt(differenceSen)} less than ticked — cash goes into the bank whole, so tick only what this money is.`);
  if (!p.feeAccount) return no(p.feeProblem ?? 'There is no charges account for the difference.');
  if (differenceSen * 100 > p.maxChargePct * cardOnlySen) {
    return no(`${fmt(differenceSen)} is ${pct}% of the card payments — more than ${p.maxChargePct}% means a tick is wrong (cash takes no charge).`);
  }
  const account = `${p.feeAccount.code}${p.feeAccount.name ? ` ${p.feeAccount.name}` : ''}`;
  return { ok: true, differenceSen, pct, message: `${fmt(differenceSen)} (${pct}% of the card payments) goes to ${account}.` };
}
