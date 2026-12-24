import { otherPostcodes, repeatsTown } from '../shared/address-two-lines';
import { SO_ADDRESS_COLS, soDoAddress2 } from '../shared/so-after-do-edit';

type Row = Record<string, unknown>;

export type AddressCheckRefusal = {
  error: 'address_needs_check';
  message: string;
  docNo: string | null;
  address: string;
  postcode: string;
  city: string;
  /** Postcodes the address names instead of the Postcode field. */
  postcodes: string[];
  /** The old city the address still names, as text of the address. */
  oldCity: string | null;
};

const text = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();
const spaced = (v: unknown): string => ` ${text(v).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;
const linesOf = (so: Row): string[] => [so.address1, so.address2, so.address3, so.address4].map(text);
const townOf = (so: Row) => ({ postcode: text(so.postcode), city: text(so.city), state: text(so.customer_state) });

/** The city the order had before this edit, when its address still names it: in
 *  words, or as a line 3 / 4 that only repeated the old town ("Bangi" for Bandar
 *  Baru Bangi). Null when the city did not change. */
function oldCityIn(so: Row, before: Row): string | null {
  const [was, now] = [spaced(before.city), spaced(so.city)];
  if (was.trim() === '' || was === now) return null;
  const all = spaced(linesOf(so).join(' '));
  const left = now.trim() === '' ? all : all.replaceAll(now, ' | ');
  if (was !== spaced(so.customer_state) && left.includes(was)) return text(before.city);
  const repeated = linesOf(so).slice(2).find((l) =>
    spaced(l).trim() !== '' && !/^\d+$/.test(l) && repeatsTown(l, townOf(before)) && !repeatsTown(l, townOf(so)));
  return repeated ?? null;
}

/** Why staff must look at this address before it reaches a Delivery Order, or
 *  null (owner 2026-12-24): it names another postcode, or, for an order edited
 *  after its DO, the city it had in `before`. `before` is null for Convert to DO,
 *  which checks the postcode only. */
export function addressCheck(so: Row, before: Row | null, docNo: string | null): AddressCheckRefusal | null {
  const postcodes = otherPostcodes(linesOf(so), text(so.postcode));
  const oldCity = before ? oldCityIn(so, before) : null;
  if (postcodes.length === 0 && oldCity === null) return null;
  const why = postcodes.length > 0
    ? `the address has postcode ${postcodes.slice(0, 3).join(', ')}, but the Postcode field is ${text(so.postcode)}`
    : `the address still says ${oldCity}, but the city is ${text(so.city) || 'empty'}`;
  return {
    error: 'address_needs_check',
    message: `${docNo ? `${docNo}: ` : ''}${why}. Correct it, or confirm the address is correct.`,
    docNo,
    address: [text(so.address1), soDoAddress2(so) ?? ''].filter(Boolean).join(', '),
    postcode: text(so.postcode),
    city: text(so.city),
    postcodes,
    oldCity,
  };
}

/** Whether an edit touched anything `addressCheck` reads. */
export const addressTouched = (changedCols: ReadonlyArray<string>): boolean =>
  changedCols.some((col) => SO_ADDRESS_COLS.includes(col));
