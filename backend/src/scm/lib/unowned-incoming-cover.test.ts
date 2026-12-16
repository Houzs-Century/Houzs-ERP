import { describe, expect, test } from 'vitest';
import { coverUnownedFromStockPos, type StockPoSupply, type UnownedLine } from './unowned-incoming-cover';

const line = (id: string, over: Partial<UnownedLine> = {}): UnownedLine => ({
  id, docNo: `SO-${id}`, deliveryDate: '2027-01-10', itemCode: 'CODY-1A', variantKey: 'fabriccode=red', warehouseId: 'KL', need: 1, setKey: null, ...over,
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
    const out = coverUnownedFromStockPos([line('m1', { setKey: 'S', need: 0 }), line('m2', { setKey: 'S', itemCode: 'CODY-2S' })], [po('PO-B', 1, { itemCode: 'CODY-2S' })]);
    expect(out.size).toBe(0);
  });
});
