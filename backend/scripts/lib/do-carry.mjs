import { soDoAddress2Unasked } from '../../src/scm/shared/so-after-do-edit.ts';
import { clean, vacant } from './customer-block.mjs';

/**
 * The delivery order's customer block, and the sales-order column that answers
 * each field. `[doColumn, soColumn]`, or `[doColumn, null, fn]` where the SO
 * needs assembling.
 *
 * address2 is the live converters' own rule (`soDoAddress2Unasked`, PR 6796), so a DO
 * they left without an old town is not a gap to fill. Its own module because that
 * rule is TypeScript: run it with tsx, as run-script.yml does.
 */
export const DO_CARRY = [
  ['phone', (s) => s.phone],
  ['email', (s) => s.email],
  ['customer_type', (s) => s.customer_type],
  ['building_type', (s) => s.building_type],
  ['address1', (s) => s.address1],
  ['address2', (s) => soDoAddress2Unasked(s)],
  ['city', (s) => s.city],
  ['state', (s) => s.customer_state],
  ['customer_state', (s) => s.customer_state],
  ['postcode', (s) => s.postcode],
  ['customer_country', (s) => s.customer_country],
  ['emergency_contact_name', (s) => s.emergency_contact_name],
  ['emergency_contact_phone', (s) => s.emergency_contact_phone],
  ['emergency_contact_relationship', (s) => s.emergency_contact_relationship],
];

/**
 * What a delivery order's blank fields are filled with: its sales order first,
 * then the account book. The book answers an address line only when the sales
 * order has no address at all: a line 2 the order leaves empty is an answer (its
 * old town was left out), and the book may still hold the old street (PR 6796).
 */
export function fillCustomerBlock(deliveryOrder, parent, fromBook) {
  const set = {};
  let usedParent = false;
  let usedBook = false;
  const parentHasAddress = parent != null
    && [parent.address1, parent.address2, parent.address3, parent.address4].some((l) => !vacant(l));
  for (const [col, pick] of DO_CARRY) {
    if (!vacant(deliveryOrder[col])) continue;
    const fromParent = parent ? clean(pick(parent)) : null;
    if (fromParent !== null) { set[col] = fromParent; usedParent = true; continue; }
    if (parentHasAddress && (col === 'address1' || col === 'address2')) continue;
    const answer = fromBook ? clean(pick(fromBook)) : null;
    if (answer !== null) { set[col] = answer; usedBook = true; }
  }
  return { set, usedParent, usedBook };
}
