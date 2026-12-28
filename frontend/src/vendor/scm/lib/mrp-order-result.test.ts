import { describe, expect, it } from 'vitest';
import { mrpOrderNotice } from './mrp-order-result';

describe('mrpOrderNotice', () => {
  it('all saved: the numbers', () => {
    expect(mrpOrderNotice({ created: [{ poNumber: 'PO-1' }, { poNumber: 'PO-2' }] }))
      .toEqual({ kind: 'created', title: 'Successfully created 2 POs', body: 'PO-1, PO-2' });
  });

  it('some not saved: it says so, with how many lines are still short', () => {
    const n = mrpOrderNotice({ created: [{ poNumber: 'PO-1' }], dropped: [{ lineCount: 3 }] });
    expect(n.title).toBe('1 PO created, 1 not created');
    expect(n.body).toContain('Created: PO-1.');
    expect(n.body).toContain('1 PO with 3 lines could not be saved');
  });

  it('none saved: not blamed on a missing supplier', () => {
    const n = mrpOrderNotice({ created: [], dropped: [{ lineCount: 2 }] });
    expect(n).toMatchObject({ kind: 'info', title: 'No POs created' });
    expect(n.body).not.toMatch(/supplier/i);
  });

  it('neither created nor dropped', () => {
    expect(mrpOrderNotice({})).toMatchObject({ kind: 'info', title: 'Nothing to order' });
  });
});
