/** How a delivery order reaches the customer (Houzs-TMS decision D4). Same values, same order, as the enum scm.delivery_type. */
export const DELIVERY_TYPES = ['LORRY', 'POSTAGE'] as const;

/** One of {@link DELIVERY_TYPES}. */
export type DeliveryType = (typeof DELIVERY_TYPES)[number];

const POSTAGE: DeliveryType = 'POSTAGE';

/** True for a DO that goes by courier. An empty delivery type is a lorry DO. */
export function isPostageDo(row: { delivery_type?: string | null }): boolean {
  return row.delivery_type === POSTAGE;
}

/** The PostgREST `or` that keeps lorry DOs, those with an empty delivery type included. */
export const LORRY_DO_OR = `delivery_type.is.null,delivery_type.neq.${POSTAGE}`;

/**
 * Keep lorry DOs only, on a read of `delivery_orders`. For everything about the
 * company's own lorries, crews, trips, trip pay and 3PL bills (spx-03): a DO that
 * goes by courier must not show, count or be the "latest DO" there. The DO list,
 * DO detail, SO delivery status, stock and invoices read both kinds.
 */
export function lorryDosOnly<Q extends { or: (filter: string) => Q }>(q: Q): Q {
  return q.or(LORRY_DO_OR);
}

/** {@link lorryDosOnly} for hand-written SQL: `alias` is the delivery_orders alias. */
export const lorryDoSql = (alias: string): string => `${alias}.delivery_type IS DISTINCT FROM '${POSTAGE}'`;

/** The 409 for a write that would put a courier DO on a lorry, crew or 3PL bill. `what` completes "so it cannot ...". */
export function postageRefusal(doNumbers: ReadonlyArray<string | null | undefined>, what: string): { error: 'postage_do'; message: string; reason: string } {
  const named = [...new Set(doNumbers.filter((n): n is string => !!n))];
  const subject = named.length > 1 ? `${named.join(', ')} go` : `${named[0] ?? 'This delivery order'} goes`;
  const message = `${subject} by courier, so ${named.length > 1 ? 'they' : 'it'} cannot ${what}.`;
  return { error: 'postage_do', message, reason: message };
}
