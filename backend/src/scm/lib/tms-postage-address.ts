import { DO_ADDRESS_LINE_MAX } from '../shared/do-address-limit';
import { soDoAddress2Unasked } from '../shared/so-after-do-edit';
import type { PostageParcel } from './tms-postage-drafts-parse';
import { refuse, type PostageDraftRefusal } from './tms-postage-refusal';

type SoHead = Record<string, unknown>;

/** One SO's delivery address as the 409 `addresses_differ` answer lists it. */
export type SoAddress = {
  soNumber: string;
  customerName: string | null;
  phone: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postcode: string | null;
};

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** The address fields of one SO header. */
export function soAddressOf(head: SoHead): SoAddress {
  return {
    soNumber: String(head.doc_no),
    customerName: text(head.debtor_name),
    phone: text(head.phone),
    address1: text(head.address1),
    address2: soDoAddress2Unasked(head),
    city: text(head.city),
    state: text(head.customer_state),
    postcode: text(head.postcode),
  };
}

/** The address lines, city and state as one line, the way the TMS joins them for the courier. Null when there is none. */
export const addressTextOf = (a: SoAddress): string | null =>
  [a.address1, a.address2, a.city, a.state].map((part) => part?.trim() ?? '').filter((part) => part !== '').join(', ') || null;

const placeKey = (a: SoAddress): string =>
  [a.address1, a.address2, a.city, a.state, a.postcode].join(' ').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\p{N}+/gu, '#$&').replaceAll(' ', '');

/**
 * True when the SOs do not all give the same place. Letter case, spaces and
 * punctuation do not count, but two numbers stay two numbers (owner, 2026-12-24):
 * unit 1-12 is not unit 11-2. Name and phone are not compared.
 * A different spelling of one place is still "different": staff decide.
 */
export function addressesDiffer(addresses: readonly SoAddress[]): boolean {
  return new Set(addresses.map(placeKey)).size > 1;
}

/** The SO whose name, phone and address the DO of this parcel uses, or why there is none. */
export function addressHeadOf(parcel: PostageParcel, parcelIndex: number, docNos: readonly string[], heads: ReadonlyMap<string, SoHead>): { ok: true; head: SoHead } | PostageDraftRefusal {
  if (parcel.addressSoNumber !== null && !docNos.includes(parcel.addressSoNumber)) {
    return refuse(400, 'invalid_body', `parcels[${parcelIndex}].addressSoNumber is not an SO of this parcel`, { parcelIndex });
  }
  const addresses = docNos.map((d) => soAddressOf(heads.get(d)!));
  if (parcel.addressSoNumber === null && addressesDiffer(addresses)) {
    return refuse(409, 'addresses_differ', `The SOs in this parcel have different addresses: ${docNos.join(', ')}. Check whether they are the same place.`, { parcelIndex, addresses });
  }
  const head = heads.get(parcel.addressSoNumber ?? docNos[0]!)!;
  const to = soAddressOf(head);
  const missing = [
    ...(to.customerName ? [] : ['customer name']), ...(to.phone ? [] : ['phone number']),
    ...(to.address1 || to.address2 ? [] : ['address']), ...(to.postcode ? [] : ['postcode']),
  ];
  if (missing.length > 0) return refuse(409, 'contact_missing', `${to.soNumber} has no ${missing.join(', ')}. Add it on the SO first.`, { parcelIndex });
  const long = [to.address1, to.address2].findIndex((line) => (line?.length ?? 0) > DO_ADDRESS_LINE_MAX);
  if (long >= 0) return refuse(409, 'address_too_long', `Address line ${long + 1} of ${to.soNumber} is over ${DO_ADDRESS_LINE_MAX} characters. Shorten it on the SO first.`, { parcelIndex });
  return { ok: true, head };
}
