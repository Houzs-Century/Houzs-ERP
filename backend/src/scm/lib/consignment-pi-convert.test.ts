import { describe, expect, it } from 'vitest';
import { planConsignmentPi, type ReceiveItemPrice } from './consignment-pi-convert';
import type { ConsignmentSoldRow } from './consignment-sold-trace';

const row = (p: Partial<ConsignmentSoldRow> & Pick<ConsignmentSoldRow, 'key'>): ConsignmentSoldRow => ({
  deliveryOrderId: 'do-1', doNumber: 'HC-DO-1', doStatus: 'DELIVERED', soDocNo: 'HC-SO-1', customerName: 'C', shippedAt: '2026-12-01',
  itemCode: 'BF', variantKey: '', variantLabel: null, qtyShipped: 2, qtyReturned: 0, qtySold: 2, qtyBilled: 0, qtyToBill: p.qtySold ?? 2,
  receiveId: 'r-1', receiveNumber: 'HC-PCR-1', receiveItemId: 'ri-1', pcOrderId: 'o-1', pcOrderNo: 'HC-PCO-1', pcOrderItemId: 'oi-1',
  supplierId: 'sup-1', supplierCode: 'S', supplierName: 'Supplier', status: 'TO_BILL', supplierInvoiceNo: null, invoicedAt: null, ...p,
});
const prices = new Map<string, ReceiveItemPrice>([
  ['ri-1', { id: 'ri-1', item_code: 'BF', material_name: 'Bed frame', unit_price_sen: 50000, item_group: 'bedframe', variants: null }],
]);

describe('planConsignmentPi', () => {
  it('one line per PC Receive line at its price, quantity = sold net of returns', () => {
    const plan = planConsignmentPi([row({ key: 'a' }), row({ key: 'b', deliveryOrderId: 'do-2', doNumber: 'HC-DO-2', qtySold: 1 })], ['a', 'b'], prices);
    expect(plan.ok && plan.lines).toEqual([{ itemCode: 'BF', materialName: 'Bed frame', qty: 3, unitPriceSen: 50000, itemGroup: 'bedframe', variants: null, notes: 'Consignment sold: HC-PCR-1 / HC-DO-1, HC-PCR-1 / HC-DO-2' }]);
    expect(plan.ok && plan.supplierId).toBe('sup-1');
  });
  it('refuses a row already invoiced or returned, so nothing is billed twice', () => {
    expect(planConsignmentPi([row({ key: 'a', status: 'INVOICED' })], ['a'], prices)).toMatchObject({ ok: false, body: { error: 'not_to_bill' } });
    expect(planConsignmentPi([row({ key: 'a', status: 'RETURNED', qtySold: 0 })], ['a'], prices)).toMatchObject({ ok: false, body: { error: 'not_to_bill' } });
  });
  it('bills only the part a receive-line invoice has not already covered', () => {
    const plan = planConsignmentPi([row({ key: 'a', qtySold: 2, qtyBilled: 1, qtyToBill: 1 })], ['a'], prices);
    expect(plan.ok && plan.lines[0]!.qty).toBe(1);
  });
  it('refuses two suppliers, a vanished row, and a row with no PC Receive line', () => {
    expect(planConsignmentPi([row({ key: 'a' }), row({ key: 'b', supplierId: 'sup-2' })], ['a', 'b'], prices)).toMatchObject({ ok: false, body: { error: 'one_supplier' } });
    expect(planConsignmentPi([row({ key: 'a' })], ['a', 'gone'], prices)).toMatchObject({ ok: false, body: { error: 'rows_changed' } });
    expect(planConsignmentPi([row({ key: 'a', receiveItemId: null })], ['a'], prices)).toMatchObject({ ok: false, body: { error: 'receive_line_unknown' } });
  });
});
