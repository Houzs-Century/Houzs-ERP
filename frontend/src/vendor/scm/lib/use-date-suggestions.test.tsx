import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PlanningOrder } from './delivery-planning-queries';

const authedFetch = vi.fn();
vi.mock('./authed-fetch', async (importOriginal) => ({ ...(await importOriginal<typeof import('./authed-fetch')>()), authedFetch: (...a: unknown[]) => authedFetch(...a) }));

import { useDateSuggestions } from './use-date-suggestions';
import { useCreateDriverLeave } from './delivery-zones-queries';

const row = (doc: string, extra: Partial<PlanningOrder> = {}): PlanningOrder => ({
  row_type: 'so', so_doc_no: doc, region: 'KL', warehouse_id: 'wh', delivery_state: 'PENDING_SCHEDULE', delivery_message_status: null,
  amended_delivery_date: null, is_main_ready: true, sales_exemption_expiry: null, local_total_sen: 0, ...extra,
} as unknown as PlanningOrder);
const FACTS = { from: '', to: '2099-01-01', sets: {}, lorries: [], drivers: 0, leave: [], locks: [] };

type Board = { rows: PlanningOrder[]; ready: boolean; failed: boolean };
const wrapped = () => {
  const qc = new QueryClient();
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
};
const run = (first: Board) =>
  renderHook((p: Board) => useDateSuggestions(p.rows, p.ready, p.failed), { wrapper: wrapped(), initialProps: first });

beforeEach(() => { authedFetch.mockReset(); authedFetch.mockResolvedValue(FACTS); });

describe('useDateSuggestions', () => {
  it('reads nothing and shows nothing until the board is ready', () => {
    const rows = [row('A')];
    const { result } = run({ rows, ready: false, failed: false });
    expect(result.current).toMatchObject({ waitingFor: 'room' });
    expect(result.current.byRow.size).toBe(0);
    expect(authedFetch).not.toHaveBeenCalled();
  });

  it('accepting a date does not read the room again', async () => {
    const { result, rerender } = run({ rows: [row('A'), row('B')], ready: true, failed: false });
    await waitFor(() => expect(result.current.byRow.size).toBe(2));
    const date = result.current.byRow.get('A')?.date;
    rerender({ rows: [row('A', { amended_delivery_date: date }), row('B')], ready: true, failed: false });
    await waitFor(() => expect(result.current.byRow.size).toBe(1));
    expect(authedFetch).toHaveBeenCalledTimes(1);
  });

  it('says the orders could not load when a part of the board failed, instead of checking for ever', () => {
    const { result } = run({ rows: [row('A')], ready: false, failed: true });
    expect(result.current).toMatchObject({ waitingFor: 'orders' });
    expect(result.current.byRow.size).toBe(0);
  });

  it('reads the room again after crew leave is added', async () => {
    const rows = [row('A')];
    const wrapper = wrapped();
    const { result } = renderHook(() => ({ s: useDateSuggestions(rows, true, false), leave: useCreateDriverLeave() }), { wrapper });
    await waitFor(() => expect(result.current.s.byRow.size).toBe(1));
    await result.current.leave.mutateAsync({ driverId: 'd1', startDate: '2026-12-29', endDate: '2026-12-29' });
    await waitFor(() => expect(authedFetch.mock.calls.filter(([path]) => path === '/delivery-zones/day-room')).toHaveLength(2));
  });

  it('a failed room read still suggests a date, marked as not checked', async () => {
    authedFetch.mockRejectedValue(new Error('403'));
    const { result } = run({ rows: [row('A')], ready: true, failed: false });
    await waitFor(() => expect(result.current.byRow.get('A')).toMatchObject({ roomChecked: 'no' }));
    expect(result.current.byRow.get('A')?.date).toBeTruthy();
  });
});
