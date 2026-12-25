import { expect, test } from 'vitest';
import { fakeSb } from '../lib/fake-postgrest';
import { loadPackingDay } from './trips';

const dayOf = async (date: string) => {
  const order = { company_id: 1, doc_no: 'HC-SO-900001', customer_delivery_date: '2026-12-22', amended_delivery_date: null };
  const shipment = (n: number, own: string | null) => ({
    id: `d${n}`, company_id: 1, do_number: `HC-DO-90000${n}`, status: 'LOADED', so_doc_no: order.doc_no,
    customer_delivery_date: '2026-12-22', amended_delivery_date: own,
  });
  const sb = fakeSb({
    trips: [], trip_stops: [], delivery_order_crew: [], warehouse_rack_movements: [], warehouse_racks: [], purchase_order_items: [], mfg_sales_order_items: [], lorries: [], drivers: [], warehouses: [],
    mfg_sales_orders: [order], delivery_orders: [shipment(1, null), shipment(2, '2026-12-29')],
    delivery_order_items: [1, 2].map((n) => ({ id: `i${n}`, company_id: 1, delivery_order_id: `d${n}`, line_no: 1, item_code: `ITEM-${n}`, item_group: 'accessory', qty: 1, so_item_id: null })),
  });
  const vars: Record<string, unknown> = { companyId: 1, allowedCompanyIds: [1], houzsUser: { id: 1, permissions: ['*'] } };
  const c = { get: (k: string) => vars[k] } as unknown as Parameters<typeof loadPackingDay>[1];
  const day = await loadPackingDay(sb, c, date, null, 'company');
  if ('error' in day) throw new Error(day.error);
  return day.dayDos.map((d) => d.do_number);
};

test('a delivery order with its own date is packed on that day only; the other stays on the order\'s day', async () => {
  expect(await dayOf('2026-12-22')).toEqual(['HC-DO-900001']);
  expect(await dayOf('2026-12-29')).toEqual(['HC-DO-900002']);
});
