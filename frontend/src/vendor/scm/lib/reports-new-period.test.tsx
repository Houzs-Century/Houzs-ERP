import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFairReport } from './fair-report-queries';
import { useDeliveryOrderDetailListing, useDeliveryReturnDetailListing, useSalesInvoiceDetailListing } from './reports-queries';

const { ask } = vi.hoisted(() => ({ ask: vi.fn() }));
vi.mock('./authed-fetch', () => ({ authedFetch: ask }));

const november = { dateFrom: '2026-11-01', dateTo: '2026-11-30' };
const december = { dateFrom: '2026-12-01', dateTo: '2026-12-31' };

const reports: Array<[string, (dates: typeof november) => { data: unknown; isLoading: boolean }]> = [
  ['the sales report', (dates) => useFairReport('so', dates)],
  ['delivery order details', (dates) => useDeliveryOrderDetailListing(dates)],
  ['sales invoice details', (dates) => useSalesInvoiceDetailListing(dates)],
  ['delivery return details', (dates) => useDeliveryReturnDetailListing(dates)],
];

describe('a report whose dates change', () => {
  beforeEach(() => ask.mockReset());

  it.each(reports)('%s shows no figure of the old dates while the new ones load', async (_name, useReport) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const old = { rows: [{ id: 'ZZTEST-NOV' }] };
    ask.mockResolvedValueOnce(old).mockReturnValueOnce(new Promise(() => undefined));
    const { result, rerender } = renderHook(({ dates }) => useReport(dates), { wrapper, initialProps: { dates: november } });
    await waitFor(() => expect(result.current.data).toEqual(old));

    rerender({ dates: december });

    expect(result.current.data).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });
});
