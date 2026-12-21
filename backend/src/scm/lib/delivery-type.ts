/** How a delivery order reaches the customer (Houzs-TMS decision D4). Same values, same order, as the enum scm.delivery_type. */
export const DELIVERY_TYPES = ['LORRY', 'POSTAGE'] as const;

/** One of {@link DELIVERY_TYPES}. */
export type DeliveryType = (typeof DELIVERY_TYPES)[number];
