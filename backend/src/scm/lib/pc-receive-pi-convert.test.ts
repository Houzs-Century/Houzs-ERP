import { describe, expect, it } from 'vitest';
import { outstandingPcReceiveItems, planPcReceivePi, receiveLineMarkKey, type OutstandingPcReceiveItem } from './pc-receive-pi-convert';
import type { ReceiveLineSummary, TraceReceive } from './consignment-sold-trace';

const RCV: TraceReceive = {
  id: 'rcv-1', receive_number: '2990-PCR-2611-001', pc_order_id: 'pco-1', pc_order_no: '2990-PCO-2610-021',
  supplier_id: 'sup-1', received_at: '2026-11-03', status: 'POSTED',
  items: [{ id: 'ri-1', item_code: 'KABBIN-L(RHF)', pc_order_item_id: 'oi-1', qty_accepted: 3, variant_label: null }],
};
const line = (over: Partial<ReceiveLineSummary> = {}): ReceiveLineSummary => ({
  receiveItemId: 'ri-1', receiveId: 'rcv-1', pcOrderItemId: 'oi-1', itemCode: 'KABBIN-L(RHF)',
  received: 3, sold: 1, returnedToSupplier: 0, withUs: 2, billed: 0, toBill: 1, billable: 3, ...over,
});
const sup = new Map([['sup-1', { code: 'S1', name: 'Supplier One' }]]);
const det = new Map([['ri-1', { id: 'ri-1', material_name: 'Kabbin', description: null, unit_price_sen: 120000, item_group: 'sofa', variants: null }]]);
const heads = new Map([['rcv-1', { currency: 'MYR' }]]);

const out = (l: ReceiveLineSummary[], receives: TraceReceive[] = [RCV]): OutstandingPcReceiveItem[] =>
  outstandingPcReceiveItems(receives, l, [], sup, det, heads);

describe('outstandingPcReceiveItems', () => {
  it('lists a line with sold units not billed yet; To Bill is that quantity', () => {
    expect(out([line()])[0]).toMatchObject({ receiveNumber: '2990-PCR-2611-001', supplierName: 'Supplier One', unitPriceSen: 120000, toBill: 1, billable: 3 });
  });
  it('lists an unsold line and a fully billed line with To Bill 0, for the picker to grey', () => {
    expect(out([line({ sold: 0, toBill: 0 })])[0]).toMatchObject({ sold: 0, toBill: 0 });
    expect(out([line({ billed: 1, billable: 2, toBill: 0 })])[0]).toMatchObject({ billed: 1, toBill: 0 });
  });
  it('drops a cancelled receive and a line returned to the supplier in full', () => {
    expect(out([line()], [{ ...RCV, status: 'CANCELLED' }])).toHaveLength(0);
    expect(out([line({ returnedToSupplier: 3, withUs: 0, toBill: 0, billable: 0 })])).toHaveLength(0);
  });
  it('an unsold line listed for display can still not be billed', () => {
    expect(planPcReceivePi(out([line({ sold: 0, toBill: 0 })]), [{ receiveItemId: 'ri-1', qty: 1 }])).toMatchObject({ ok: false, body: { error: 'nothing_to_bill' } });
  });
});

describe('planPcReceivePi', () => {
  const items = out([line({ sold: 3, billed: 1, billable: 2, toBill: 2 })]);
  it('bills only sold units not billed yet, never more (owner 2026-12-08)', () => {
    expect(planPcReceivePi(items, [{ receiveItemId: 'ri-1', qty: 2 }])).toMatchObject({ ok: true, supplierId: 'sup-1', lines: [{ qty: 2, unitPriceSen: 120000 }] });
    expect(planPcReceivePi(items, [{ receiveItemId: 'ri-1', qty: 3 }])).toMatchObject({ ok: false, status: 409, body: { error: 'over_to_bill' } });
  });
  it('a line already billed in full cannot be billed a second time', () => {
    const billed = out([line({ sold: 1, billed: 1, billable: 2, toBill: 0 })]);
    expect(planPcReceivePi(billed, [{ receiveItemId: 'ri-1', qty: 1 }])).toMatchObject({ ok: false, body: { error: 'nothing_to_bill' } });
  });
  it('refuses a zero, fractional or duplicate pick, and a line with nothing left', () => {
    expect(planPcReceivePi(items, [{ receiveItemId: 'ri-1', qty: 0 }])).toMatchObject({ ok: false, body: { error: 'bad_qty' } });
    expect(planPcReceivePi(items, [{ receiveItemId: 'ri-1', qty: 1.5 }])).toMatchObject({ ok: false, body: { error: 'bad_qty' } });
    expect(planPcReceivePi(items, [{ receiveItemId: 'ri-1', qty: 1 }, { receiveItemId: 'ri-1', qty: 1 }])).toMatchObject({ ok: false, body: { error: 'duplicate_line' } });
    expect(planPcReceivePi(items, [{ receiveItemId: 'gone', qty: 1 }])).toMatchObject({ ok: false, body: { error: 'nothing_to_bill' } });
  });
  it('refuses two suppliers in one invoice', () => {
    const two = [...items, { ...items[0]!, receiveItemId: 'ri-2', supplierId: 'sup-2' }];
    expect(planPcReceivePi(two, [{ receiveItemId: 'ri-1', qty: 1 }, { receiveItemId: 'ri-2', qty: 1 }])).toMatchObject({ ok: false, body: { error: 'one_supplier' } });
  });
  it('a receive-line mark key is unique per line and invoice', () => {
    expect(receiveLineMarkKey('ri-1', 'pi-1')).toBe('rcvitem|ri-1|pi-1');
  });
});
