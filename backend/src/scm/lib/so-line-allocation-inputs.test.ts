import { describe, expect, it } from 'vitest';
import { changedSoLineKeys, updateAffectsAllocation } from './so-line-allocation-inputs';

describe('updateAffectsAllocation', () => {
  it('a remark-only or price-only change leaves the sweep input alone', () => {
    expect(updateAffectsAllocation(['remark'])).toBe(false);
    expect(updateAffectsAllocation(['unit_price_sen', 'total_sen', 'total_inc_sen', 'balance_sen', 'line_margin_sen'])).toBe(false);
    expect(updateAffectsAllocation(['description', 'description2', 'uom'])).toBe(false);
  });

  it.each(['qty', 'item_code', 'item_group', 'variants', 'cancelled', 'warehouse_id', 'line_delivery_date', 'line_delivery_date_overridden', 'stock_status'])(
    '%s feeds the sweep',
    (key) => expect(updateAffectsAllocation(['remark', key])).toBe(true),
  );

  it('an unknown key and an empty list sweep', () => {
    expect(updateAffectsAllocation(['some_new_column'])).toBe(true);
    expect(updateAffectsAllocation([])).toBe(true);
  });
});

describe('changedSoLineKeys', () => {
  const prev = { qty: 2, unit_price_sen: 1000, remark: 'a', variants: { size: 'Q' }, cancelled: false, line_delivery_date: null };

  it('a PATCH that re-sends the same qty and variants but a new remark changes only the remark', () => {
    const updates = { qty: 2, unit_price_sen: 1000, remark: 'b', variants: { size: 'Q' }, cancelled: false };
    expect(changedSoLineKeys(prev, updates)).toEqual(['remark']);
  });

  it('a changed qty or variants is reported', () => {
    expect(changedSoLineKeys(prev, { qty: 3 })).toEqual(['qty']);
    expect(changedSoLineKeys(prev, { variants: { size: 'K' } })).toEqual(['variants']);
  });

  it('a stored string compares equal to the number the handler writes', () => {
    expect(changedSoLineKeys({ qty: '2' }, { qty: 2 })).toEqual([]);
  });
});
