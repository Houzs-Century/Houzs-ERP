import { describe, expect, it } from 'vitest';
import { boundSoLineIds } from './so-converted-po';

describe('boundSoLineIds (owner 2026-12-17: a line names only the PO its goods come from)', () => {
  const rows = [
    { id: 'trion', item_group: 'bedframe', item_code: 'TRION-(K)' },
    { id: 'matt', item_group: 'mattress', item_code: '2990 ARRUS-FIRM MATT (K)' },
    { id: 'dining', item_group: 'dining', item_code: 'DINING CHAIR' },
  ];

  it('2990: a pooled bedframe line does not list every PO linked to it; dining stays bound', () => {
    expect(boundSoLineIds(rows, 2)).toEqual(['dining']);
  });

  it('Houzs: a hard-bound bedframe keeps its own PO, a pooled mattress does not', () => {
    expect(boundSoLineIds(rows, 1)).toEqual(['trion', 'dining']);
  });

  it('no company resolved: no line claims linked POs', () => {
    expect(boundSoLineIds(rows, null)).toEqual([]);
  });
});
