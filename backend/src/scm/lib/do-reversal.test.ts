import { describe, expect, test } from 'vitest';
import { doCancelReturns, type DoReversalMovement } from './do-reversal';

const ctx = (over: Partial<Parameters<typeof doCancelReturns>[1]> = {}) => ({
  dropshipBatchedHandled: false,
  nonDropshipHandled: false,
  ...over,
});

const out = (over: Partial<DoReversalMovement> = {}): DoReversalMovement => ({
  movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'CHAIR-A',
  variant_key: '', batch_no: null, qty: 5, correction_seq: null,
  ...over,
});

describe('doCancelReturns - SQL fn already handled the DO', () => {
  test('non-drop-ship: nonDropshipHandled skips EVERY bucket (fn_reverse_do_out did it)', () => {
    expect(doCancelReturns([out(), out({ batch_no: 'DYE-77', item_code: 'SOFA-X' })], ctx({ nonDropshipHandled: true }))).toEqual([]);
  });

  test('drop-ship: dropshipBatchedHandled skips only BATCHED buckets, keeps plain', () => {
    const rows = doCancelReturns(
      [out({ batch_no: 'DYE-77', item_code: 'SOFA-X', qty: 2 }), out({ item_code: 'CHAIR-A', qty: 5 })],
      ctx({ dropshipBatchedHandled: true }),
    );
    expect(rows).toEqual([{ warehouse_id: 'wh-1', item_code: 'CHAIR-A', variant_key: '', batch_no: null, qty: 5, correction_seq: 1 }]);
  });
});

describe('doCancelReturns - exact-lot returns when the SQL fn did not run (4A)', () => {
  test('a batched bucket keeps its batch; nothing is averaged or un-batched', () => {
    const rows = doCancelReturns([out({ item_code: 'SOFA-X', batch_no: 'DYE-77', qty: 3 })], ctx());
    expect(rows).toEqual([{ warehouse_id: 'wh-1', item_code: 'SOFA-X', variant_key: '', batch_no: 'DYE-77', qty: 3, correction_seq: 1 }]);
  });

  test('an edited DO nets OUT minus its own IN per bucket, and takes the next correction number', () => {
    const rows = doCancelReturns([out({ qty: 5 }), out({ movement_type: 'IN', qty: 2, correction_seq: 1 })], ctx());
    expect(rows).toEqual([expect.objectContaining({ qty: 3, correction_seq: 2 })]);
  });

  test('a bucket fully returned before cancel (net 0) is not returned again', () => {
    expect(doCancelReturns([out({ qty: 5 }), out({ movement_type: 'IN', qty: 5, correction_seq: 1 })], ctx())).toEqual([]);
  });

  test('two batches of one (product, variant) get distinct correction numbers', () => {
    const rows = doCancelReturns(
      [out({ item_code: 'SOFA-X', batch_no: 'B1', qty: 1 }), out({ item_code: 'SOFA-X', batch_no: 'B2', qty: 2 })],
      ctx(),
    );
    expect(rows.map((r) => [r.batch_no, r.qty, r.correction_seq])).toEqual([['B1', 1, 1], ['B2', 2, 2]]);
  });

  test('no movements -> nothing to return', () => {
    expect(doCancelReturns([], ctx())).toEqual([]);
  });
});
