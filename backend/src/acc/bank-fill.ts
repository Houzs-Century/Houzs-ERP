// ----------------------------------------------------------------------------
// bank-fill — a bank's month-end statement PDF after its any-day CSV export, or
// the export after the PDF (owner 2026-12-10, 「对」 to: let the official PDF add
// what the export lacks, list it first, never count a movement twice). A
// Maybank month's Account Activity export never showed the card payout of its
// last day; the statement PDF did, and was refused because the month already
// came from the export (one source per month, docs/bugs/0869).
//
// The two kinds of file print one movement in different words, so the words
// pairing of acc/bank-repeats cannot tell them apart. Across the two kinds a
// movement is the same one when:
//   1. its day and amount agree — one to one, in file order;
//   2. else its amount agrees within FILL_DAYS days (a value date against an
//      entry date) — the nearest day first;
//   3. else a day's leftovers add up to the same on both files — the export
//      prints a card payout net of its charge (871.06), the statement the
//      credit and the charge (875.00 and 3.94).
// What is left of the incoming file is what the other lacked: the upload lists
// it and adds only that, on confirm. What is left of the other file is said as
// well — the new file does not carry it.
// ----------------------------------------------------------------------------

import { fmtSen } from '../scm/shared/format';

export const FILL_DAYS = 3;

export type FillPrint = { bookedOn: string; amountSen: number };
/** A movement already on the account, and the words that say where (its entry, or its file). */
export type FillEarlier = FillPrint & { where: string };
export type FillMovement = FillPrint & { description: string };

/** What the upload answers before it adds anything: this file's kind, the files of the other kind
    already covering its days, how many of its movements they hold, the ones they lack (`add`), and
    theirs inside its days that it does not carry (`onlyOnOther`). */
export type FillOffer = {
  kind: 'PDF' | 'CSV'; files: string[]; movements: number; alreadyIn: number;
  add: FillMovement[]; onlyOnOther: FillMovement[];
};

const dayOf = (p: FillPrint): string => String(p.bookedOn).slice(0, 10);
const dayNo = (d: string): number => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000;

/**
 * For each incoming movement, in order: where the other kind of file already
 * recorded it, or null when it did not. `unused`: the earlier movements no
 * incoming one answered, by index. Each earlier movement answers at most one
 * incoming movement, except a day's leftovers, which answer as a whole.
 */
export function pairAcrossFiles(
  earlier: readonly FillEarlier[],
  incoming: readonly FillPrint[],
): { where: Array<string | null>; unused: number[] } {
  const where: Array<string | null> = incoming.map(() => null);
  const used = earlier.map(() => false);
  const take = (i: number, j: number) => { used[j] = true; where[i] = earlier[j]!.where; };

  incoming.forEach((m, i) => {
    const j = earlier.findIndex((e, k) => !used[k] && dayOf(e) === dayOf(m) && e.amountSen === m.amountSen);
    if (j >= 0) take(i, j);
  });

  const offers: Array<{ i: number; j: number; gap: number }> = [];
  incoming.forEach((m, i) => {
    if (where[i] != null) return;
    earlier.forEach((e, j) => {
      if (used[j] || e.amountSen !== m.amountSen) return;
      const gap = Math.abs(dayNo(dayOf(e)) - dayNo(dayOf(m)));
      if (gap <= FILL_DAYS) offers.push({ i, j, gap });
    });
  });
  offers.sort((a, b) => a.gap - b.gap || a.i - b.i || a.j - b.j);
  for (const o of offers) if (where[o.i] == null && !used[o.j]) take(o.i, o.j);

  const days = [...new Set(incoming.filter((_, i) => where[i] == null).map(dayOf))];
  for (const d of days) {
    const mine = incoming.map((m, i) => ({ m, i })).filter(({ m, i }) => where[i] == null && dayOf(m) === d);
    const theirs = earlier.map((e, j) => ({ e, j })).filter(({ e, j }) => !used[j] && dayOf(e) === d);
    if (theirs.length === 0) continue;
    const mineSen = mine.reduce((s, x) => s + x.m.amountSen, 0);
    const theirSen = theirs.reduce((s, x) => s + x.e.amountSen, 0);
    if (mineSen !== theirSen) continue;
    const said = [...new Set(theirs.map((x) => x.e.where))].join(', ');
    for (const x of mine) where[x.i] = said;
    for (const x of theirs) used[x.j] = true;
  }

  return { where, unused: earlier.map((_, j) => j).filter((j) => !used[j]) };
}

const said = (m: FillMovement): string => `${m.bookedOn} ${fmtSen(m.amountSen)} ${m.description}`.trim();
const shown = (m: FillMovement): FillMovement => ({ bookedOn: String(m.bookedOn).slice(0, 10), amountSen: m.amountSen, description: m.description });

/** The answer to a file whose days the other kind already covers, before anything is written:
    `recorded` is, per incoming movement, where it is held already (null: missing); `unused` the
    other files' movements nothing answered, as pairAcrossFiles returns them. */
export function fillOffer(input: {
  kind: 'PDF' | 'CSV'; files: readonly string[];
  incoming: readonly FillMovement[]; recorded: ReadonlyArray<string | null>;
  theirs: readonly FillMovement[]; unused: readonly number[];
  periodFrom: string; periodTo: string;
}): { error: 'mixed_sources'; message: string; fill: FillOffer } {
  const add = input.incoming.filter((_, i) => input.recorded[i] == null).map(shown);
  const onlyOnOther = input.unused.map((j) => shown(input.theirs[j]!))
    .filter((m) => m.bookedOn >= input.periodFrom && m.bookedOn <= input.periodTo);
  const alreadyIn = input.incoming.length - add.length;
  const listed = add.slice(0, 5).map(said).join('; ') + (add.length > 5 ? `; and ${add.length - 5} more` : '');
  const message = `${input.files.join(', ')} already ${input.files.length === 1 ? 'covers' : 'cover'} these days from `
    + `${input.kind === 'PDF' ? (input.files.length === 1 ? 'a CSV export' : 'CSV exports') : (input.files.length === 1 ? 'a statement PDF' : 'statement PDFs')}. ${alreadyIn} of this file's ${input.incoming.length} movements are in already; `
    + (add.length === 0
      ? 'nothing is missing.'
      : `${add.length === 1 ? 'one is' : `${add.length} are`} not: ${listed}. Confirm to add only ${add.length === 1 ? 'that one' : 'those'}; nothing is counted twice.`);
  return {
    error: 'mixed_sources',
    message,
    fill: { kind: input.kind, files: [...input.files], movements: input.incoming.length, alreadyIn, add, onlyOnOther },
  };
}
