import { describe, expect, it } from 'vitest';
import { canAmend, nextAmendmentStatus, planOrderChanges, type AmendLine, type OrderItem } from './product-request-amendment';

const LINE_NO: Record<string, number> = { a: 1, b: 2 };
const line = (id: 'a' | 'b', item_code: string, qty: number, unit_price_sen: number | null = 1000): AmendLine =>
  ({ id, line_no: LINE_NO[id], item_code, qty, unit_price_sen, remarks: null });
const item = (id: string, item_code: string, qty: number, unit_price_sen = 1000): OrderItem => ({ id, item_code, qty, unit_price_sen });

describe('canAmend', () => {
  it('opens an approved or issued request only', () => {
    expect(canAmend('APPROVED')).toBe(true);
    expect(canAmend('PCO_ISSUED')).toBe(true);
    expect(canAmend('PO_ISSUED')).toBe(true);
    expect(canAmend('REQUESTED')).toBe(false);
    expect(canAmend('REJECTED')).toBe(false);
    expect(canAmend('CLOSED')).toBe(false);
  });
});

describe('nextAmendmentStatus', () => {
  it('moves a waiting amendment once', () => {
    expect(nextAmendmentStatus('REQUESTED', 'approve')).toBe('APPROVED');
    expect(nextAmendmentStatus('REQUESTED', 'reject')).toBe('REJECTED');
    expect(nextAmendmentStatus('REQUESTED', 'withdraw')).toBe('WITHDRAWN');
    expect(nextAmendmentStatus('APPROVED', 'reject')).toBeNull();
    expect(nextAmendmentStatus('WITHDRAWN', 'approve')).toBeNull();
  });
});

describe('planOrderChanges', () => {
  const plan = (oldLines: AmendLine[], newLines: AmendLine[], orderItems: OrderItem[]) =>
    planOrderChanges({ oldLines, newLines, orderItems, orderNo: 'PCO-2612-001' });

  it('changes the qty of the matching order line', () => {
    expect(plan([line('a', 'SOFA-1', 2)], [line('a', 'SOFA-1', 5)], [item('i1', 'SOFA-1', 2)]))
      .toEqual({ ok: true, ops: [{ kind: 'update', itemId: 'i1', qty: 5, unitPriceSen: 1000 }] });
  });

  it('removes the order line of a removed request line', () => {
    expect(plan([line('a', 'SOFA-1', 2), line('b', 'BED-1', 1)], [line('a', 'SOFA-1', 2)], [item('i1', 'SOFA-1', 2), item('i2', 'BED-1', 1)]))
      .toEqual({ ok: true, ops: [{ kind: 'remove', itemId: 'i2' }] });
  });

  it('adds an order line at price 0 for the Purchaser to price', () => {
    const added: AmendLine = { id: null, line_no: null, item_code: 'CHAIR-9', qty: 3, unit_price_sen: null, remarks: 'grey' };
    expect(plan([line('a', 'SOFA-1', 2)], [line('a', 'SOFA-1', 2), added], [item('i1', 'SOFA-1', 2)]))
      .toEqual({ ok: true, ops: [{ kind: 'add', itemCode: 'CHAIR-9', qty: 3, unitPriceSen: 0, remarks: 'grey' }] });
  });

  it('matches the second line of a code to the second order line of that code', () => {
    expect(plan(
      [line('a', 'SOFA-1', 1), line('b', 'SOFA-1', 2)],
      [line('a', 'SOFA-1', 1), line('b', 'SOFA-1', 4, 900)],
      [item('i1', 'SOFA-1', 1), item('i2', 'SOFA-1', 2)],
    )).toEqual({ ok: true, ops: [{ kind: 'update', itemId: 'i2', qty: 4, unitPriceSen: 900 }] });
  });

  it('refuses a changed line the order has no line for, naming the line', () => {
    const r = plan([line('a', 'SOFA-1', 1), line('b', 'BED-1', 1)], [line('a', 'SOFA-1', 1), line('b', 'BED-1', 2)], [item('i1', 'SOFA-1', 1)]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.message).toBe('Line 2 of the product request has no matching line on PCO-2612-001 — amend PCO-2612-001 directly.');
  });

  it('leaves unchanged lines alone, even when the order has no line for them', () => {
    expect(plan([line('a', 'SOFA-1', 1), line('b', 'BED-1', 1)], [line('a', 'SOFA-1', 1), line('b', 'BED-1', 1)], [item('i1', 'SOFA-1', 7, 50)]))
      .toEqual({ ok: true, ops: [] });
  });
});

describe('planOrderChanges with duplicate SKUs', () => {
  const plan = (oldLines: AmendLine[], newLines: AmendLine[], orderItems: OrderItem[]) => planOrderChanges({ oldLines, newLines, orderItems, orderNo: 'PC-1' });
  it('matches a duplicate SKU by quantity, not by order position', () => {
    const result = plan(
      [line('a', 'SOFA-1', 2), line('b', 'SOFA-1', 5)],
      [line('a', 'SOFA-1', 3), line('b', 'SOFA-1', 5)],
      [item('i1', 'SOFA-1', 5), item('i2', 'SOFA-1', 2)],
    );
    expect(result).toEqual({ ok: true, ops: [{ kind: 'update', itemId: 'i2', qty: 3, unitPriceSen: 1000 }] });
  });

});

describe('planOrderChanges with compartment lines', () => {
  const plan = (oldLines: AmendLine[], newLines: AmendLine[], orderItems: OrderItem[]) => planOrderChanges({ oldLines, newLines, orderItems, orderNo: 'PCO-2611-015' });

  it('removes every compartment line of a removed request line', () => {
    expect(plan(
      [line('a', '5576', 2)],
      [],
      [item('i1', '5576-L(RHF)', 1), item('i2', '5576-2A(LHF)', 1)],
    )).toEqual({ ok: true, ops: [{ kind: 'remove', itemId: 'i1' }, { kind: 'remove', itemId: 'i2' }] });
  });

  it('still pairs an exact code and leaves its compartment lines alone', () => {
    expect(plan(
      [line('a', '5576', 2)],
      [line('a', '5576', 3)],
      [item('i1', '5576', 2), item('i2', '5576-L(RHF)', 1)],
    )).toEqual({ ok: true, ops: [{ kind: 'update', itemId: 'i1', qty: 3, unitPriceSen: 1000 }] });
  });

  it('does not pair a longer code that starts with the same digits', () => {
    expect(plan([line('a', '5576', 2)], [line('a', '5576', 3)], [item('i1', '55761', 1)]))
      .toMatchObject({ ok: false, refusal: { error: 'order_line_unmatched' } });
  });

  it('does not pair a different product in the same family', () => {
    expect(plan([line('a', '5576', 2)], [line('a', '5576', 3)], [item('i1', '5577-L', 1)]))
      .toMatchObject({ ok: false, refusal: { error: 'order_line_unmatched' } });
  });

  it('refuses a qty change on a line that spans compartments, rather than guessing the split', () => {
    expect(plan(
      [line('a', '5576', 2)],
      [line('a', '5576', 3)],
      [item('i1', '5576-L(RHF)', 1), item('i2', '5576-2A(LHF)', 1)],
    )).toMatchObject({ ok: false, refusal: { error: 'order_line_unmatched' } });
  });
});

describe('matchOrderItems fallback', () => {
  it('gives an exact-quantity match priority over a lone-item fallback', () => {
    const result = planOrderChanges({
      oldLines: [line('a', 'A', 2), line('b', 'A', 3)],
      newLines: [line('a', 'A', 4), line('b', 'A', 3)],
      orderItems: [item('x', 'A', 3)],
      orderNo: 'PC-1',
    });
    expect(result).toMatchObject({ ok: false, refusal: { error: 'order_line_unmatched' } });
  });
});
