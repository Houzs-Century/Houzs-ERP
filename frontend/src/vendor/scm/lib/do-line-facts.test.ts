import { describe, expect, test } from 'vitest';
import { doHeaderRemarks, doLineScreenText, orderedPoNumbers } from '../../../../../shared/src/lib/do-line-facts';

describe('delivery order line facts', () => {
  test('names the ordered PO only while the goods name no source', () => {
    const line = { so_po_numbers: ['PO-1'] };
    expect(orderedPoNumbers(line)).toEqual(['PO-1']);
    expect(orderedPoNumbers({ ...line, source_pos: ['PO-2'] })).toEqual([]);
    expect(orderedPoNumbers({ ...line, source_adj: true })).toEqual([]);
  });

  test('puts the SO remark and a differing DO note under the line once', () => {
    expect(doLineScreenText({ so_po_numbers: ['PO-1'], so_remark: 'MDL-005', notes: 'MDL-005' }))
      .toBe('PO: PO-1\nRemark: MDL-005');
    expect(doLineScreenText({})).toBeNull();
  });

  test('keeps both header remarks, without repeating one', () => {
    expect(doHeaderRemarks({ note: 'A', notes: 'B' })).toEqual(['A', 'B']);
    expect(doHeaderRemarks({ note: 'A', notes: 'A' })).toEqual(['A']);
  });
});
