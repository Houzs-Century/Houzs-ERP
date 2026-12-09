import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

afterEach(cleanup);

const client = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../api/client', () => ({ api: { get: client.get } }));

import { useHrScheme } from './hrCompany';

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

beforeEach(() => client.get.mockReset());

describe('which commission scheme the HR pages show', () => {
  it("is 2990's POS scheme when the server is acting as 2990", async () => {
    client.get.mockResolvedValueOnce({ activeCompanyCode: '2990' });
    const { result } = renderHook(() => useHrScheme(), { wrapper });
    expect(result.current).toEqual({ scheme: null, error: null });
    await waitFor(() => expect(result.current.scheme).toBe('pos2990'));
    expect(client.get).toHaveBeenCalledWith('/api/companies');
  });

  it("is Houzs's own scheme for any other company", async () => {
    client.get.mockResolvedValueOnce({ activeCompanyCode: 'HOUZS' });
    const { result } = renderHook(() => useHrScheme(), { wrapper });
    await waitFor(() => expect(result.current.scheme).toBe('houzs'));
  });

  it('reports a failed read instead of guessing', async () => {
    client.get.mockRejectedValueOnce(new Error('Network down'));
    const { result } = renderHook(() => useHrScheme(), { wrapper });
    await waitFor(() => expect(result.current.error).toBe('Network down'));
    expect(result.current.scheme).toBeNull();
  });
});
