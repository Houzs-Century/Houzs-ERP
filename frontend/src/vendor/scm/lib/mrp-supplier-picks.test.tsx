import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';

const failed = vi.fn();
vi.mock('./authed-fetch', () => ({ authedFetch: vi.fn() }));
vi.mock('./mutation-error', () => ({ writeFailed: () => {}, writeFailedAs: () => failed }));

import { authedFetch } from './authed-fetch';
import { useMrpSupplierPicks, useSaveMrpSupplierPick } from './mrp-queries';

const mockedFetch = vi.mocked(authedFetch);
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const useBoth = () => ({ picks: useMrpSupplierPicks(), save: useSaveMrpSupplierPick() });

beforeEach(() => {
  mockedFetch.mockReset();
  failed.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

describe('MRP per-line supplier pick is read from and saved to the server', () => {
  test('reads the saved picks', async () => {
    mockedFetch.mockResolvedValueOnce({ picks: { L1: 'S1' } });
    const { result } = renderHook(() => useMrpSupplierPicks(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ L1: 'S1' }));
    expect(mockedFetch).toHaveBeenCalledWith('/mrp-supplier-picks');
  });

  test('a change saves with PUT and shows at once', async () => {
    mockedFetch.mockResolvedValueOnce({ picks: { L1: 'S1' } });
    const { result } = renderHook(useBoth, { wrapper });
    await waitFor(() => expect(result.current.picks.isSuccess).toBe(true));
    mockedFetch.mockResolvedValueOnce({ ok: true, soItemId: 'L2', supplierId: 'S2' });
    act(() => result.current.save.mutate({ soItemId: 'L2', supplierId: 'S2' }));
    await waitFor(() => expect(result.current.picks.data).toEqual({ L1: 'S1', L2: 'S2' }));
    await waitFor(() => expect(result.current.save.isSuccess).toBe(true));
    const [path, init] = mockedFetch.mock.calls[1]!;
    expect(path).toBe('/mrp-supplier-picks/L2');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({ supplierId: 'S2' });
  });

  test('a failed save puts the line back and tells the user', async () => {
    mockedFetch.mockResolvedValueOnce({ picks: { L1: 'S1' } });
    const { result } = renderHook(useBoth, { wrapper });
    await waitFor(() => expect(result.current.picks.isSuccess).toBe(true));
    mockedFetch.mockRejectedValueOnce(new Error('Forbidden'));
    act(() => result.current.save.mutate({ soItemId: 'L1', supplierId: 'S9' }));
    await waitFor(() => expect(result.current.save.isError).toBe(true));
    expect(result.current.picks.data).toEqual({ L1: 'S1' });
    expect(failed).toHaveBeenCalledTimes(1);
  });

  test('a change before the picks load does not hide the other saved picks', async () => {
    let releaseRead: (v: unknown) => void = () => {};
    mockedFetch.mockImplementationOnce(() => new Promise((r) => { releaseRead = r; }));
    const { result } = renderHook(useBoth, { wrapper });
    mockedFetch.mockResolvedValueOnce({ ok: true, soItemId: 'L2', supplierId: 'S2' });
    mockedFetch.mockResolvedValueOnce({ picks: { L1: 'S1', L2: 'S2' } });
    act(() => result.current.save.mutate({ soItemId: 'L2', supplierId: 'S2' }));
    await waitFor(() => expect(result.current.save.isSuccess).toBe(true));
    act(() => releaseRead({ picks: { L1: 'S1' } }));
    await waitFor(() => expect(result.current.picks.data).toEqual({ L1: 'S1', L2: 'S2' }));
  });
});
