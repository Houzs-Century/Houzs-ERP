import { describe, expect, test } from 'vitest';
import { coverUnownedFromStockPos, poCoverByLine, stockPoCoverRefusal, type StockPoSupply, type UnownedLine } from './unowned-incoming-cover';

const line = (id: string, over: Partial<UnownedLine> = {}): UnownedLine => ({
  id, docNo: `SO-${id}`, deliveryDate: '2027-01-10', itemCode: 'CODY-1A', variantKey: 'fabriccode=red', warehouseId: 'KL', need: 1, onHand: 0, setKey: null, ...over,
});
const po = (poNumber: string, qtyLeft: number, over: Partial<StockPoSupply> = {}): StockPoSupply => ({
  poNumber, eta: '2026-12-30', qtyLeft, supplierId: null, warehouseId: 'KL', itemCode: 'CODY-1A', variantKey: 'fabriccode=red', ...over,
});

describe('coverUnownedFromStockPos', () => {
  test('matches on the canonical variant and spends the supply in place', () => {
    const supply = [po('PO-1', 2, { variantKey: 'fabriccode=RED' })];
    const out = coverUnownedFromStockPos([line('a')], supply);
    expect(out.get('a')).toMatchObject({ qty: 1, poNumber: 'PO-1' });
    expect(supply[0]!.qtyLeft).toBe(1);
  });

  test('earliest PO first; a line spanning two POs names the first', () => {
    const out = coverUnownedFromStockPos([line('a', { need: 3 })], [po('PO-LATE', 5, { eta: '2027-01-20' }), po('PO-EARLY', 1, { eta: '2026-12-20' })]);
    expect(out.get('a')).toMatchObject({ qty: 3, poNumber: 'PO-EARLY' });
  });

  test('a sofa set takes one PO for every module or nothing', () => {
    const set = (id: string, code: string) => line(id, { itemCode: code, setKey: 'KL|SO-1|CODY' });
    const split = coverUnownedFromStockPos([set('m1', 'CODY-1A'), set('m2', 'CODY-2S')], [po('PO-A', 1), po('PO-B', 1, { itemCode: 'CODY-2S' })]);
    expect(split.size).toBe(0);
    const whole = coverUnownedFromStockPos([set('m1', 'CODY-1A'), set('m2', 'CODY-2S')], [po('PO-A', 1), po('PO-B', 1, { itemCode: 'CODY-2S' }), po('PO-B', 1)]);
    expect(whole.get('m1')?.poNumber).toBe('PO-B');
    expect(whole.get('m2')?.poNumber).toBe('PO-B');
  });

  test('a set with a module already on stock takes no PO', () => {
    const out = coverUnownedFromStockPos([line('m1', { setKey: 'S', need: 0, onHand: 1 }), line('m2', { setKey: 'S', itemCode: 'CODY-2S' })], [po('PO-B', 1, { itemCode: 'CODY-2S' })]);
    expect(out.size).toBe(0);
  });

  test('a set module already delivered (need 0, nothing on hand) does not block the rest', () => {
    const out = coverUnownedFromStockPos([line('m1', { setKey: 'S', need: 0, variantKey: '' }), line('m2', { setKey: 'S', itemCode: 'CODY-2S' })], [po('PO-B', 1, { itemCode: 'CODY-2S' })]);
    expect(out.get('m2')).toMatchObject({ qty: 1, poNumber: 'PO-B' });
    expect(out.has('m1')).toBe(false);
  });
});

describe('POST /from-sos agrees with the stock-PO cover', () => {
  const cover = poCoverByLine([
    { soItemId: 'a', qty: 2, stockQty: 0, shortageQty: 1, poNumber: 'HC-PO-STK' },
    { soItemId: 'short', qty: 1, stockQty: 0, shortageQty: 1, poNumber: null },
  ]);
  const pick = (soItemId: string, qty: number) => ({ soItemId, docNo: 'HC-SO-1', itemCode: 'CODY-(Q)', qty, remaining: 2 });

  test('ordering beyond what the stock PO leaves is refused, naming the PO', () => {
    expect(cover.get('a')).toEqual({ qty: 1, poNumber: 'HC-PO-STK' });
    expect(stockPoCoverRefusal([pick('a', 2)], cover)).toMatchObject({ error: 'covered_by_stock_po', poNumber: 'HC-PO-STK', remaining: 1 });
  });

  test('the uncovered rest, and a line MRP leaves short, may be ordered', () => {
    expect(stockPoCoverRefusal([pick('a', 1), pick('short', 1)], cover)).toBeNull();
  });
});
