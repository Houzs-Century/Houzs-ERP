import { describe, expect, it } from 'vitest';
import { linesAwaitingTransfer, ordersAwaitingTransfer, type TransferInTransit } from './transfer-not-received';
import type { MrpResult } from '../routes/mrp';

type Mrp = Pick<MrpResult, 'skus' | 'sofaSets'>;
const line = (soItemId: string, soDocNo: string, stockQty: number) => ({ soItemId, soDocNo, stockQty });
const sku = (warehouseId: string, itemCode: string, variantKey: string, stock: number, lines: Array<ReturnType<typeof line>>) =>
  ({ warehouseId, itemCode, variantKey, stock, lines });
const mrpOf = (skus: unknown[], sofaSets: unknown[] = []): Mrp => ({ skus, sofaSets } as unknown as Mrp);
const transit = (transferNo: string, toWarehouseId: string, itemCode: string, variantKey: string, qty: number): TransferInTransit =>
  ({ transferNo, toWarehouseId, itemCode, variantKey, qty });

describe('linesAwaitingTransfer', () => {
  it('flags the line covered by units that are still on the way', () => {
    const mrp = mrpOf([sku('blk', 'SOFA-1', 'grey', 1, [line('i1', 'SO-1', 1)])]);
    const got = linesAwaitingTransfer(mrp, [transit('ST-9', 'blk', 'SOFA-1', 'grey', 1)]);
    expect([...got]).toEqual([['i1', 'ST-9']]);
  });

  it('leaves alone a line that stock already in the warehouse covers', () => {
    const mrp = mrpOf([sku('blk', 'CH-1', '', 5, [line('i1', 'SO-1', 2), line('i2', 'SO-2', 2), line('i3', 'SO-3', 1)])]);
    const got = linesAwaitingTransfer(mrp, [transit('ST-9', 'blk', 'CH-1', '', 1)]);
    expect([...got.keys()]).toEqual(['i3']);
  });

  it('ignores another warehouse, another variant and lines with no stock cover', () => {
    const mrp = mrpOf([
      sku('other', 'CH-1', '', 1, [line('a', 'SO-1', 1)]),
      sku('blk', 'CH-1', 'red', 1, [line('b', 'SO-2', 1)]),
      sku('blk', 'CH-1', '', 1, [line('c', 'SO-3', 0)]),
    ]);
    expect(linesAwaitingTransfer(mrp, [transit('ST-9', 'blk', 'CH-1', '', 1)]).size).toBe(0);
  });

  it('flags a sofa set drawing stock from the transfer bucket', () => {
    const mrp = mrpOf([], [
      { warehouseId: 'blk', itemCode: 'SF', variantKey: 'k', soItemId: 's1', soDocNo: 'SO-7', stockQty: 1 },
      { warehouseId: 'blk', itemCode: 'SF', variantKey: 'k', soItemId: 's2', soDocNo: 'SO-8', stockQty: 0 },
    ]);
    expect([...linesAwaitingTransfer(mrp, [transit('ST-9', 'blk', 'SF', 'k', 1)])]).toEqual([['s1', 'ST-9']]);
  });

  it('is empty with nothing in transit or no MRP result', () => {
    expect(linesAwaitingTransfer(mrpOf([sku('blk', 'CH-1', '', 1, [line('a', 'SO-1', 1)])]), []).size).toBe(0);
    expect(linesAwaitingTransfer(null, [transit('ST-9', 'blk', 'CH-1', '', 1)]).size).toBe(0);
  });
});

describe('ordersAwaitingTransfer', () => {
  it('names the transfer once per order', () => {
    const mrp = mrpOf([
      sku('blk', 'A', '', 1, [line('i1', 'SO-1', 1)]),
      sku('blk', 'B', '', 1, [line('i2', 'SO-1', 1)]),
      sku('blk', 'C', '', 4, [line('i3', 'SO-2', 1)]),
    ]);
    const got = ordersAwaitingTransfer(mrp, [transit('ST-9', 'blk', 'A', '', 1), transit('ST-10', 'blk', 'B', '', 1), transit('ST-9', 'blk', 'C', '', 1)]);
    expect([...got]).toEqual([['SO-1', 'ST-9']]);
  });
});
