/* The account a read bill's line starts with (owner 2026-12-07, 先改科目).
   The reader used to put ONE remembered account on every line — the first
   line of the vendor's last saved bill — so a bill mixing goods, transport and
   a deposit came back with every line on the same account. Now each line takes
   the account of the most similar line this vendor's past bills carried
   (shared description words, months and filler words left out), else the
   account this vendor's past lines use most, else that old remembered one.
   Never a model guess: an account only ever comes from a line a person saved. */

const FILLER = new Set([
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'SEPT', 'OCT', 'NOV', 'DEC',
  'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
  'RM', 'MYR', 'THE', 'OF', 'FOR', 'AND', 'TO', 'IN', 'ON', 'AT', 'BY', 'FROM', 'WITH', 'PER', 'NO', 'SDN', 'BHD', 'AS',
]);

/** Letters only (numbers say which month or which unit, not what was bought). */
export function descriptionWords(text: string | null): Set<string> {
  const words = new Set<string>();
  for (const w of (text ?? '').toUpperCase().split(/[^A-Z]+/)) {
    if (w.length >= 2 && !FILLER.has(w)) words.add(w);
  }
  return words;
}

/** Shared words over the two lines' words together; 0 when neither has any. */
export function wordOverlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared += 1;
  const together = a.size + b.size - shared;
  return together === 0 ? 0 : shared / together;
}

/** More than a third, so two two-word lines sharing one word (1 of 3) are not
 *  alike. Set by replaying saved bills against their own vendor's history. */
export const MIN_OVERLAP = 0.34;

export type PastLine = { description: string | null; account: string };

/** `past` is the vendor's saved lines, NEWEST FIRST: on equal likeness the
 *  newer line wins, and on equal use the account used more recently wins. */
export function suggestLineAccounts(
  descriptions: Array<string | null>,
  past: PastLine[],
  remembered: string | null,
): Array<string | null> {
  const uses = new Map<string, number>();
  for (const p of past) uses.set(p.account, (uses.get(p.account) ?? 0) + 1);
  let usual: string | null = null;
  for (const [account, n] of uses) if (usual === null || n > (uses.get(usual) ?? 0)) usual = account;
  const fallback = usual ?? remembered;

  const pastWords = past.map((p) => ({ account: p.account, words: descriptionWords(p.description) }));
  return descriptions.map((d) => {
    const words = descriptionWords(d);
    let best: { account: string; overlap: number } | null = null;
    for (const p of pastWords) {
      const overlap = wordOverlap(words, p.words);
      if (best === null || overlap > best.overlap) best = { account: p.account, overlap };
    }
    return best !== null && best.overlap >= MIN_OVERLAP ? best.account : fallback;
  });
}
