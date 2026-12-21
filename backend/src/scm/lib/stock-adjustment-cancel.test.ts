import { describe, expect, it } from 'vitest';
import { adjustmentUndoRows, soLinesLosingStock, undoSummary, type AdjMove } from './stock-adjustment-cancel';

const mv = (id: string, item: string, qty: number, batch: string | null, extra: Partial<AdjMove> = {}): AdjMove => ({
  id, movement_type: 'ADJUSTMENT', warehouse_id: 'wh-1', item_code: item, variant_key: '', batch_no: batch, qty,
  created_at: `2026-12-2${id.length}T00:00:00Z`, product_name: item, reason_code: 'FOUND', ...extra,
});

describe('adjustmentUndoRows', () => {
  it('takes found stock out of the lot it created and puts written-off stock back where it came from, put-backs first', () => {
    const rows = adjustmentUndoRows([
      mv('m-f', 'SKU-F', 5, 'HC-SA-2612-010'),
      mv('m-w1', 'SKU-W', -2, 'HC-SA-2612-001'),
      mv('m-w2', 'SKU-W', -1, null),
    ]);
    expect(rows.map((r) => [r.item_code, r.batch_no, r.qty, r.reverses_movement_id])).toEqual([
      ['SKU-W', 'HC-SA-2612-001', 2, 'm-w1'],
      ['SKU-W', null, 1, 'm-w2'],
      ['SKU-F', 'HC-SA-2612-010', -5, 'm-f'],
    ]);
  });

  it('undoes only what an edited document still nets', () => {
    const rows = adjustmentUndoRows([mv('m-f', 'SKU-F', 5, 'B1'), mv('m-e', 'SKU-F', -2, 'B1')]);
    expect(rows.map((r) => [r.qty, r.reverses_movement_id])).toEqual([[-3, 'm-f']]);
  });

  it('writes nothing when the document already nets zero, so a second cancel is a no-op', () => {
    expect(adjustmentUndoRows([
      mv('m-f', 'SKU-F', 5, 'B1'),
      mv('r-f', 'SKU-F', -5, 'B1', { reverses_movement_id: 'm-f' }),
    ])).toEqual([]);
  });

  it('ignores movements that are not adjustments', () => {
    expect(adjustmentUndoRows([mv('m-x', 'SKU-F', 5, null, { movement_type: 'IN' })])).toEqual([]);
  });
});

describe('soLinesLosingStock', () => {
  const rows = adjustmentUndoRows([mv('m-f', 'SKU-F', 5, 'HC-SA-2612-010'), mv('m-w', 'SKU-W', -2, null)]);
  const so = (doc: string, item: string, batch: string | null, extra: Record<string, unknown> = {}) => ({
    doc_no: doc, item_code: item, qty: 2, warehouse_id: 'wh-1', allocated_batch_no: batch, stock_status: 'READY', cancelled: false, ...extra,
  });

  it('names live orders holding the batch that comes off, not stock that goes back', () => {
    expect(soLinesLosingStock(rows, [
      so('HC-SO-1', 'SKU-F', 'HC-SA-2612-010'),
      so('HC-SO-1', 'SKU-F', 'HC-SA-2612-010', { qty: 1 }),
      so('HC-SO-2', 'SKU-F', 'HC-PO-2611-001'),
      so('HC-SO-3', 'SKU-W', null),
      so('HC-SO-4', 'SKU-F', 'HC-SA-2612-010', { stock_status: 'WAITING' }),
      so('HC-SO-5', 'SKU-F', 'HC-SA-2612-010', { cancelled: true }),
      so('HC-SO-6', 'SKU-F', 'HC-SA-2612-010', { warehouse_id: 'wh-2' }),
    ])).toEqual([{ soDocNo: 'HC-SO-1', itemCode: 'SKU-F', qty: 3 }]);
  });
});

describe('undoSummary', () => {
  it('is one signed line per bucket', () => {
    expect(undoSummary(adjustmentUndoRows([mv('a', 'SKU-F', 5, 'B1'), mv('bb', 'SKU-F', 2, 'B1'), mv('ccc', 'SKU-W', -1, null)])))
      .toEqual([{ itemCode: 'SKU-W', batchNo: null, qty: 1 }, { itemCode: 'SKU-F', batchNo: 'B1', qty: -7 }]);
  });
});
