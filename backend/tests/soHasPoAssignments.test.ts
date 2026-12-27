/* Owner 2026-11-19: Assigned SO follows MRP's record, and the "PO already
   generated" prompt names where each PO is going now. HC-PO-2611-143 / -256
   were raised for HC-SO-003726; MRP gave them to HC-SO-012294 / HC-SO-2611-174. */
import { describe, expect, it } from 'vitest';
import { mergeAssignments } from '../src/scm/routes/po-so-coverage';
import { assignmentOf, receiptOf } from '../src/scm/lib/so-has-po-assignments';

const SKU = 'AK-ULTIMATE MATT (SK)';
const none = { shipped: new Map(), reserved: new Map() };
const open = new Set([SKU]);
const stored = new Map([['AK-ULTIMATE MATT (SK)', [{ soDocNo: 'HC-SO-003726', deliveryDate: '2027-01-14', locked: true, source: 'linked' as const }]]]);
const mrp = new Map([['AK-ULTIMATE MATT (SK)', [{ soDocNo: 'HC-SO-012294', deliveryDate: '2026-12-14', locked: false, source: 'mrp' as const }]]]);

describe('Assigned SO follows MRP in both companies', () => {
  it('MRP outranks the raise-link; the raise-link stays as provenance', () => {
    const [o] = mergeAssignments([SKU], none, stored, mrp, new Set([SKU]), open);
    expect(o!.assignments.map((a) => a.soDocNo)).toEqual(['HC-SO-012294']);
    expect(o!.provenance.map((a) => a.soDocNo)).toEqual(['HC-SO-003726']);
  });
  it('with no MRP answer and units still to receive, the raise-link names the SO', () => {
    const [o] = mergeAssignments([SKU], none, stored, new Map(), new Set(), open);
    expect(o!.assignments.map((a) => a.soDocNo)).toEqual(['HC-SO-003726']);
  });
  it('received and free on the shelf: Stock, not the raise-link (owner 2026-12-01)', () => {
    expect(mergeAssignments([SKU], none, stored, new Map(), new Set(), new Set())).toEqual([]);
  });
});

describe('the prompt line: where the PO is going', () => {
  const hit = { soItemId: 'x', soDocNo: 'HC-SO-003726', itemCode: 'AK-ULTIMATE MATT (SK)', poNumber: 'HC-PO-2611-143' };
  it('given to another order', () => {
    const origins = mergeAssignments([SKU], none, stored, mrp, new Set(), open);
    expect(assignmentOf(origins, hit)).toEqual({ assignedTo: ['HC-SO-012294'], coversThisSo: false });
  });
  it('still covering this order', () => {
    const origins = mergeAssignments([SKU], none, stored, new Map(), new Set(), open);
    expect(assignmentOf(origins, hit)).toEqual({ assignedTo: ['HC-SO-003726'], coversThisSo: true });
  });
  it('no origin for the SKU: assigned to nobody', () => {
    expect(assignmentOf([], hit)).toEqual({ assignedTo: [], coversThisSo: false });
  });
});

describe('the prompt line: what the PO has received (2990-PO-2611-131)', () => {
  const rows = [
    { so_item_id: 'si-hr1', purchase_order_id: 'po-131', qty: 1, received_qty: 1 },
    { so_item_id: 'si-hr2', purchase_order_id: 'po-131', qty: 1, received_qty: 1 },
    { so_item_id: 'si-hr1', purchase_order_id: 'po-other', qty: 2, received_qty: 0 },
  ];
  it('sums only this line on this PO', () => {
    expect(receiptOf(rows, 'po-131', 'si-hr1')).toEqual({ orderedQty: 1, receivedQty: 1 });
  });
  it('no PO line found: unknown, not zero', () => {
    expect(receiptOf(rows, 'po-131', 'si-x')).toEqual({ orderedQty: null, receivedQty: null });
    expect(receiptOf(rows, undefined, 'si-hr1')).toEqual({ orderedQty: null, receivedQty: null });
  });
});
