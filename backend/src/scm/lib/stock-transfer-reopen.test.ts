import { describe, expect, it } from 'vitest';
import { reopenShortages, reopenShortageMessage } from './stock-transfer-reopen';

const line = (item_code: string, qty: number, extra: { batch_no?: string | null; strict_batch?: boolean; variant_key?: string } = {}) => ({
  item_code, qty, variant_key: extra.variant_key ?? '', batch_no: extra.batch_no ?? null, strict_batch: extra.strict_batch ?? null,
});
const lot = (item_code: string, qty_remaining: number, batch_no: string | null = null, variant_key = '') => ({ item_code, variant_key, batch_no, qty_remaining });

describe('reopenShortages', () => {
  it('passes when the sending warehouse holds every line today', () => {
    expect(reopenShortages([line('A', 4), line('B', 2)], [lot('A', 3, 'PO-1'), lot('A', 1), lot('B', 2)])).toEqual([]);
  });

  it('sums two lines of one item before comparing', () => {
    expect(reopenShortages([line('A', 3), line('A', 2)], [lot('A', 4)])).toEqual([
      { itemCode: 'A', variantKey: '', batchNo: null, requested: 5, available: 4 },
    ]);
  });

  it('keeps variants apart', () => {
    expect(reopenShortages([line('A', 2, { variant_key: 'K' })], [lot('A', 5, null, 'Q'), lot('A', 1, null, 'K')])).toEqual([
      { itemCode: 'A', variantKey: 'K', batchNo: null, requested: 2, available: 1 },
    ]);
  });

  it('a strict line needs its own batch even when the item total is enough', () => {
    expect(reopenShortages([line('A', 2, { batch_no: 'PO-1', strict_batch: true })], [lot('A', 1, 'PO-1'), lot('A', 5, 'PO-2')])).toEqual([
      { itemCode: 'A', variantKey: '', batchNo: 'PO-1', requested: 2, available: 1 },
    ]);
  });

  it('a strict line with no batch may only use unbatched units', () => {
    expect(reopenShortages([line('A', 1, { strict_batch: true })], [lot('A', 3, 'PO-2')])).toEqual([
      { itemCode: 'A', variantKey: '', batchNo: null, requested: 1, available: 0 },
    ]);
  });

  it('the message names the warehouse and each short item', () => {
    expect(reopenShortageMessage('KL WAREHOUSE', [{ itemCode: 'A', variantKey: '', batchNo: null, requested: 4, available: 1 }]))
      .toBe('KL WAREHOUSE no longer has enough to send, so the transfer was not reopened. A: needs 4, 1 there now.');
  });
});
