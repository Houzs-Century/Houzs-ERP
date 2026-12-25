
export type DeliveryState = 'none' | 'partial' | 'full';
export type SoLifecycle = 'none' | 'delivered' | 'invoiced' | 'returned';

export const TERMINAL: ReadonlySet<string> = new Set(['CANCELLED', 'CLOSED', 'ON_HOLD']);
const GOODS_ALL_OUT: ReadonlySet<string> = new Set(['DELIVERED', 'INVOICED']);

export type SoStatusDisplay = {
  label: string | null;
  classKey: string;
};

/**
 * The word an order shows. One that still owes goods reads Partially Delivered
 * even when its invoice is out: the invoice goes with the main goods and a small
 * free gift follows on a delivery of its own (owner 2026-12-21), so "Invoiced"
 * would tell staff there is nothing left to deliver. An order that is itself
 * DELIVERED owes no goods, at most a charge that is on no delivery.
 */
export function soStatusDisplay(
  status: string,
  deliveryState: DeliveryState | undefined,
  lifecycleState?: SoLifecycle,
): SoStatusDisplay {
  if (TERMINAL.has(status)) return { label: null, classKey: status };

  switch (lifecycleState) {
    case 'returned':
      return { label: 'Delivery Return', classKey: 'RETURNED' };
    case 'invoiced':
      if (deliveryState === 'partial' && !GOODS_ALL_OUT.has(status)) return { label: 'Partially Delivered', classKey: 'SHIPPED' };
      return { label: 'Invoiced', classKey: 'INVOICED' };
    case 'delivered':
      if (deliveryState === 'partial') return { label: 'Partially Delivered', classKey: 'SHIPPED' };
      return { label: 'Delivered', classKey: 'DELIVERED' };
    default:
      break;
  }

  if (deliveryState === 'partial') return { label: 'Partially Delivered', classKey: 'SHIPPED' };
  if (deliveryState === 'full') return { label: 'Delivered', classKey: 'DELIVERED' };

  return { label: null, classKey: status };
}
