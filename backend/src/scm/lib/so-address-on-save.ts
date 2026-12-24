// ----------------------------------------------------------------------------
// so-address-on-save — the sales-order address is fitted to the account book's
// column widths when it is SAVED, not only when it is sent.
//
// Owner, 2026-09-09: 「把我们的 address lock成 40 个字」. AutoCount's four
// address columns are 40 characters and it refuses the WHOLE document when one
// is over, so an over-long line kept a sales order out of the accounts entirely
// (docs/bugs/0728). Fitting it at the SEND was the patch; fitting it at the SAVE
// is what makes the ERP hold what the book holds, so the two never disagree
// about where a customer lives (docs/bugs/0738).
//
// Its own module because mfg-sales-orders.ts is at its size ceiling and a
// ceiling only moves down (docs/repo-hygiene.md) — and because this is one idea
// the route neither needs to explain nor to repeat.
// ----------------------------------------------------------------------------
import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { scopeToCompany } from './companyScope';
import { AC_ADDRESS_LINE_MAX, fitSoAddress } from '../../services/autocount-address-fit';
import { repeatsTown } from '../shared/address-two-lines';
import { canonicalizeMyState } from './canonical-state';

type Sb = { from: (t: string) => any };

/** The four columns, as one unit. They are fitted together or not at all. */
export const ADDRESS_COLS = ['address1', 'address2', 'address3', 'address4'] as const;

const tidy = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

type Town = { city: string | null; state: string | null };

const STATE_EXTRA_WORDS: Readonly<Record<string, string>> = {
  'Johor': 'Darul Takzim', 'Kedah': 'Darul Aman', 'Kelantan': 'Darul Naim', 'Negeri Sembilan': 'Darul Khusus',
  'Pahang': 'Darul Makmur', 'Perak': 'Darul Ridzuan', 'Perlis': 'Indera Kayangan', 'Selangor': 'Darul Ehsan D E',
  'Terengganu': 'Darul Iman', 'Kuala Lumpur': 'Wilayah Persekutuan', 'Labuan': 'Wilayah Persekutuan', 'Putrajaya': 'Wilayah Persekutuan',
};

const stateWords = (state: string | null): string => {
  const canonical = canonicalizeMyState(state) ?? '';
  return `${state ?? ''} ${canonical} ${STATE_EXTRA_WORDS[canonical] ?? ''} Malaysia`;
};

const hasNonLatinText = (text: string): boolean => /(?![A-Za-z])\p{L}/u.test(text);

function fitMayHaveSplitStreetName(prev: string, line: string, oldPostcode: string): boolean {
  const first = line.split(' ')[0] ?? '';
  return prev !== '' && !prev.endsWith(',') && !prev.includes(oldPostcode) && !first.startsWith(oldPostcode)
    && prev.length + 1 + first.length > AC_ADDRESS_LINE_MAX;
}

async function townsOfPostcode(sb: Sb, postcode: string): Promise<Town[]> {
  const { data, error } = await sb.from('my_localities').select('city, state').eq('postcode', postcode).limit(50);
  return error || !Array.isArray(data) ? [] : data as Town[];
}

/**
 * When a save gives the order a NEW postcode, blank the stored line 3 / 4 that
 * still holds the old town, IN PLACE on the pending update. The form shows two
 * lines, so nobody sees that line stay behind (PR 6796, HC-SO-002604).
 *
 * A line goes only when every word of it is the old postcode, city or state, and
 * only when one of the two names the old postcode. A line that also carries street
 * text, or text in another script (a Chinese landmark), is kept whole, and so is a
 * line this save itself changes. When a line may finish a street name that the
 * 40-character fit split, nothing is cleared.
 *
 * The locality list adds the old postcode's own towns, for an order whose city was
 * corrected first. When it cannot be read, the stored city and state still decide.
 *
 * Returns the columns it blanked.
 */
export async function clearOldTownLines(
  sb: Sb,
  stored: Record<string, unknown>,
  updates: Record<string, unknown>,
): Promise<string[]> {
  const oldPostcode = tidy(stored.postcode);
  const newPostcode = tidy(updates.postcode);
  if (!/^\d{5,6}$/.test(oldPostcode) || newPostcode === '' || newPostcode === oldPostcode) return [];
  const lines = (['address3', 'address4'] as const)
    .filter((col) => !(col in updates) || tidy(updates[col]) === tidy(stored[col]))
    .map((col) => ({ col, text: tidy(stored[col]) }))
    .filter((l) => l.text !== '');
  const namesOld = (text: string) => text.split(/[^0-9A-Za-z]+/).includes(oldPostcode);
  if (!lines.some((l) => namesOld(l.text))) return [];

  const storedTown = { city: tidy(stored.city), state: tidy(stored.customer_state) };
  const towns = [storedTown, ...await townsOfPostcode(sb, oldPostcode)];
  const states = new Set(towns.map((t) => canonicalizeMyState(t.state)).filter(Boolean));
  const isOldTown = (text: string) => {
    if (hasNonLatinText(text)) return false;
    const rest = text.replace(oldPostcode, ' ').replace(/[^0-9A-Za-z]+/g, ' ').replace(/ ?\bmalaysia$/i, '').trim();
    return states.has(canonicalizeMyState(rest))
      || towns.some((t) => repeatsTown(text, { postcode: oldPostcode, city: t.city, state: stateWords(t.state) }));
  };
  const old = lines.filter((l) => isOldTown(l.text));
  if (!old.some((l) => namesOld(l.text))) return [];
  const before = { address3: tidy(stored.address2), address4: tidy(stored.address3) };
  if (old.some((l) => fitMayHaveSplitStreetName(before[l.col], l.text, oldPostcode))) return [];
  for (const l of old) updates[l.col] = null;
  return old.map((l) => l.col);
}

/**
 * Fit a pending UPDATE's address, IN PLACE, when the change touches one.
 *
 * TOGETHER, and that is why this cannot sit in the route's field-map loop: a
 * line cannot be fitted on its own, because an over-long first line spills into
 * the second. A PATCH carrying only `address1` therefore needs the other three
 * AS STORED — merged, fitted, and all four written back — or the spill would
 * overwrite a line the caller never mentioned with nothing.
 *
 * A READ FAILURE LEAVES THE ADDRESS ALONE. Without the stored lines the merge
 * would blank what it cannot see. The value is still fitted on the way out by
 * `soInvoiceAddress`, so nothing over-long reaches the account book — the cost
 * of this branch is a stored line wider than 40, not a refused document. Not
 * writing beats writing something wrong.
 *
 * An address that already fits is stored exactly as typed, so a save that had
 * nothing to do with the address never re-flows one.
 *
 * A new postcode first drops the old town (`clearOldTownLines`), so the fit cannot
 * re-pack it. Returns the columns that dropped, for the audit trail.
 */
export async function fitAddressIfTouched(
  sb: Sb,
  c: Context<{ Bindings: Env; Variables: Variables }>,
  docNo: string,
  updates: Record<string, unknown>,
): Promise<string[]> {
  const touched = ADDRESS_COLS.some((col) => col in updates);
  if (!touched && !('postcode' in updates)) return [];
  const { data: held, error: heldErr } = await scopeToCompany(
    sb.from('mfg_sales_orders').select('address1, address2, address3, address4, postcode, city, customer_state').eq('doc_no', docNo), c,
  ).maybeSingle();
  if (heldErr) return [];
  const stored = (held ?? {}) as Record<string, string | null>;
  const cleared = await clearOldTownLines(sb, stored, updates);
  if (!touched) return cleared;
  const merged = ADDRESS_COLS.map((col) => (
    col in updates ? ((updates[col] as string | null) ?? null) : (stored[col] ?? null)
  ));
  Object.assign(updates, fitSoAddress(merged));
  return cleared;
}
