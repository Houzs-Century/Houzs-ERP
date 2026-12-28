import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COURIER_PARCELS_KEY, type ParcelList } from '../../vendor/scm/lib/courier-parcels';
import { isTestSite, TEST_PROBLEMS, TEST_STEPS } from '../../vendor/scm/lib/courier-test';
import { parcel } from '../../vendor/scm/lib/courier-parcels.fixture';

const h = vi.hoisted(() => ({ post: vi.fn(), load: vi.fn(), notify: vi.fn() }));
vi.mock('../../lib/tmsClient', () => ({ tms: { post: h.post } }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: h.notify }));

import { CourierTestBar } from './CourierTestBar';
import { MobileCourierTestBar } from '../../mobile/MobileCourierTestBar';

const a = parcel({ doId: 'a', doNumber: 'HC-DO-A' });
const LIST: ParcelList = {
  page: 1, pageSize: 50, totalSalesOrders: 3, soNumbersComplete: true,
  salesOrders: [
    { soNumber: 'SO-1', parcels: [a, parcel({ doId: 'b', doNumber: 'HC-DO-B', trackingNo: null, status: null, statusLabel: null })] },
    { soNumber: 'SO-2', parcels: [a] },
    { soNumber: 'SO-3', parcels: [parcel({ doId: 'c', doNumber: 'HC-DO-C', status: 'IN_TRANSIT', statusLabel: 'In Transit' })] },
  ],
};

describe('which site shows the test tools', () => {
  it.each(['houzs-erp-staging.pages.dev', 'localhost'])('%s does', (host) => expect(isTestSite(host)).toBe(true));
  it.each(['erp.houzscentury.com', 'erp.2990shome.com', 'houzs-erp.pages.dev', 'x.houzs-erp-staging.pages.dev.example.com'])('%s does not', (host) => expect(isTestSite(host)).toBe(false));
});

it('offers the 12 statuses the TMS takes', () => {
  expect([...TEST_STEPS, ...TEST_PROBLEMS].map((s) => s.value)).toEqual([
    'PENDING_PICKUP', 'PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'PICKUP_FAILED', 'ON_HOLD', 'DAMAGED', 'LOST', 'RETURNING', 'RETURN_FAILED', 'RETURNED', 'CANCELLED',
  ]);
});

describe.each([['desktop', CourierTestBar], ['phone', MobileCourierTestBar]] as const)('the test bar on the %s', (_, Bar) => {
  function Page({ list }: { list: ParcelList | undefined }) {
    useQuery({ queryKey: [...COURIER_PARCELS_KEY, 'created'], queryFn: h.load });
    return <Bar list={list} />;
  }
  const open = (list: ParcelList | undefined) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = (l: ParcelList | undefined) => <QueryClientProvider client={client}><Page list={l} /></QueryClientProvider>;
    const { rerender } = render(page(list));
    return (l: ParcelList) => rerender(page(l));
  };
  const pick = (what: string, value: string) => fireEvent.change(screen.getByLabelText(what), { target: { value } });
  const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }));

  beforeEach(() => {
    h.post.mockReset().mockImplementation(async (_path: string, body: unknown) => body);
    h.load.mockReset().mockResolvedValue(true);
    h.notify.mockReset();
  });
  afterEach(cleanup);

  it('offers each parcel with an SPX order once', () => {
    open(LIST);
    expect(within(screen.getByLabelText('Parcel')).getAllByRole('option').map((o) => o.textContent)).toEqual(['HC-DO-A - Pending Pickup', 'HC-DO-C - In Transit']);
  });

  it('sends the picked parcel and status, says so, and loads the list again', async () => {
    open(LIST);
    await waitFor(() => expect(h.load).toHaveBeenCalledTimes(1));
    pick('Parcel', 'c');
    pick('Status', 'DELIVERED');
    send();
    expect(await screen.findByText('Test message sent for HC-DO-C: Delivered.')).toBeTruthy();
    expect(h.post).toHaveBeenCalledExactlyOnceWith('/test/parcels/status', { doId: 'c', status: 'DELIVERED' }, { idempotencyKey: null });
    await waitFor(() => expect(h.load.mock.calls.length).toBeGreaterThan(1));
  });

  it('keeps the parcel it sent when the list comes back in another order', async () => {
    const show = open(LIST);
    send();
    await screen.findByText('Test message sent for HC-DO-A: Picked up.');
    show({ ...LIST, salesOrders: [...LIST.salesOrders].reverse() });
    expect((screen.getByLabelText('Parcel') as HTMLSelectElement).value).toBe('a');
  });

  it('keeps the parcel it sent when that parcel leaves the list', async () => {
    const show = open(LIST);
    send();
    await screen.findByText('Test message sent for HC-DO-A: Picked up.');
    show({ ...LIST, salesOrders: [LIST.salesOrders[2]!] });
    pick('Status', 'DELIVERED');
    send();
    await screen.findByText('Test message sent for HC-DO-A: Delivered.');
    expect(h.post).toHaveBeenLastCalledWith('/test/parcels/status', { doId: 'a', status: 'DELIVERED' }, { idempotencyKey: null });
  });

  it('keeps the parcel on screen once a status is picked, when the list comes back in another order', () => {
    const show = open(LIST);
    pick('Status', 'DELIVERED');
    show({ ...LIST, salesOrders: [...LIST.salesOrders].reverse() });
    expect((screen.getByLabelText('Parcel') as HTMLSelectElement).value).toBe('a');
  });

  it('shows why the TMS refused, and no success', async () => {
    h.post.mockRejectedValue(new Error('This delivery order has no test parcel.'));
    open(LIST);
    send();
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('The test message was not sent') })));
    expect(JSON.stringify(h.notify.mock.calls)).toContain('This delivery order has no test parcel.');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('cannot send when no parcel has an SPX order', () => {
    open({ ...LIST, salesOrders: [] });
    expect(screen.getByText('No parcel with an SPX order on this page.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
