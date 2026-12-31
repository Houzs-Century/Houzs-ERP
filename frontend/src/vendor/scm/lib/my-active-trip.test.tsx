import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const asked: string[] = [];
vi.mock('./authed-fetch', () => ({
  authedFetch: async (path: string) => {
    asked.push(path);
    return { trips: path.includes('mine=1') ? [] : [{ id: 't1', status: 'IN_PROGRESS' }] };
  },
}));

const { useMyActiveTrip } = await import('./trip-locations-queries');

describe('useMyActiveTrip', () => {
  it('asks for the signed-in person\'s own trips, so an office user has none to be tracked on', async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMyActiveTrip(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(asked).toEqual(['/trips?status=IN_PROGRESS&mine=1']);
    expect(result.current.activeTrip).toBeNull();
  });
});
