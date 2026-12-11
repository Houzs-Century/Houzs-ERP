import { describe, expect, it } from 'vitest';
import { soListSearchParams, soPagedQueryKey } from './sales-order-queries';

describe('Sales Orders paged list cache key', () => {
  it('changes with the date window, so a Date quick range refetches (2026-12-10: "This month" kept the unfiltered 4,082)', () => {
    const p = { page: 0, pageSize: 100 };
    const none = soPagedQueryKey(soListSearchParams({}), p);
    const dec = soPagedQueryKey(soListSearchParams({ from: '2026-12-01', to: '2026-12-31' }), p);
    const nov = soPagedQueryKey(soListSearchParams({ from: '2026-11-01', to: '2026-11-30' }), p);
    expect(dec).not.toEqual(none);
    expect(dec).not.toEqual(nov);
    expect(dec[0]).toBe('mfg-sales-orders-paged');
  });
});
