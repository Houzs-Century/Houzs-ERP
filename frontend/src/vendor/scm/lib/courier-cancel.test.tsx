import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parcel } from './courier-parcels.fixture';

const h = vi.hoisted(() => ({ post: vi.fn(), notify: vi.fn() }));
vi.mock('../../../lib/tmsClient', () => ({ tms: { post: h.post } }));
vi.mock('./dialog-service', () => ({ serviceNotify: h.notify }));

import { canCancelParcel, cancelWords, useCancelParcel, type CancelResult } from './courier-cancel';

const answer = (over: Partial<CancelResult>): CancelResult => ({ doId: 'a', doNumber: 'HC-DO-A', result: 'CANCELLED', message: null, ...over });

describe('which parcels can be cancelled', () => {
  it.each([
    ['waiting for pickup', { status: 'BOOKED' }, true],
    ['packed', { status: 'PACKED', statusLabel: 'Packed' }, true],
    ['a failed pickup', { status: 'PROBLEM', statusLabel: 'Pickup Failed' }, true],
    ['a DO that is cancelled while SPX may still come', { status: 'BOOKED', doStatus: 'CANCELLED' }, true],
    ['cancelled at SPX, but the ERP refused', { status: 'CANCELLED', doStatus: 'LOADED' }, true],
    ['cancelled', { status: 'CANCELLED', doStatus: 'CANCELLED' }, false],
    ['on the way', { status: 'IN_TRANSIT' }, false],
    ['delivered', { status: 'DELIVERED' }, false],
    ['lost after pickup', { status: 'PROBLEM', statusLabel: 'Lost' }, false],
    ['without a tracking number', { status: 'BOOKED', trackingNo: null }, false],
    ['without an SPX order', { status: null, trackingNo: null }, false],
  ] as const)('%s: %s', (_, over, can) => {
    expect(canCancelParcel(parcel(over))).toBe(can);
  });
});

describe('the words of an answer', () => {
  it('says that it is cancelled, refused or not finished', () => {
    expect(cancelWords(answer({}))).toMatchObject({ title: 'SPX order cancelled', tone: 'info' });
    expect(cancelWords(answer({ result: 'NOT_CANCELLED', message: 'SPX has already collected it.' }))).toEqual({ title: 'HC-DO-A was not cancelled', body: 'SPX has already collected it.', tone: 'error' });
    expect(cancelWords(answer({ result: 'PENDING', message: 'SPX has not confirmed the cancel yet.' }))).toEqual({ title: 'The cancel of HC-DO-A is not finished', body: 'SPX has not confirmed the cancel yet.', tone: 'error' });
  });
});

describe('cancelling', () => {
  const onAnswered = vi.fn();
  const onMaybeCancelled = vi.fn();
  let invalidated: ReturnType<typeof vi.spyOn>;
  const hook = () => {
    const client = new QueryClient();
    invalidated = vi.spyOn(client, 'invalidateQueries');
    return renderHook(() => useCancelParcel({ onAnswered, onMaybeCancelled }), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  };
  const press = (result: ReturnType<typeof hook>['result']) => act(() => { result.current.cancel({ parcel: { doId: 'a', doNumber: 'HC-DO-A' }, reason: '  Wrong address ' }); });
  beforeEach(() => { h.post.mockReset(); h.notify.mockReset(); onAnswered.mockReset(); onMaybeCancelled.mockReset(); });

  it('sends the trimmed reason, tells the answer, closes the form and loads the lists, the DO, its SO and the stock again', async () => {
    h.post.mockResolvedValue(answer({}));
    press(hook().result);
    await waitFor(() => expect(onAnswered).toHaveBeenCalledOnce());
    expect(h.post).toHaveBeenCalledExactlyOnceWith('/parcels/cancel', { doId: 'a', reason: 'Wrong address' }, { idempotencyKey: null });
    expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'SPX order cancelled' }));
    for (const queryKey of [['courier-parcels'], ['mfg-delivery-orders'], ['mfg-delivery-order-detail', 'a'], ['mfg-sales-order-detail'], ['inventory']]) expect(invalidated).toHaveBeenCalledWith({ queryKey });
  });

  it.each([
    [false, 'HC-DO-A was not cancelled'],
    [true, 'We do not know yet whether HC-DO-A was cancelled'],
  ])('keeps the form after a failure (transient %s) and says so', async (transient, title) => {
    h.post.mockRejectedValue(Object.assign(new Error('Please try again.'), { transient }));
    press(hook().result);
    await waitFor(() => expect(h.notify).toHaveBeenCalledExactlyOnceWith({ title, body: 'Please try again.', tone: 'error' }));
    expect(onAnswered).not.toHaveBeenCalled();
    expect(onMaybeCancelled).toHaveBeenCalledTimes(transient ? 1 : 0);
    expect(invalidated).toHaveBeenCalledWith({ queryKey: ['courier-parcels'] });
  });
});
