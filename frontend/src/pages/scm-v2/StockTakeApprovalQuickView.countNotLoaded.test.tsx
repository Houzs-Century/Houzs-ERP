import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockTakeRow } from '../../vendor/scm/lib/stock-queries';

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', async (orig) => ({ ...(await orig<object>()), authedFetch }));
vi.mock('../../hooks/useStaffLookup', () => ({ useStaffLookup: () => ({ actorNameOf: () => 'ZZTEST Staff' }) }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('./stock-take-moved', () => ({ useAskMovedCount: () => vi.fn() }));

import { StockTakeApprovalQuickView } from './StockTakeApprovalQuickView';

const FAILED = "Couldn't load the count. See it before you approve.";
const NONE = /No variance/;
const SUPERVISOR_ONLY = /Only a stock-take supervisor/;
const ROW: StockTakeRow = {
  id: 'st-1', take_no: 'ZZST-1', status: 'PENDING_APPROVAL', warehouse_id: 'w1', scope_type: 'ALL', scope_value: null,
  take_date: '2026-12-31', notes: null, posted_at: null, cancelled_at: null, created_at: '2026-12-31T00:00:00Z', created_by: null,
  submitted_at: '2026-12-31T02:00:00Z', submitted_by: null, variance_total: -12,
  warehouse: { id: 'w1', code: 'ZZTEST KL', name: 'ZZTEST KL' },
};
const count = (variance: number, canSupervise = true) => ({
  take: ROW,
  lines: [{
    id: 'l1', stock_take_id: 'st-1', item_code: 'ZZTEST-BED', product_name: 'ZZTEST Bed', variant_key: '', variant_label: null,
    system_qty: 20, counted_qty: 20 + variance, variance, notes: null, created_at: '', est_unit_cost_sen: 10_000,
  }],
  viewer: { isAssignee: false, canSupervise, blindActive: false },
});
const refused = () => Promise.reject(Object.assign(new Error('ZZTEST could not load'), { status: 403 }));

let read: () => Promise<unknown>;

beforeEach(() => {
  authedFetch.mockReset();
  authedFetch.mockImplementation((path: string) => (path === '/stock-takes/st-1' ? read() : Promise.resolve({})));
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><StockTakeApprovalQuickView row={ROW} onClose={vi.fn()} /></MemoryRouter>
  </QueryClientProvider>,
);
const tile = (name: string) => screen.getAllByText(name)[0].nextElementSibling?.textContent;

describe('Stock take approval when the count did not load', () => {
  it('says so, shows no zeros, and not that there is no variance or that only a supervisor can decide', async () => {
    read = refused;
    open();
    expect((await screen.findByRole('alert')).textContent).toContain(FAILED);
    expect([tile('Variance lines'), tile('Net qty'), tile('Net value')]).toEqual(['—', '—', '—']);
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.queryByText(SUPERVISOR_ONLY)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve & post' })).toBeNull();
  });

  it('Try again reads the count and lets the supervisor decide', async () => {
    read = refused;
    open();
    const again = await screen.findByRole('button', { name: 'Try again' });
    read = () => Promise.resolve(count(-12));
    fireEvent.click(again);
    expect(await screen.findByText('ZZTEST-BED')).toBeTruthy();
    expect(tile('Variance lines')).toBe('1');
    expect(screen.getByRole('button', { name: 'Approve & post' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says it is loading while the count is being read', async () => {
    read = () => new Promise(() => {});
    open();
    expect(await screen.findByText('Loading the count…')).toBeTruthy();
    expect([tile('Variance lines'), tile('Net qty')]).toEqual(['—', '—']);
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.queryByText(SUPERVISOR_ONLY)).toBeNull();
  });

  it('says so when there is no connection to read it', async () => {
    onlineManager.setOnline(false);
    open();
    expect((await screen.findByRole('alert')).textContent).toContain(FAILED);
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it('a count that loaded with no variance still says so', async () => {
    read = () => Promise.resolve(count(0));
    open();
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Approve & post' })).toBeTruthy();
    expect(tile('Variance lines')).toBe('0');
  });

  it('someone who is not a supervisor is still told so once the count loaded', async () => {
    read = () => Promise.resolve(count(-12, false));
    open();
    expect(await screen.findByText('ZZTEST-BED')).toBeTruthy();
    expect(screen.getByText(SUPERVISOR_ONLY)).toBeTruthy();
  });
});
