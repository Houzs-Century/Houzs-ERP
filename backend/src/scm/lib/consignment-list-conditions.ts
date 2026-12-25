import type { ConditionTarget } from './list-column-conditions';

const text = (cols: readonly string[]): Record<string, ConditionTarget> =>
  Object.fromEntries(cols.map((col) => [col, { kind: 'text', col } as const]));

/** Consignment Notes grid column key -> where its conditions run on the server. */
export const CN_CONDITION_TARGETS: Readonly<Record<string, ConditionTarget>> = {
  do_number: { kind: 'doc', cols: ['do_number'] },
  do_date: { kind: 'date', col: 'do_date' },
  ...text(['debtor_name', 'sales_location', 'customer_so_no', 'venue', 'driver_name', 'phone', 'address1', 'debtor_code', 'email']),
};

/** Consignment Orders grid column key -> where its conditions run on the server. */
export const CO_CONDITION_TARGETS: Readonly<Record<string, ConditionTarget>> = {
  doc_no: { kind: 'doc', cols: ['doc_no'] },
  so_date: { kind: 'date', col: 'so_date' },
  ...text(['debtor_name', 'sales_location', 'customer_so_no', 'venue', 'phone', 'address1', 'po_doc_no', 'debtor_code']),
};

/** Consignment Returns grid column key -> where its conditions run on the server. */
export const CR_CONDITION_TARGETS: Readonly<Record<string, ConditionTarget>> = {
  return_number: { kind: 'doc', cols: ['return_number'] },
  return_date: { kind: 'date', col: 'return_date' },
  ...text(['debtor_name', 'sales_location', 'reason', 'customer_so_no', 'venue', 'phone', 'address1', 'address2', 'city', 'postcode', 'debtor_code', 'email', 'note']),
};
