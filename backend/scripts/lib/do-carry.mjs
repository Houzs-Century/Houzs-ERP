import { soDoAddress2 } from '../../src/scm/shared/so-after-do-edit.ts';

/**
 * The delivery order's customer block, and the sales-order column that answers
 * each field. `[doColumn, soColumn]`, or `[doColumn, null, fn]` where the SO
 * needs assembling.
 *
 * address2 is the live converters' own rule (`soDoAddress2`, PR 6796), so a DO
 * they left without an old town is not a gap to fill. Its own module because that
 * rule is TypeScript: run it with tsx, as run-script.yml does.
 */
export const DO_CARRY = [
  ['phone', (s) => s.phone],
  ['email', (s) => s.email],
  ['customer_type', (s) => s.customer_type],
  ['building_type', (s) => s.building_type],
  ['address1', (s) => s.address1],
  ['address2', (s) => soDoAddress2(s)],
  ['city', (s) => s.city],
  ['state', (s) => s.customer_state],
  ['customer_state', (s) => s.customer_state],
  ['postcode', (s) => s.postcode],
  ['customer_country', (s) => s.customer_country],
  ['emergency_contact_name', (s) => s.emergency_contact_name],
  ['emergency_contact_phone', (s) => s.emergency_contact_phone],
  ['emergency_contact_relationship', (s) => s.emergency_contact_relationship],
];
