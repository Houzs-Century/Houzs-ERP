import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourierTab, ParcelList } from '../../vendor/scm/lib/courier-parcels';
import { parcel } from '../../vendor/scm/lib/courier-parcels.fixture';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), notify: vi.fn(), ticks: [] as string[] }));
vi.mock('../../lib/tmsClient', () => ({ tms: { get: h.get, post: h.post } }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: async () => ({ salesOrders: [] }) }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['scm.access'], position_capabilities: h.ticks, capabilities: { 'scm.postage.on': true } }, can: () => false, pageAccess: () => 'full' }) }));
vi.mock('../../components/Layout', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: h.notify, serviceConfirm: vi.fn() }));

import { CourierShipment } from './CourierShipment';
import { MobileCourierShipment } from '../../mobile/MobileCourierShipment';

const packed = { status: 'PACKED', statusLabel: 'Packed' } as const;
const salesOrders = [
  { soNumber: 'SO-1', parcels: [parcel({ ...packed, doId: 'a', doNumber: 'DO-A', canMarkPickedUp: true })] },
  { soNumber: 'SO-2', parcels: [parcel({ ...packed, doId: 'b', doNumber: 'DO-B', canMarkPickedUp: false })] },
  { soNumber: 'SO-3', parcels: [parcel({ ...packed, doId: 'c', doNumber: 'DO-C' })] },
];
const wrap = (node: React.ReactNode) => { render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>); };
const desktop = (tab: CourierTab, canBook: boolean) => {
  h.ticks = canBook ? ['scm.do.courier_manage'] : [];
  wrap(<MemoryRouter initialEntries={[`/scm/courier-shipment?tab=${tab}`]}><CourierShipment /></MemoryRouter>);
};
const phone = (tab: CourierTab, canBook: boolean) => wrap(<MobileCourierShipment tab={tab} job={null} canMoveBack={false} canBook={canBook} onView={() => {}} onBack={() => {}} onOpenSo={() => {}} onOpenDo={() => {}} />);
const links = () => screen.queryAllByRole('button', { name: /^Mark as picked up DO-/ });

const REASON = 'The driver signed.';
const openForm = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Mark as picked up DO-A' }));
  return within(screen.getByRole('dialog', { name: 'Mark as picked up' }));
};
const send = async () => {
  const form = await openForm();
  const act = form.getByRole<HTMLButtonElement>('button', { name: 'Mark as picked up' });
  fireEvent.change(form.getByLabelText(/How do you know/), { target: { value: '   ' } });
  expect(act.disabled).toBe(true);
  fireEvent.change(form.getByLabelText(/How do you know/), { target: { value: ` ${REASON} ` } });
  fireEvent.click(act);
};

beforeEach(() => {
  h.get.mockReset().mockImplementation(async (): Promise<ParcelList> => ({ salesOrders, page: 1, pageSize: 50, totalSalesOrders: 3, soNumbersComplete: true }));
  h.post.mockReset(); h.notify.mockReset();
});
afterEach(cleanup);

describe.each([['desktop', desktop], ['phone', phone]] as const)('marking a parcel as picked up on the %s', (_, open) => {
  it('is offered only where the TMS allows it', async () => {
    open('pickup-late', true);
    await screen.findByText('DO-C');
    expect(links().map((l) => l.getAttribute('aria-label'))).toEqual(['Mark as picked up DO-A']);
  });

  it.each([['another tab', 'created', true], ['staff without Courier manage', 'pickup-late', false]] as const)('is not offered to %s', async (_who, tab, canBook) => {
    open(tab, canBook);
    await screen.findByText('DO-A');
    expect(links()).toEqual([]);
  });

  it.each([
    ['MARKED', null, 'Marked as picked up', 'DO-A is In Transit now.'],
    ['MARKED', 'The ERP does not know it yet.', 'Marked as picked up', 'The ERP does not know it yet.'],
    ['COURIER_ANSWERED', null, 'SPX answered, so nothing was marked', 'DO-A now shows the status from SPX.'],
  ])('sends the reason once, says what happened (%s, %s) and closes', async (result, message, title, body) => {
    h.post.mockResolvedValue({ doId: 'a', doNumber: 'DO-A', result, message });
    open('pickup-late', true);
    await send();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.post).toHaveBeenCalledExactlyOnceWith('/parcels/mark-picked-up', { doId: 'a', reason: REASON }, { idempotencyKey: null });
    expect(h.notify).toHaveBeenCalledExactlyOnceWith({ title, body, tone: 'info' });
  });

  it('unticks the parcel, so nothing can be done to one that left the list', async () => {
    h.post.mockResolvedValue({ doId: 'a', doNumber: 'DO-A', result: 'MARKED', message: null });
    open('pickup-late', true);
    fireEvent.click(await screen.findByLabelText('Select DO-A'));
    expect(screen.getByText('1 selected')).toBeTruthy();
    await send();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('1 selected')).toBeNull();
  });

  it('keeps the form and the reason when it was refused', async () => {
    h.post.mockRejectedValue(new Error('Nothing changed.'));
    open('pickup-late', true);
    await send();
    await waitFor(() => expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'DO-A was not marked', body: 'Nothing changed.' })));
    expect(screen.getByLabelText<HTMLTextAreaElement>(/How do you know/).value.trim()).toBe(REASON);
  });
});
