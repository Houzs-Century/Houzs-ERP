import { addressLineTwoView } from '../shared/address-two-lines';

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

/**
 * Address line 2 of the DO: the SO's lines 2, 3 and 4 as the SO form shows them
 * (owner 2026-11-18, two lines everywhere), so no part of the address is lost.
 */
export const doAddress2 = (head: SoHead): string | null =>
  text(addressLineTwoView(text(head.address2), text(head.address3), text(head.address4),
    { postcode: text(head.postcode), city: text(head.city), state: text(head.customer_state) }));

/** The address fields of one SO header. */
export function soAddressOf(head: SoHead): SoAddress {
  return {
    soNumber: String(head.doc_no),
    customerName: text(head.debtor_name),
    phone: text(head.phone),
    address1: text(head.address1),
    address2: doAddress2(head),
    city: text(head.city),
    state: text(head.customer_state),
    postcode: text(head.postcode),
  };
}

const placeKey = (a: SoAddress): string =>
  [a.address1, a.address2, a.city, a.state, a.postcode].join(' ').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\p{N}+/gu, '#$&').replaceAll(' ', '');

/**
 * True when the SOs do not all give the same place. Letter case, spaces and
 * punctuation do not count (owner, 2026-12-23), but two numbers stay two numbers:
 * unit 1-12 is not unit 11-2. Name and phone are not compared.
 * A different spelling of one place is still "different": staff decide.
 */
export function addressesDiffer(addresses: readonly SoAddress[]): boolean {
  return new Set(addresses.map(placeKey)).size > 1;
}
