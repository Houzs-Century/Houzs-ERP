import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { sent } = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock('./authed-fetch', () => ({
  authedFetch: (path: string) => {
    sent.push(path);
    return Promise.resolve({
      orders: [], regions: [], band: { band: 1, page: 0, page_count: 1 },
      counts: { ALL: 0, PENDING_DELIVERY: 0, PENDING_SCHEDULE: 0, OVERDUE: 0, DELIVERED: 0 },
    });
  },
}));

import { queryClient } from '../../../lib/queryClient';
import { bindBrowserStorageIdentity, clearBrowserStorageIdentity } from '../../../lib/storageIdentity';
import { boardReadState, startBoardEarly, useBandedBoard } from './delivery-board-bands';

const Wrap = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
const firstBand = () => sent.filter((p) => p.includes('band=1&'));

afterEach(() => {
  cleanup();
  queryClient.clear();
  clearBrowserStorageIdentity();
  sent.length = 0;
});

describe('startBoardEarly', () => {
  it('waits for the signed-in user and company, then the page joins the same request', async () => {
    startBoardEarly('?state=PENDING_SCHEDULE');
    expect(sent).toEqual([]);

    bindBrowserStorageIdentity(7);
    expect(sent).toEqual(['/delivery-planning?band=1&page=0&state=OPEN']);

    const { result } = renderHook(() => useBandedBoard({ state: boardReadState('PENDING_SCHEDULE'), first: 1 }), { wrapper: Wrap });
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(firstBand()).toHaveLength(1);
    expect(sent).toHaveLength(5);
  });

  it('starts at once when the user is already known', () => {
    bindBrowserStorageIdentity(7);
    startBoardEarly('');
    expect(sent).toEqual(['/delivery-planning?band=1&page=0']);
  });

  it('runs once: a later company or user change does not send again', async () => {
    startBoardEarly('');
    bindBrowserStorageIdentity(7);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    queryClient.clear();
    bindBrowserStorageIdentity(8);
    expect(firstBand()).toHaveLength(1);
  });
});

describe('boardReadState', () => {
  it('reads delivered rows only for the two tabs that show them', () => {
    expect(['ALL', 'DELIVERED', 'PENDING_SCHEDULE', 'OVERDUE'].map(boardReadState)).toEqual(['ALL', 'ALL', 'OPEN', 'OPEN']);
  });
});
