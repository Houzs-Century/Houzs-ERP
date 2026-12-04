// Owner rule 2026-12-04: the printed Source PO / Rack cells print plain; a
// worked-out value is no longer starred and no note explains a star.
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../../hooks/useBranding', () => ({ ensureBrandingForActiveCompany: async () => {} }));

import { pickingCell } from './delivery-order-pdf';

describe('pickingCell', () => {
  it('prints the values as they are, one per line', () => {
    expect(pickingCell(['2990-PO-2610-050', '2990-PO-2610-061'])).toBe('2990-PO-2610-050\n2990-PO-2610-061');
    expect(pickingCell(['Rack L8.2'])).toBe('Rack L8.2');
  });
  it('an empty cell is a dash', () => {
    expect(pickingCell([])).toBe('—');
    expect(pickingCell(null)).toBe('—');
  });
});
