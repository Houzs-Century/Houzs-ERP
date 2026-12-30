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
import type { AuthUser } from '../../../types';
import { boardReadState, startBoardEarly, useBandedBoard } from './delivery-board-bands';
import { POSTAGE_TAB } from './postage-planning';

const Wrap = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
const firstBand = () => sent.filter((p) => p.includes('band=1&'));

afterEach(() => {
  cleanup();
  queryClient.clear();
  sent.length = 0;
});

const user = (over: object) => ({ id: 7, permissions: [], ...over }) as unknown as AuthUser;

describe('startBoardEarly', () => {
  it('asks for the first orders, then the page joins the same request', async () => {
    startBoardEarly('?state=PENDING_SCHEDULE', user({ permissions: ['scm.access'] }));
    expect(sent).toEqual(['/delivery-planning?band=1&page=0&state=OPEN']);

    const { result } = renderHook(() => useBandedBoard({ state: boardReadState('PENDING_SCHEDULE'), first: 1 }), { wrapper: Wrap });
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(firstBand()).toHaveLength(1);
    expect(sent).toHaveLength(5);
  });

  it.each([
    ['an administrator', { permissions: ['*'] }, 1],
    ['someone given only this page', { page_access: { 'scm.transportation.drivers': 'view' } }, 1],
    ['someone without this page', { page_access: { 'scm.transportation.drivers': 'none' } }, 0],
    ['someone who must first change their password', { permissions: ['*'], password_change_required: true }, 0],
  ])('%s', (_, over, requests) => {
    startBoardEarly('', user(over));
    expect(sent).toHaveLength(requests);
  });
});

describe('boardReadState', () => {
  it('reads delivered rows only for the two tabs that show them, so not for Postage Planning', () => {
    expect(['ALL', 'DELIVERED', 'PENDING_SCHEDULE', 'OVERDUE', POSTAGE_TAB].map(boardReadState)).toEqual(['ALL', 'ALL', 'OPEN', 'OPEN', 'OPEN']);
  });
});
