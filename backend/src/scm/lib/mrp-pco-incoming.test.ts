import { describe, expect, it } from 'vitest';
import { pcoIncomingRows, type PcoIncomingRow } from './mrp-pco-incoming';

const row = (p: Partial<PcoIncomingRow> & { status?: string; location?: string | null }): PcoIncomingRow => ({
  item_code: 'BF', item_group: 'bedframe', variants: null, qty: 3, received_qty: 0, delivery_date: '2026-12-20',
  supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
  warehouse_id: 'wh-x', so_item_id: null,
  po: {
    po_number: 'HC-PCO-2612-001', status: p.status ?? 'SUBMITTED', expected_at: null,
    supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    purchase_location_id: p.location ?? null, supplier_id: 'sup-1',
  },
  ...p,
});

describe('pcoIncomingRows: open PC Order lines are incoming supply for their own warehouse', () => {
  it('keeps submitted and partly received orders with units still to come', () => {
    const out = pcoIncomingRows([
      row({ status: 'SUBMITTED' }),
      row({ status: 'PARTIALLY_RECEIVED', received_qty: 1 }),
      row({ status: 'RECEIVED', received_qty: 0 }),
      row({ status: 'CANCELLED' }),
      row({ status: 'SUBMITTED', received_qty: 3 }),
    ]);
    expect(out.map((r) => [r.po?.status, r.qty - (r.received_qty ?? 0)])).toEqual([['SUBMITTED', 3], ['PARTIALLY_RECEIVED', 2]]);
  });
  it('counts for the line warehouse, else the order purchase location, never another warehouse', () => {
    expect(pcoIncomingRows([row({ warehouse_id: 'wh-x', location: 'wh-y' })])[0]?.warehouse_id).toBe('wh-x');
    expect(pcoIncomingRows([row({ warehouse_id: null, location: 'wh-y' })])[0]?.warehouse_id).toBe('wh-y');
    expect(pcoIncomingRows([row({ warehouse_id: null, location: null })])[0]?.warehouse_id).toBeNull();
  });
  it('is pooled supply: it carries no sales order line', () => {
    expect(pcoIncomingRows([row({ so_item_id: 'line-1' })])[0]?.so_item_id).toBeNull();
  });
});
