import { describe, expect, it } from 'vitest';
import { adjustmentPoBatchError, creditAdjustmentReceipts, liveAdjustmentLines, poLineTakesVariant, type CreditPoLine } from './adjustment-po-receipts';

const RED = 'fabriccode=red';
const line = (poItemId: string, qty: number, receivedQty: number, variantKey = RED, poStatus = 'SUBMITTED'): CreditPoLine =>
  ({ poItemId, poNumber: 'HC-PO-1', poStatus, itemCode: 'BF', variantKey, qty, receivedQty });

describe('creditAdjustmentReceipts', () => {
  it('credits up to what each PO line still has outstanding; the rest is excess', () => {
    const c = creditAdjustmentReceipts([{ poNumber: 'HC-PO-1', itemCode: 'BF', variantKey: RED, qty: 5 }], [line('a', 2, 1), line('b', 3, 0)]);
    expect([...c.byPoItem]).toEqual([['a', 1], ['b', 3]]);
    expect(c.excess).toEqual([{ poNumber: 'HC-PO-1', itemCode: 'BF', variantKey: RED, qty: 1 }]);
  });
  it('skips another item, another variant, and a cancelled or draft PO', () => {
    const c = creditAdjustmentReceipts([{ poNumber: 'HC-PO-1', itemCode: 'BF', variantKey: RED, qty: 1 }], [
      { ...line('x', 1, 0), itemCode: 'CH' }, line('y', 1, 0, 'fabriccode=blue'), line('z', 1, 0, RED, 'CANCELLED'),
    ]);
    expect(c.byPoItem.size).toBe(0);
    expect(c.excess[0]?.qty).toBe(1);
  });
  it('a PO line with no variant takes any variant', () => {
    expect(poLineTakesVariant('', RED)).toBe(true);
    expect(poLineTakesVariant('FabricCode = Red', RED)).toBe(true);
    expect(poLineTakesVariant('fabriccode=blue', RED)).toBe(false);
    expect(creditAdjustmentReceipts([{ poNumber: 'HC-PO-1', itemCode: 'BF', variantKey: RED, qty: 1 }], [line('a', 1, 0, '')]).byPoItem.get('a')).toBe(1);
  });
  it('two adjustments share one line\'s outstanding', () => {
    const sa = { poNumber: 'HC-PO-1', itemCode: 'BF', variantKey: RED, qty: 1 };
    const c = creditAdjustmentReceipts([sa, sa], [line('a', 1, 0)]);
    expect(c.byPoItem.get('a')).toBe(1);
    expect(c.excess.map((e) => e.qty)).toEqual([1]);
  });
});

describe('adjustmentPoBatchError', () => {
  const pos = new Map([['HC-PO-2610-118', [{ itemCode: 'BF', variantKey: RED }]]]);
  const l = (batch_no: string | null, item_code = 'BF', variant_key: string | null = RED, qty = 1) => ({ item_code, variant_key, batch_no, qty });
  it('accepts the PO\'s own item and variant, a free label and a decrease line', () => {
    expect(adjustmentPoBatchError([l('HC-PO-2610-118'), l('PO-SAD-001'), l(null), l('HC-PO-9999-1', 'BF', RED, -1)], 'HC-', pos)).toBeNull();
  });
  it('refuses a PO that does not hold the item or its variant', () => {
    expect(adjustmentPoBatchError([l('HC-PO-2610-118', 'CH')], 'HC-', pos)).toMatch(/no line for this item/);
    expect(adjustmentPoBatchError([l('HC-PO-2610-118', 'BF', 'fabriccode=blue')], 'HC-', pos)).toMatch(/another variant/);
  });
  it('refuses this company\'s PO number that does not exist', () => {
    expect(adjustmentPoBatchError([l('HC-PO-2699-999')], 'HC-', pos)).toMatch(/no purchase order HC-PO-2699-999/);
  });
});

describe('liveAdjustmentLines (HC-0294)', () => {
  it('drops the lines of a cancelled adjustment, so it credits no PO line', () => {
    const lines = [{ stock_adjustment_id: 'sa-1', qty: 2 }, { stock_adjustment_id: 'sa-2', qty: 3 }];
    expect(liveAdjustmentLines(lines, ['sa-2'])).toEqual([{ stock_adjustment_id: 'sa-1', qty: 2 }]);
    expect(liveAdjustmentLines(lines, [])).toEqual(lines);
  });
});
