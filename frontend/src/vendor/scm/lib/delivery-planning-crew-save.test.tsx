import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const authedFetch = vi.hoisted(() => vi.fn());
vi.mock('./authed-fetch', () => ({ authedFetch }));

import { useAssignDoCrew, type PlanningResponse } from './delivery-planning-queries';
import { forgetSavedCrew } from './saved-crew';

const BAND = ['delivery-planning', 'ALL', 'OPEN', 'band', 1] as const;
const COUNTS = ['delivery-planning', 'counts'] as const;
const CREW = { driver_1_name: 'Ali', lorry_plate: 'ABC 1' };

function boardWith(row: Record<string, unknown>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(BAND, { orders: [row], counts: {}, regions: [] } as unknown as PlanningResponse);
  qc.setQueryData(COUNTS, { counts_by_region: {} });
  const invalidated: unknown[][] = [];
  const real = qc.invalidateQueries.bind(qc);
  qc.invalidateQueries = ((filters?: { queryKey?: readonly unknown[] }) => {
    invalidated.push([...(filters?.queryKey ?? [])]);
    return real(filters);
  }) as QueryClient['invalidateQueries'];
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, invalidated, wrapper };
}

const soRow = { row_type: 'so', so_doc_no: 'SO-1', regions: [], delivery_state: 'SCHEDULED', delivery_orders: [{ id: 'do-1' }], crew: null };

beforeEach(() => {
  forgetSavedCrew();
  authedFetch.mockReset();
  authedFetch.mockImplementation((url: string) => Promise.resolve(
    url.startsWith('/delivery-planning?docs=')
      ? { orders: [{ ...soRow, trip_no: 'T-9' }] }
      : { crew: CREW },
  ));
});

afterEach(() => { forgetSavedCrew(); });

describe('useAssignDoCrew: what a crew save re-reads', () => {
  test('a crew save on an SO row re-reads that row only, never the bands or the counts', async () => {
    const { qc, invalidated, wrapper } = boardWith(soRow);
    const { result } = renderHook(() => useAssignDoCrew(), { wrapper });

    await result.current.mutateAsync({ doId: 'do-1', driver1Id: 'd1' });

    await waitFor(() => expect(authedFetch).toHaveBeenCalledWith('/delivery-planning?docs=SO-1'), { timeout: 3000 });
    await waitFor(() => expect(invalidated).toContainEqual(['fleet-day']), { timeout: 3000 });
    expect(invalidated).not.toContainEqual(['delivery-planning']);
    expect(qc.getQueryState(BAND)?.isInvalidated).toBe(false);
    expect(qc.getQueryState(COUNTS)?.isInvalidated).toBe(false);
    await waitFor(() => expect((qc.getQueryData(BAND) as { orders: Array<{ trip_no?: string }> }).orders[0]?.trip_no).toBe('T-9'), { timeout: 3000 });
  });

  test('a crew save on a row the row refresh cannot re-read still re-reads the board', async () => {
    const { invalidated, wrapper } = boardWith({ ...soRow, row_type: 'assr' });
    const { result } = renderHook(() => useAssignDoCrew(), { wrapper });

    await result.current.mutateAsync({ doId: 'do-1', driver1Id: 'd1' });

    await waitFor(() => expect(invalidated).toContainEqual(['delivery-planning']), { timeout: 3000 });
  });
});
