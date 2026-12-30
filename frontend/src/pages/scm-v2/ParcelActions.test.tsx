import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourierTab, ParcelList, SalesOrderParcels } from '../../vendor/scm/lib/courier-parcels';
import { parcel } from '../../vendor/scm/lib/courier-parcels.fixture';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), notify: vi.fn(), confirm: vi.fn(), pdf: vi.fn(), ticks: [] as string[] }));
vi.mock('../../lib/tmsClient', () => ({ tms: { get: h.get, post: h.post } }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: async () => ({ salesOrders: [] }) }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['scm.access'], position_capabilities: h.ticks, capabilities: { 'scm.postage.on': true } }, can: () => false, pageAccess: () => 'full' }) }));
vi.mock('../../components/Layout', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: h.notify, serviceConfirm: h.confirm }));
vi.mock('../../vendor/scm/lib/pdf-common', () => ({ deliverPdfBlob: h.pdf }));

import { CourierShipment } from './CourierShipment';
import { ParcelActionBar } from './ParcelActions';
import { MobileParcelActionBar } from '../../mobile/MobileParcelActions';
import { MobileCourierShipment } from '../../mobile/MobileCourierShipment';

const SOS: SalesOrderParcels[] = [
  { soNumber: 'SO-1', parcels: [parcel({ doId: 'a', doNumber: 'DO-A', parcelCount: 2, soNumbers: ['SO-1'] }), parcel({ doId: 'b', doNumber: 'DO-B', parcelNo: 2, parcelCount: 2, soNumbers: ['SO-1'] })] },
  { soNumber: 'SO-2', parcels: [parcel({ doId: 'c', doNumber: 'DO-C', soNumbers: ['SO-2'], status: 'DELIVERED', statusLabel: 'Delivered' })] },
  { soNumber: 'SO-3', parcels: [parcel({ doId: 'd', doNumber: 'DO-D', soNumbers: ['SO-3'], status: 'CANCELLED', doStatus: 'CANCELLED', statusLabel: 'Cancelled' })] },
];
let salesOrders: SalesOrderParcels[];

const wrap = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const desktop = (canBook: boolean) => {
  h.ticks = canBook ? ['scm.do.courier_manage'] : [];
  wrap(<MemoryRouter initialEntries={['/scm/courier-shipment?tab=created']}><CourierShipment /></MemoryRouter>);
};
function Phone({ canBook }: { canBook: boolean }) {
  const [tab, setTab] = useState<CourierTab>('created');
  return <MobileCourierShipment tab={tab} job={null} canMoveBack={false} canBook={canBook} onView={setTab} onBack={() => {}} onOpenSo={() => {}} onOpenDo={() => {}} />;
}
const phone = (canBook: boolean) => { wrap(<Phone canBook={canBook} />); };

const box = (name: string) => screen.getByLabelText<HTMLInputElement>(`Select ${name}`);
const button = (name: string) => screen.getAllByRole<HTMLButtonElement>('button', { name }).at(-1)!;
const CANCEL = 'Cancel SPX order';

beforeEach(() => {
  salesOrders = SOS;
  h.get.mockReset().mockImplementation(async (): Promise<ParcelList> => ({ salesOrders, page: 1, pageSize: 50, totalSalesOrders: salesOrders.length, soNumbersComplete: true }));
  h.post.mockReset(); h.notify.mockReset(); h.confirm.mockReset(); h.pdf.mockReset();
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

describe.each([['desktop', desktop], ['phone', phone]] as const)('printing labels on the %s', (_, open) => {
  it('sends the ticked parcels, opens the print dialog and lists each parcel without a label', async () => {
    const shown = vi.fn();
    Object.assign(Element.prototype, { scrollIntoView: shown });
    h.post.mockResolvedValue({ files: [{ courier: 'SPX', contentType: 'application/pdf', base64: btoa('%PDF'), doIds: ['a'] }], notPrinted: [{ doId: 'c', doNumber: 'DO-C', message: 'SPX has no label for it.', canPrintAnyway: false }] });
    open(true);
    await screen.findByText('DO-A');
    fireEvent.click(box('DO-A'));
    fireEvent.click(box('DO-C'));
    fireEvent.click(button('Print labels (2)'));
    expect(await screen.findByText('1 label ready to print, 1 without a label.')).toBeTruthy();
    expect(h.post).toHaveBeenCalledExactlyOnceWith('/parcels/labels', { doIds: ['a', 'c'], printAnyway: false }, { idempotencyKey: null });
    expect(screen.getByText(/SPX has no label for it\./)).toBeTruthy();
    expect(h.pdf).toHaveBeenCalledOnce();
    expect(shown).toHaveBeenCalledOnce();
    expect(screen.queryByText('2 selected')).toBeNull();
    fireEvent.click(button('Print again'));
    expect(h.pdf).toHaveBeenCalledTimes(2);
    fireEvent.click(button('Close'));
    expect(screen.queryByText(/ready to print/)).toBeNull();
  });

  it('does not print the label of a parcel again after its cancel, nor cancel it while the label is on its way', async () => {
    let arrive: (labels: unknown) => void = () => {};
    h.post.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; })).mockResolvedValueOnce({ doId: 'a', doNumber: 'DO-A', result: 'CANCELLED', message: null });
    open(true);
    await screen.findByText('DO-A');
    fireEvent.click(box('DO-A'));
    fireEvent.click(button('Print labels (1)'));
    await screen.findByText('Getting labels...');
    expect(button(CANCEL).disabled).toBe(true);
    arrive({ files: [{ courier: 'SPX', contentType: 'application/pdf', base64: btoa('%PDF'), doIds: ['a'] }], notPrinted: [] });
    await screen.findByText('Print again');
    fireEvent.click(box('DO-A'));
    fireEvent.click(button(CANCEL));
    fireEvent.change(await screen.findByPlaceholderText('Why is this order cancelled?'), { target: { value: 'Wrong address' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: CANCEL }));
    await waitFor(() => expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'SPX order cancelled' })));
    expect(screen.queryByText('Print again')).toBeNull();
  });

  it('keeps the ticks when the labels could not be loaded', async () => {
    h.post.mockRejectedValue(new Error('Network error.'));
    open(true);
    await screen.findByText('DO-A');
    fireEvent.click(box('DO-A'));
    fireEvent.click(button('Print labels (1)'));
    await waitFor(() => expect(h.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'The labels were not printed', body: 'Network error.' })));
    expect(button('Print labels (1)').disabled).toBe(false);
  });
});

it.each([['desktop', ParcelActionBar], ['phone', MobileParcelActionBar]] as const)('prints at most 100 labels at a time on the %s', (_, Bar) => {
  const print = vi.fn();
  const bar = (n: number) => {
    const selected = Array.from({ length: n }, (_x, i) => parcel({ doId: `d${i}` }));
    return <Bar ticks={{ selected, canTick: () => true, allTicked: () => true, toggle: () => {}, clear: () => {} }} printing={{ print, printing: false, labels: null, printFile: () => {}, clear: () => {}, forgetFilesWith: () => {} }} />;
  };
  const { rerender } = wrap(bar(101));
  expect(button('Print labels (101)').disabled).toBe(true);
  rerender(<QueryClientProvider client={new QueryClient()}>{bar(100)}</QueryClientProvider>);
  fireEvent.click(button('Print labels (100)'));
  expect(print.mock.calls[0]![0]).toHaveLength(100);
});

it('ticks a whole SO on the desktop, without the parcels that have nothing to do', async () => {
  desktop(true);
  await screen.findByText('DO-A');
  fireEvent.click(box('all parcels of SO-1'));
  expect(screen.getByText('2 selected')).toBeTruthy();
  fireEvent.click(box('all parcels on this page'));
  expect(screen.getByText('3 selected')).toBeTruthy();
  fireEvent.click(box('all parcels on this page'));
  expect(screen.queryByText('3 selected')).toBeNull();
  expect(box('DO-D').disabled).toBe(true);
});
