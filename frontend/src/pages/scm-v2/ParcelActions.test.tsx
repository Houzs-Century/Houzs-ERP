import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourierTab, ParcelList, SalesOrderParcels } from '../../vendor/scm/lib/courier-parcels';
import { parcel } from '../../vendor/scm/lib/courier-parcels.fixture';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), notify: vi.fn(), ticks: [] as string[] }));
vi.mock('../../lib/tmsClient', () => ({ tms: { get: h.get, post: h.post } }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: async () => ({ salesOrders: [] }) }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['scm.access'], position_capabilities: h.ticks }, can: () => false, pageAccess: () => 'full' }) }));
vi.mock('../../components/Layout', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: h.notify }));

import { CourierShipment } from './CourierShipment';
import { MobileCourierShipment } from '../../mobile/MobileCourierShipment';

const SOS: SalesOrderParcels[] = [
  { soNumber: 'SO-1', parcels: [parcel({ doId: 'a', doNumber: 'DO-A', parcelCount: 2, soNumbers: ['SO-1'] }), parcel({ doId: 'b', doNumber: 'DO-B', parcelNo: 2, parcelCount: 2, soNumbers: ['SO-1'] })] },
  { soNumber: 'SO-2', parcels: [parcel({ doId: 'c', doNumber: 'DO-C', soNumbers: ['SO-2'], status: 'DELIVERED', statusLabel: 'Delivered' })] },
];
let salesOrders: SalesOrderParcels[];

const wrap = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const desktop = (canBook: boolean) => {
  h.ticks = canBook ? ['scm.do.courier_manage'] : [];
  wrap(<MemoryRouter initialEntries={['/scm/courier-shipment?tab=created']}><CourierShipment /></MemoryRouter>);
};
function Phone({ canBook }: { canBook: boolean }) {
  const [tab, setTab] = useState<CourierTab>('created');
  return <MobileCourierShipment tab={tab} job={null} canBook={canBook} onView={setTab} onBack={() => {}} onOpenSo={() => {}} onOpenDo={() => {}} />;
}
const phone = (canBook: boolean) => { wrap(<Phone canBook={canBook} />); };

const box = (name: string) => screen.getByLabelText<HTMLInputElement>(`Select ${name}`);
const button = (name: string) => screen.getAllByRole<HTMLButtonElement>('button', { name }).at(-1)!;
const CANCEL = 'Cancel SPX order';

beforeEach(() => {
  salesOrders = SOS;
  h.get.mockReset().mockImplementation(async (): Promise<ParcelList> => ({ salesOrders, page: 1, pageSize: 50, totalSalesOrders: salesOrders.length, soNumbersComplete: true }));
  h.post.mockReset(); h.notify.mockReset();
});
afterEach(cleanup);

describe.each([['desktop', desktop], ['phone', phone]] as const)('cancelling a parcel on the %s', (_, open) => {
  it('needs one parcel and a reason, then sends it and closes', async () => {
    h.post.mockResolvedValue({ doId: 'a', doNumber: 'DO-A', result: 'CANCELLED', message: null });
    open(true);
    await screen.findByText('DO-A');
    fireEvent.click(box('DO-A'));
    fireEvent.click(box('DO-B'));
    expect(screen.getByText('2 selected')).toBeTruthy();
    expect(button(CANCEL).disabled).toBe(true);
    fireEvent.click(box('DO-B'));
    fireEvent.click(button(CANCEL));
    const form = within(screen.getByRole('dialog', { name: CANCEL }));
    expect(form.getByText(/the DO cannot be used again/)).toBeTruthy();
    expect(button(CANCEL).disabled).toBe(true);
    fireEvent.change(form.getByLabelText(/Reason/), { target: { value: '   ' } });
    expect(button(CANCEL).disabled).toBe(true);
    fireEvent.change(form.getByLabelText(/Reason/), { target: { value: 'Wrong address' } });
    fireEvent.click(button(CANCEL));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.post).toHaveBeenCalledExactlyOnceWith('/parcels/cancel', { doId: 'a', reason: 'Wrong address' }, { idempotencyKey: null });
    expect(screen.queryByText('1 selected')).toBeNull();
  });

  it('keeps the form and the reason when the cancel failed', async () => {
    h.post.mockRejectedValue(new Error('Someone else is working on this parcel.'));
    open(true);
    await screen.findByText('DO-A');
    fireEvent.click(box('DO-A'));
    fireEvent.click(button(CANCEL));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Wrong address' } });
    fireEvent.click(button(CANCEL));
    await waitFor(() => expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: 'Someone else is working on this parcel.' })));
    expect(screen.getByLabelText<HTMLTextAreaElement>(/Reason/).value).toBe('Wrong address');
    expect(button(CANCEL).disabled).toBe(false);
  });

  it('keeps a tick while staff search, and forgets it in another tab', async () => {
    open(true);
    await screen.findByText('DO-A');
    fireEvent.click(box('DO-A'));
    salesOrders = [SOS[1]!];
    fireEvent.change(screen.getByLabelText('Search parcels'), { target: { value: 'DO-C' } });
    await waitFor(() => expect(screen.queryByText('DO-A')).toBeNull());
    expect(screen.getByText('1 selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^All/ }));
    expect(screen.queryByText('1 selected')).toBeNull();
  });

  it('shows no ticks without Courier manage', async () => {
    open(false);
    await screen.findByText('DO-A');
    expect(screen.queryByLabelText('Select DO-A')).toBeNull();
  });
});

it('ticks a whole SO on the desktop, without the parcels that cannot be cancelled', async () => {
  desktop(true);
  await screen.findByText('DO-A');
  fireEvent.click(box('all parcels of SO-1'));
  expect(screen.getByText('2 selected')).toBeTruthy();
  fireEvent.click(box('all parcels on this page'));
  expect(screen.queryByText('2 selected')).toBeNull();
  expect(box('DO-C').disabled).toBe(true);
});
