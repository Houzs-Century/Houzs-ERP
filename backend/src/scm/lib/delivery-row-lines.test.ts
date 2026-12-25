import { describe, expect, it } from 'vitest';
import { rowLines } from './delivery-row-lines';

const lines = [{ id: 'sofa', qty: 2 }, { id: 'lamp', qty: 1 }];
const doLines = [{ delivery_order_id: 'a', so_item_id: 'sofa', qty: 1 }, { delivery_order_id: 'b', so_item_id: 'sofa', qty: 1 }];

describe('the goods a split row opens to', () => {
  it('shows a delivery order only its own goods and quantity', () => {
    expect(rowLines(lines, doLines, 'a')).toEqual([{ id: 'sofa', qty: 1 }]);
  });
  it('shows Balance only what is on no delivery order', () => {
    expect(rowLines(lines, doLines, 'BALANCE')).toEqual([{ id: 'lamp', qty: 1 }]);
  });
  it('answers the whole order when the delivery order is not linked to its lines', () => {
    expect(rowLines(lines, [{ delivery_order_id: 'c', so_item_id: null, qty: 1 }], 'c')).toEqual(lines);
  });
});
