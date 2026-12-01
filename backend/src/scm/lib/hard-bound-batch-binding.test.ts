import { describe, expect, test } from 'vitest';
import { bindHardBoundBatches, batchColumnTarget, freeBatchKey, type BindLine, type BatchLot } from './hard-bound-batch-binding';

const line = (id: string, over: Partial<BindLine> = {}): BindLine => ({
  id, docNo: `SO-${id}`, deliveryDate: '2026-12-01', itemCode: 'BF', variantKey: 'red', warehouseId: 'W1',
  need: 1, ownBatches: [], currentBatch: null, ...over,
});
const lot = (batchNo: string, qty: number, over: Partial<BatchLot> = {}): BatchLot => ({
  warehouseId: 'W1', itemCode: 'BF', variantKey: 'red', batchNo, qty, receivedAt: '2026-10-01', ...over,
});

describe('bindHardBoundBatches', () => {
  test('a live owner of a batch is served before anyone binds its freed remainder', () => {
    const out = bindHardBoundBatches({
      lines: [line('owner', { deliveryDate: '2026-12-20', ownBatches: ['PO-1'] }), line('a', { deliveryDate: '2026-11-01' }), line('b', { deliveryDate: '2026-11-02' })],
      lots: [lot('PO-1', 2)],
      freeCap: new Map([[freeBatchKey('PO-1', 'BF'), 1]]),
    });
    expect(out.get('owner')).toEqual({ qtyReady: 1, batchNo: 'PO-1', via: 'own' });
    expect(out.get('a')).toEqual({ qtyReady: 1, batchNo: 'PO-1', via: 'free' });
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('the free cap holds even when more units of the batch are on hand', () => {
    const out = bindHardBoundBatches({
      lines: [line('a'), line('b')],
      lots: [lot('PO-1', 5)],
      freeCap: new Map([[freeBatchKey('PO-1', 'BF'), 1]]),
    });
    expect(out.get('a')?.qtyReady).toBe(1);
    expect(out.get('b')?.qtyReady).toBe(0);
  });

  test('a line keeps the freed batch it already holds when several would do', () => {
    const out = bindHardBoundBatches({
      lines: [line('a', { currentBatch: 'PO-9' })],
      lots: [lot('PO-1', 1, { receivedAt: '2026-01-01' }), lot('PO-9', 1)],
      freeCap: new Map([[freeBatchKey('PO-1', 'BF'), 1], [freeBatchKey('PO-9', 'BF'), 1]]),
    });
    expect(out.get('a')?.batchNo).toBe('PO-9');
  });

  test('another warehouse does not serve the line', () => {
    const out = bindHardBoundBatches({
      lines: [line('a', { ownBatches: ['PO-1'] })],
      lots: [lot('PO-1', 1, { warehouseId: 'W2' })],
      freeCap: new Map(),
    });
    expect(out.get('a')?.qtyReady).toBe(0);
  });
});

describe('batchColumnTarget', () => {
  test('writes a freed batch, clears a stale foreign one, leaves an own-PO line alone', () => {
    expect(batchColumnTarget({ qtyReady: 1, batchNo: 'PO-1', via: 'free' }, { ownBatches: [], currentBatch: null })).toBe('PO-1');
    expect(batchColumnTarget({ qtyReady: 0, batchNo: null, via: null }, { ownBatches: [], currentBatch: 'PO-1' })).toBeNull();
    expect(batchColumnTarget({ qtyReady: 1, batchNo: 'PO-2', via: 'own' }, { ownBatches: ['PO-2'], currentBatch: null })).toBeUndefined();
  });
});
