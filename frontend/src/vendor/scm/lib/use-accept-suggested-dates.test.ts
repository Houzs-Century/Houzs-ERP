import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const { confirm, notify } = vi.hoisted(() => ({ confirm: vi.fn(), notify: vi.fn() }));
vi.mock('../components/ConfirmDialog', () => ({ useConfirm: () => confirm }));
vi.mock('../components/NotifyDialog', () => ({ useNotify: () => notify }));

import { rowRefOf, type PlanningOrder, type useScheduleDelivery } from './delivery-planning-queries';
import type { DeliverySuggestion } from './suggest-delivery-date';
import { useAcceptSuggestedDates } from './use-accept-suggested-dates';

const row = (doc: string) => ({ row_type: 'so', so_doc_no: doc, split_part: null, delivery_orders: [] }) as unknown as PlanningOrder;
const A = row('SO-A'); const B = row('SO-B'); const NONE = row('SO-NONE');
const byRow = new Map([[rowRefOf(A), { date: '2027-01-05' }], [rowRefOf(B), { date: '2027-01-06' }]]) as unknown as ReadonlyMap<string, DeliverySuggestion>;

async function accept(save: ReturnType<typeof vi.fn>) {
  const { result } = renderHook(() => useAcceptSuggestedDates([A, B, NONE], byRow, { mutateAsync: save } as unknown as Pick<ReturnType<typeof useScheduleDelivery>, 'mutateAsync'>));
  await act(() => result.current.run());
  return result.current;
}

beforeEach(() => { confirm.mockReset().mockResolvedValue(true); notify.mockReset(); });

describe('useAcceptSuggestedDates', () => {
  it('saves nothing when the planner does not confirm', async () => {
    confirm.mockResolvedValue(false);
    const save = vi.fn();
    await accept(save);
    expect(save).not.toHaveBeenCalled();
  });

  it('saves only a date per order, and only if the order still has none', async () => {
    const save = vi.fn().mockResolvedValue({ ok: true });
    expect((await accept(save)).count).toBe(2);
    expect(save.mock.calls.map(([v]) => [v.id, v.scheduleDate, v.onlyIfUndated, v.lorryId])).toEqual([
      ['SO-A', '2027-01-05', true, undefined], ['SO-B', '2027-01-06', true, undefined],
    ]);
  });

  it('names the order that was refused and still saves the rest', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('already has a delivery date')).mockResolvedValue({ ok: true });
    await accept(save);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error', body: 'Saved 1 of 2. Not saved: SO-A (already has a delivery date).' }));
  });
});
