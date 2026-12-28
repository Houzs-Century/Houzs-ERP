import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourierTab, ParcelList, SalesOrderParcels } from '../../vendor/scm/lib/courier-parcels';
import { parcel } from '../../vendor/scm/lib/courier-parcels.fixture';

const h = vi.hoisted(() => ({ get: vi.fn(), csv: vi.fn(), notify: vi.fn() }));
vi.mock('../../lib/tmsClient', () => ({ tms: { get: h.get } }));
vi.mock('../../components/Layout', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../../lib/csv', async (orig) => ({ ...(await orig<typeof import('../../lib/csv')>()), downloadCSV: h.csv }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: h.notify }));

import { CourierShipment } from './CourierShipment';
import { MobileCourierShipment } from '../../mobile/MobileCourierShipment';

const TWO: SalesOrderParcels = { soNumber: 'HC-SO-2612-061', parcels: [
  parcel({ doId: 'a', doNumber: 'HC-DO-A', parcelNo: 1, parcelCount: 2, soNumbers: ['HC-SO-2612-061', 'HC-SO-2612-111'] }),
  parcel({ doId: 'b', doNumber: 'HC-DO-B', parcelNo: 2, parcelCount: 2, status: null, statusLabel: null, trackingNo: null, needsAttention: true, lastError: { kind: 'DATA', message: 'The phone number is not valid.' } }),
] };
const ONE: SalesOrderParcels = { soNumber: 'HC-SO-2612-049', parcels: [parcel({ doId: 'c', doNumber: 'HC-DO-C', customerName: 'Ravi Kumar' })] };

let answer: (q: URLSearchParams) => ParcelList;
const listOf = (over: Partial<ParcelList>): ParcelList => ({ salesOrders: [TWO, ONE], page: 1, pageSize: 50, totalSalesOrders: 2, soNumbersComplete: true, ...over });
const refused = (message: string) => Object.assign(new Error(message), { status: 403 });
const asked = () => h.get.mock.calls.map(([path]) => new URLSearchParams(String(path).split('?')[1]));

const Where = () => <output data-testid="where">{useLocation().search}</output>;
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const desktop = (url: string) => render(
  <QueryClientProvider client={client()}><MemoryRouter initialEntries={[url]}><CourierShipment /><Where /></MemoryRouter></QueryClientProvider>,
);
const openDo = vi.fn();
const openSo = vi.fn();
function Phone() {
  const [tab, setTab] = useState<CourierTab>('created');
  return <MobileCourierShipment tab={tab} onTab={setTab} onBack={() => {}} onOpenSo={openSo} onOpenDo={openDo} />;
}
const phone = () => render(<QueryClientProvider client={client()}><Phone /></QueryClientProvider>);

beforeEach(() => {
  answer = () => listOf({});
  h.get.mockReset().mockImplementation(async (path: string) => answer(new URLSearchParams(path.split('?')[1])));
  h.csv.mockReset(); h.notify.mockReset(); openDo.mockReset(); openSo.mockReset();
});
afterEach(cleanup);

describe('Courier Shipment on the desktop', () => {
  it('groups the parcels of one SO, and closes the group to a count of each status', async () => {
    desktop('/scm/courier-shipment');
    expect(await screen.findByText('HC-DO-A')).toBeTruthy();
    expect(screen.getAllByTestId('parcel-row')).toHaveLength(3);
    expect(screen.getByText('Parcel 2 of 2')).toBeTruthy();
    expect(screen.getByText('With HC-SO-2612-111')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide the parcels of HC-SO-2612-061' }));
    expect(screen.queryByText('HC-DO-A')).toBeNull();
    expect(within(screen.getByTestId('so-row')).getByText('1 Pending Pickup, 1 Not booked')).toBeTruthy();
  });
  it('shows why a parcel is red, and how many need action', async () => {
    desktop('/scm/courier-shipment');
    expect(await screen.findByText('The phone number is not valid.')).toBeTruthy();
    expect(screen.getByText('1 parcel on this page needs action.')).toBeTruthy();
  });
  it('keeps the tab in the address and starts at its first page', async () => {
    answer = () => listOf({ totalSalesOrders: 120 });
    desktop('/scm/courier-shipment?page=2&q=ravi');
    await screen.findByText('Page 2 of 3');
    fireEvent.click(screen.getByRole('button', { name: /^Pickup failed/ }));
    expect(screen.getByTestId('where').textContent).toBe('?q=ravi&tab=pickup-failed');
    await waitFor(() => expect(asked().some((q) => q.get('status') === 'PICKUP_FAILED' && q.get('page') === '1' && q.get('search') === 'ravi')).toBe(true));
  });
  it('goes back to the first page when the page asked for no longer exists', async () => {
    answer = (q) => (q.get('page') === '9' ? listOf({ salesOrders: [], page: 9 }) : listOf({}));
    desktop('/scm/courier-shipment?page=9');
    expect(await screen.findByText('HC-DO-A')).toBeTruthy();
    expect(screen.getByTestId('where').textContent).toBe('');
  });
  it('shows the reason of the TMS when the list fails, and tries again', async () => {
    h.get.mockRejectedValue(refused('You do not have access to courier shipments.'));
    desktop('/scm/courier-shipment');
    expect(await screen.findByText(/You do not have access to courier shipments\./)).toBeTruthy();
    h.get.mockReset().mockResolvedValue(listOf({}));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('HC-DO-A')).toBeTruthy();
  });
  it('says so when the ERP did not give every SO number', async () => {
    answer = () => listOf({ soNumbersComplete: false });
    desktop('/scm/courier-shipment');
    expect(await screen.findByRole('button', { name: 'Load again' })).toBeTruthy();
  });
  it('exports every page', async () => {
    answer = (q) => (q.get('page') === '2' ? listOf({ salesOrders: [ONE], page: 2, pageSize: 1 }) : listOf({ salesOrders: [TWO], pageSize: 1 }));
    desktop('/scm/courier-shipment');
    await screen.findByText('HC-DO-A');
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(h.csv).toHaveBeenCalled());
    expect(String(h.csv.mock.calls[0]![1])).toMatch(/HC-DO-A[\s\S]*HC-DO-B[\s\S]*HC-DO-C/);
  });
  it('tells staff why an export failed', async () => {
    desktop('/scm/courier-shipment');
    await screen.findByText('HC-DO-A');
    h.get.mockRejectedValue(new Error('Network error.'));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ body: 'Network error.' })));
    expect(h.csv).not.toHaveBeenCalled();
  });
});

describe('Courier Shipment on the phone', () => {
  it('shows the same parcels, and opens the DO and the SO', async () => {
    phone();
    fireEvent.click(await screen.findByRole('button', { name: 'HC-DO-B' }));
    expect(openDo).toHaveBeenCalledWith('b');
    fireEvent.click(screen.getByRole('button', { name: 'HC-SO-2612-061' }));
    expect(openSo).toHaveBeenCalledWith('HC-SO-2612-061');
    expect(screen.getAllByTestId('m-parcel')).toHaveLength(3);
    expect(screen.getByText('The phone number is not valid.')).toBeTruthy();
  });
  it('asks for the statuses of the chip', async () => {
    phone();
    await screen.findByRole('button', { name: 'HC-DO-A' });
    fireEvent.click(screen.getByRole('button', { name: /^Pickup failed/ }));
    expect(await screen.findByText('SPX could not collect these parcels.')).toBeTruthy();
  });
  it('shows the reason of the TMS when the list fails', async () => {
    h.get.mockRejectedValue(refused('Courier is not available yet, please contact IT.'));
    phone();
    expect((await screen.findByRole('alert')).textContent).toContain('Courier is not available yet, please contact IT.');
  });
});
