import { describe, expect, it } from 'vitest';
import { boundSoLineIds } from './so-converted-po';

describe('boundSoLineIds (owner 2026-12-17: a line names only the PO its goods come from)', () => {
  const rows = [
    { id: 'trion', item_group: 'bedframe', item_code: 'TRION-(K)', c2_order_bound: false },
    { id: 'matt', item_group: 'mattress', item_code: '2990 ARRUS-FIRM MATT (K)', c2_order_bound: false },
    { id: 'dining', item_group: 'dining', item_code: 'DINING CHAIR', c2_order_bound: false },
  ];

  it('2990: a pooled bedframe line does not list every PO linked to it; dining stays bound', () => {
    expect(boundSoLineIds(rows, 2)).toEqual(['dining']);
  });

  it('2990: a bedframe on an order created from 2026-12-17 is bound and names its PO; the mattress stays pooled', () => {
    const fresh = rows.map((r) => ({ ...r, c2_order_bound: true }));
    expect(boundSoLineIds(fresh, 2)).toEqual(['trion', 'dining']);
  });

  it('Houzs: a hard-bound bedframe keeps its own PO, a pooled mattress does not', () => {
    expect(boundSoLineIds(rows, 1)).toEqual(['trion', 'dining']);
  });

  it('no company resolved: no line claims linked POs', () => {
    expect(boundSoLineIds(rows, null)).toEqual([]);
  });
});
