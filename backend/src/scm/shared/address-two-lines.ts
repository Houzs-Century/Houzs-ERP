
export type AddressTown = {
  postcode: string | null | undefined;
  city: string | null | undefined;
  state: string | null | undefined;
};

const tidy = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
const words = (s: string | null | undefined): string[] =>
  tidy(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');

/** True when the text says nothing the postcode / city / state do not already say. */
export function repeatsTown(line: string | null | undefined, town: AddressTown): boolean {
  const said = new Set([...words(town.postcode), ...words(town.city), ...words(town.state)]);
  return words(line).every((w) => said.has(w));
}

/** True when lines 3 / 4 are an old town: the four lines name a postcode (six
 *  digits count when the order's own has six), and none of them names the
 *  order's own. The Delivery Sheet, the account book and
 *  the Delivery Order all leave lines 3 / 4 out then (owner 2026-12-24). */
export function townLinesStale(lines: ReadonlyArray<string | null | undefined>, postcode: string | null | undefined): boolean {
  const own = tidy(postcode);
  const numbers = lines.flatMap((l) => tidy(l).match(/\b\d{5,6}\b/g) ?? []);
  return own !== '' && (own.length === 6 ? numbers.length > 0 : numbers.some((n) => n.length === 5)) && !numbers.includes(own);
}

const STREET_WORDS = new Set(['jalan', 'jln', 'lorong', 'lrg', 'persiaran', 'lebuh', 'lebuhraya', 'lengkok', 'solok', 'medan', 'off']);

const endsPartWayInto = (before: string, line: string, name: string | null | undefined): boolean => {
  const [b, l, n] = [words(before), words(line), words(name)];
  return n.some((_, i) => i > 0
    && n.slice(0, i).join(' ') === b.slice(-i).join(' ')
    && n.slice(i).join(' ') === l.slice(0, n.length - i).join(' '));
};

function finishesName(before: string, line: string, town: AddressTown): boolean {
  if (before === '' || /[,;]$/.test(before) || /^\d/.test(line)) return false;
  return STREET_WORDS.has(words(before).at(-1) ?? '')
    || endsPartWayInto(before, line, town.city) || endsPartWayInto(before, line, town.state);
}

const SAVED_LINE_MAX = 40;

const onlyWholeNames = (line: string, town: AddressTown): boolean => {
  let left = ` ${words(line).join(' ')} `;
  const names = [town.postcode, town.city, town.state].map((n) => words(n).join(' ')).filter((n) => n !== '');
  for (const name of names.sort((a, b) => b.length - a.length)) left = left.replaceAll(` ${name} `, '  ');
  return left.trim() === '';
};

function savedInTwo(previous: string, line: string, town: AddressTown): boolean {
  if (previous === '' || words(line).length === 0 || /[,;]$/.test(previous) || /^\d/.test(line)) return false;
  return previous.length + 1 + line.split(' ')[0]!.length > SAVED_LINE_MAX || !onlyWholeNames(line, town);
}

/** What Address line 2 shows: line 2, then lines 3 / 4 (", " joined, or a space
 *  when the line finishes a name), without one that only repeats the town. A town
 *  word the 40-character save split off the line before it, or half a town name,
 *  is the end of an estate or street name and stays. With
 *  nothing in 3 / 4 it is line 2 exactly as stored, so the input being typed
 *  into keeps its trailing space. */
export function addressLineTwoView(
  line2: string | null | undefined,
  line3: string | null | undefined,
  line4: string | null | undefined,
  town: AddressTown,
): string {
  const start = tidy(line2);
  let text = start;
  let previous = start;
  for (const line of [tidy(line3), tidy(line4)].filter((l) => l !== '')) {
    const repeats = repeatsTown(line, town);
    const joins = finishesName(text, line, town) || (repeats && savedInTwo(previous, line, town));
    if (joins) text = `${text} ${line}`;
    else if (!repeats) text = text === '' ? line : `${text}, ${line}`;
    previous = joins || !repeats ? line : '';
  }
  return text === start ? line2 ?? '' : text;
}

/** True when a record still holds text in line 3 or 4 (shown or repeated). */
export const hasLegacyLines = (line3: string | null | undefined, line4: string | null | undefined): boolean =>
  tidy(line3) !== '' || tidy(line4) !== '';
