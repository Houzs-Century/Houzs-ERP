/* What is set on the Department P&L, a rate, the supplier rebates or the accounts kept to a showroom, splits and charges the
   Forecast too (owner 2026-12-29: 「Actual forecast 没有each showroom」). Pinned: once one is saved, the Forecast opened again
   reads its split again; with none saved, it stands on what it read. */
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';

const { fetched } = vi.hoisted(() => ({ fetched: vi.fn(async (_path: string, _init?: RequestInit): Promise<unknown> => ({})) }));
vi.mock('./authed-fetch', () => ({ authedFetch: (path: string, init?: RequestInit) => fetched(path, init) }));

import { useSaveDepartmentRate, useSaveShowroomAccounts, useSaveSupplierRebates } from './department-queries';
import { useForecastActualDepartments, useForecastDepartments } from './forecast-queries';

let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const readsOf = (path: string) => fetched.mock.calls.filter(([p]) => p === path).length;
const reads = () => [readsOf('/accounting/forecast/departments'), readsOf('/accounting/forecast/actual-departments')];
const forecastOpened = async () => {
  const { result, unmount } = renderHook(() => [useForecastDepartments(true), useForecastActualDepartments(true)] as const, { wrapper });
  await waitFor(() => expect(result.current.every((q) => q.isSuccess && !q.isFetching)).toBe(true));
  unmount();
};
const useSettings = () => {
  const [rate, rebates, accounts] = [useSaveDepartmentRate(), useSaveSupplierRebates(), useSaveShowroomAccounts()];
  return {
    'a rate': () => rate.mutateAsync({ dept: 'ga', pct: 10 }),
    'the supplier rebates': () => rebates.mutateAsync([]),
    'the accounts kept to a showroom': () => accounts.mutateAsync([{ code: '900-R001', showroom: '11' }]),
  };
};

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  fetched.mockClear();
});

test.each(['a rate', 'the supplier rebates', 'the accounts kept to a showroom'] as const)('%s saved: the Forecast reads its split again', async (what) => {
  await forecastOpened();
  await forecastOpened();
  expect(reads()).toEqual([1, 1]);
  const { result } = renderHook(useSettings, { wrapper });
  await act(async () => { await result.current[what](); });
  await forecastOpened();
  expect(reads()).toEqual([2, 2]);
});
