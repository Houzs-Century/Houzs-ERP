import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PlanningOrder } from './delivery-planning-queries';

const authedFetch = vi.fn();
vi.mock('./authed-fetch', async (importOriginal) => ({ ...(await importOriginal<typeof import('./authed-fetch')>()), authedFetch: (...a: unknown[]) => authedFetch(...a) }));

import { useDateSuggestions } from './use-date-suggestions';

const row = (doc: string, extra: Partial<PlanningOrder> = {}): PlanningOrder => ({
  row_type: 'so', so_doc_no: doc, region: 'KL', warehouse_id: 'wh', delivery_state: 'PENDING_SCHEDULE', delivery_message_status: null,
  amended_delivery_date: null, is_main_ready: true, sales_exemption_expiry: null, local_total_sen: 0, ...extra,
} as unknown as PlanningOrder);
const FACTS = { from: '', to: '2099-01-01', sets: {}, lorries: [], drivers: 0, leave: [], locks: [] };

const run = (first: { rows: PlanningOrder[]; ready: boolean }) => {
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook((p: { rows: PlanningOrder[]; ready: boolean }) => useDateSuggestions(p.rows, p.ready), { wrapper, initialProps: first });
};

beforeEach(() => { authedFetch.mockReset(); authedFetch.mockResolvedValue(FACTS); });

describe('useDateSuggestions', () => {
  it('reads nothing and shows nothing until the board is ready', () => {
    const rows = [row('A')];
    const { result } = run({ rows, ready: false });
    expect(result.current).toMatchObject({ checking: true });
    expect(result.current.byRow.size).toBe(0);
    expect(authedFetch).not.toHaveBeenCalled();
  });

  it('accepting a date does not read the room again', async () => {
    const { result, rerender } = run({ rows: [row('A'), row('B')], ready: true });
    await waitFor(() => expect(result.current.byRow.size).toBe(2));
    const date = result.current.byRow.get('A')?.date;
    rerender({ rows: [row('A', { amended_delivery_date: date }), row('B')], ready: true });
    await waitFor(() => expect(result.current.byRow.size).toBe(1));
    expect(authedFetch).toHaveBeenCalledTimes(1);
  });

  it('a failed room read still suggests a date, marked as not checked', async () => {
    authedFetch.mockRejectedValue(new Error('403'));
    const { result } = run({ rows: [row('A')], ready: true });
    await waitFor(() => expect(result.current.byRow.get('A')).toMatchObject({ roomChecked: 'no' }));
    expect(result.current.byRow.get('A')?.date).toBeTruthy();
  });
});
