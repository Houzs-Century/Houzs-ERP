import { DO_ADDRESS_LINE_MAX } from '../shared/do-address-limit';
import { normalizePhone } from '../shared/phone';

type SoHead = Record<string, unknown>;

/** The address staff typed for the parcel of an SO that already has a DO or invoice. `name` and `phone`: the recipient, null = the SO's. */
export type TypedAddress = { name: string | null; phone: string | null; address1: string; address2: string | null; city: string; postcode: string; state: string };
/** `mfg_sales_orders.postage_address`: where this SO's parcels go when that is not the SO's own address (owner 2026-12-28). */
export type ParcelAddress = TypedAddress & { country: string | null };

/** The parts of a parcel address, named as the DO's columns. */
export const PARCEL_ADDRESS_PARTS = ['address1', 'address2', 'city', 'postcode', 'state'] as const;

/** PURE. The addresses of a Convert request by SO number, or null when they are not complete addresses of SOs it names. */
export function parseParcelAddresses(raw: unknown, docNos: readonly string[]): Map<string, TypedAddress> | null {
  if (raw === undefined || raw === null) return new Map();
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = new Map<string, TypedAddress>();
  for (const [docNo, value] of Object.entries(raw)) {
    if (!docNos.includes(docNo) || typeof value !== 'object' || value === null) return null;
    const given = value as Record<string, unknown>;
    if (PARCEL_ADDRESS_PARTS.some((k) => typeof given[k] !== 'string' && !(k === 'address2' && (given[k] === null || given[k] === undefined)))) return null;
    const part = (k: (typeof PARCEL_ADDRESS_PARTS)[number]) => ((given[k] as string | null | undefined) ?? '').trim();
    if (PARCEL_ADDRESS_PARTS.some((k) => k !== 'address2' && part(k) === '')) return null;
    const who = (k: 'name' | 'phone') => (typeof given[k] === 'string' && given[k].trim() !== '' ? given[k].trim() : null);
    const phone = who('phone');
    out.set(docNo, { name: who('name'), phone: normalizePhone(phone) ?? phone, address1: part('address1'), address2: part('address2') || null, city: part('city'), postcode: part('postcode'), state: part('state') });
  }
  return out;
}

/** PURE. Why a DO cannot take this typed address, or null. */
export function parcelLineTooLong(docNo: string, own: TypedAddress): string | null {
  const long = [own.address1, own.address2].findIndex((line) => (line?.length ?? 0) > DO_ADDRESS_LINE_MAX);
  return long < 0 ? null : `Address line ${long + 1} of ${docNo} is over ${DO_ADDRESS_LINE_MAX} characters. Shorten it first.`;
}

/** PURE. The SO header a parcel is made from: the SO's own, with the parcel address in place of the SO's address when there is one. */
export const withParcelAddress = (head: SoHead, own: ParcelAddress | null): SoHead => (own === null ? head : {
  ...head, address1: own.address1, address2: own.address2, address3: null, address4: null,
  city: own.city, postcode: own.postcode, customer_state: own.state, customer_country: own.country,
  debtor_name: own.name ?? head.debtor_name, phone: own.phone ?? head.phone,
});

/** PURE. The DO columns an SO edit must not copy onto a postage DO, because the parcel has its own. */
export const parcelOwnColumns = (own: ParcelAddress | null): ReadonlySet<string> =>
  new Set(own === null ? [] : [...PARCEL_ADDRESS_PARTS, ...(own.name ? ['debtor_name'] : []), ...(own.phone ? ['phone'] : [])]);

/** PURE. The parcel address as one line for the SO's history. */
export const parcelAddressText = (own: ParcelAddress | null): string | null =>
  (own === null ? null : [own.name, own.phone, own.address1, own.address2, own.postcode, own.city, own.state].filter(Boolean).join(', '));
