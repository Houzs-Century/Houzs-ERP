import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParcelsToPack, ParcelToPack, ScanResult } from '../vendor/scm/lib/awb-scan';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), names: vi.fn(), start: vi.fn(async () => {}), stop: vi.fn(), read: (_: string): void => {} }));
vi.mock('../lib/tmsClient', () => ({ tms: { get: h.get, post: h.post } }));
vi.mock('../vendor/scm/lib/authed-fetch', () => ({ authedFetch: h.names }));
vi.mock('../lib/activeCompany', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getActiveCompanyId: () => 1 }));
vi.mock('../lib/use-qr-scanner', () => ({
  useQrScanner: (onRead: (v: string) => void) => {
    h.read = onRead;
    return { videoRef: { current: null }, scanning: false, cameraError: null, torchSupported: false, torchOn: false, start: h.start, stop: h.stop, toggleTorch: async () => {} };
  },
}));

import { MobileAwbScan } from './MobileAwbScan';

const PG = { id: '8a2b4c6d-0000-4000-8000-000000000003', code: 'PG', name: 'PG Warehouse' };
const KL = { id: '8a2b4c6d-0000-4000-8000-000000000004', code: 'KL', name: 'KL Warehouse' };
const parcel = (over: Partial<ParcelToPack>): ParcelToPack => ({
  doId: 'a', doNumber: 'HC-DO-1', soNumbers: ['HC-SO-1'], parcelNo: 1, parcelCount: 2, customerName: 'Tan Mei Ling', items: [{ name: 'Cushion cover', quantity: 2 }],
  warehouseId: PG.id, courier: 'SPX', trackingNo: 'SPXMY1', status: 'BOOKED', statusLabel: 'Pending Pickup', statusAt: '2026-12-29T01:00:00.000Z',
  pickupSlot: { start: '2026-12-30T01:00:00.000Z', end: '2026-12-30T04:00:00.000Z' }, packedAt: null, packedByUserId: null, whatsapp: null, ...over,
});
const packedOne = parcel({ status: 'PACKED', statusLabel: 'Packed', packedAt: '2026-12-29T01:43:00.000Z', packedByUserId: 42 });
const answer = (over: Partial<ScanResult>): ScanResult => ({ result: 'PACKED', message: 'Packed. Put it with the parcels for pickup.', parcel: packedOne, otherWarehouse: null, whatsapp: null, ...over });
const failure = (over: Record<string, unknown>) => Object.assign(new Error('from the TMS'), { code: null, transient: false, ...over });

let list: ParcelsToPack;
const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MobileAwbScan onBack={null} /></QueryClientProvider>,
);
const openInPg = async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'PG Warehouse' }));
  await screen.findByText('1 left to pack');
};
const camera = (code: string) => act(async () => { h.read(code); await Promise.resolve(); });
const type = (code: string) => {
  fireEvent.change(screen.getByLabelText('Tracking number'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Check' }));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T04:00:00.000Z') });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  localStorage.clear();
  list = { warehouses: [PG, KL], toPack: [parcel({})], packed: [] };
  h.get.mockReset().mockImplementation(async () => list);
  h.post.mockReset().mockResolvedValue(answer({}));
  h.start.mockClear();
  h.names.mockReset().mockResolvedValue({ names: [{ id: 42, name: 'Ali' }] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the warehouse', () => {
  it('is asked once, then remembered by the phone', async () => {
    await openInPg();
    cleanup();
    open();
    await screen.findByText('1 left to pack');
    expect(screen.queryByText('Which warehouse are you in?')).toBeNull();
    expect(h.get).toHaveBeenLastCalledWith(`/parcels/to-pack?warehouseId=${PG.id}`, expect.anything());
  });

  it('is asked again when the TMS no longer knows it', async () => {
    h.post.mockRejectedValue(failure({ code: 'warehouse_not_found' }));
    await openInPg();
    await camera('SPXMY1');
    expect(await screen.findByText('Which warehouse are you in?')).toBeTruthy();
  });

  it('is asked again when the list no longer has it, instead of counting 0', async () => {
    await openInPg();
    cleanup();
    list = { warehouses: [KL], toPack: [], packed: [] };
    open();
    expect(await screen.findByRole('button', { name: 'KL Warehouse' })).toBeTruthy();
    expect(screen.queryByText('0 left to pack')).toBeNull();
  });

  it('stays when the ERP gave no list of warehouses', async () => {
    await openInPg();
    cleanup();
    list = { ...list, warehouses: null };
    open();
    expect(await screen.findByText('1 left to pack')).toBeTruthy();
  });

  it('says so when the ERP gave no list of warehouses', async () => {
    list = { ...list, warehouses: null };
    open();
    expect(await screen.findByText(/The warehouses could not be loaded/)).toBeTruthy();
  });
});

describe('a scan', () => {
  it('sends what the camera read with the warehouse, shows the parcel and counts again', async () => {
    await openInPg();
    list = { ...list, toPack: [], packed: [packedOne] };
    await camera('spxmy1 ');
    expect(await screen.findByText('Packed. Put it with the parcels for pickup.')).toBeTruthy();
    expect(h.post).toHaveBeenCalledWith('/parcels/scan', { trackingNo: 'SPXMY1', warehouseId: PG.id }, { idempotencyKey: null });
    expect(screen.getByText('Tan Mei Ling')).toBeTruthy();
    expect(await screen.findByText('0 left to pack')).toBeTruthy();
  });

  it('does not turn Packed into Already packed while the camera still sees the same label', async () => {
    await openInPg();
    await camera('SPXMY1');
    await screen.findByText('Packed. Put it with the parcels for pickup.');
    await camera('SPXMY1');
    expect(h.post).toHaveBeenCalledTimes(1);
    type('SPXMY1');
    await waitFor(() => expect(h.post).toHaveBeenCalledTimes(2));
  });

  it('is not sent twice while its answer is on the way, but the next label is', async () => {
    let first: (a: ScanResult) => void = () => {};
    h.post.mockReturnValueOnce(new Promise((r) => { first = r; }));
    await openInPg();
    await camera('SPXMY1');
    await camera('SPXMY1');
    await camera('SPXMY2');
    await act(async () => { first(answer({})); });
    await waitFor(() => expect(h.post.mock.calls.map((c) => (c[1] as { trackingNo: string }).trackingNo)).toEqual(['SPXMY1', 'SPXMY2']));
  });

  it('asks again when the camera sees a refused label again', async () => {
    h.post.mockResolvedValueOnce(answer({ result: 'CANCEL_ASKED', message: 'Wait.' }));
    await openInPg();
    await camera('SPXMY1');
    await screen.findByText('Cancel not confirmed');
    await camera('SPXMY1');
    expect(await screen.findByText('Packed. Put it with the parcels for pickup.')).toBeTruthy();
  });

  it.each([
    ['CANCELLED', 'Cancelled', 'b-red'],
    ['CANCEL_ASKED', 'Cancel not confirmed', 'b-red'],
    ['COLLECTED', 'In Transit', 'b-grey'],
    ['ALREADY_PACKED', 'Already packed', 'b-amber'],
  ] as const)('%s shows "%s"', async (result, word, colour) => {
    h.post.mockResolvedValue(answer({ result, message: 'What to do.', parcel: parcel({ statusLabel: 'In Transit' }) }));
    await openInPg();
    await camera('SPXMY1');
    expect((await screen.findByText(word)).className).toContain(colour);
    expect(screen.getByText('What to do.')).toBeTruthy();
  });

  it('says who packed a parcel before', async () => {
    h.post.mockResolvedValue(answer({ result: 'ALREADY_PACKED', message: 'This parcel was already packed on 29 Dec, 09:43.' }));
    await openInPg();
    await camera('SPXMY1');
    expect(await screen.findByText(/Scanned by Ali\./)).toBeTruthy();
  });

  it('shows a barcode that is not ours in red', async () => {
    h.post.mockResolvedValue(answer({ result: 'NOT_FOUND', message: 'Not one of our parcels.', parcel: null }));
    await openInPg();
    await camera('9555012345678');
    expect((await screen.findByText('Not found')).className).toContain('b-red');
  });

  it('can be made again by the camera when no answer came', async () => {
    h.post.mockRejectedValueOnce(failure({ transient: true }));
    await openInPg();
    await camera('SPXMY1');
    expect(await screen.findByText('No answer arrived. Scan it again: a parcel is packed only once.')).toBeTruthy();
    await camera('SPXMY1');
    expect(await screen.findByText('Packed. Put it with the parcels for pickup.')).toBeTruthy();
  });
});

it('lists what is left first, then what is packed with the time and the name', async () => {
  list = { ...list, packed: [parcel({ ...packedOne, doId: 'b', trackingNo: 'SPXMY2' })] };
  await openInPg();
  fireEvent.click(screen.getByRole('button', { name: /See list/ }));
  const sheet = within(screen.getByRole('dialog'));
  expect(sheet.getAllByTestId('to-pack').map((row) => within(row).getByText(/SPXMY/).textContent)).toEqual(['SPXMY1', 'SPXMY2']);
  expect(await sheet.findByText('09:43 - Ali')).toBeTruthy();
});

it('stops the camera while the list is open, and starts it again after', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  await openInPg();
  expect(h.start).toHaveBeenCalledTimes(1);
  h.stop.mockClear();
  fireEvent.click(screen.getByRole('button', { name: /See list/ }));
  expect(h.stop).toHaveBeenCalledTimes(1);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(h.start).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(h.start).toHaveBeenCalledTimes(2);
});

it('shows the day of a parcel packed before today', async () => {
  list = { ...list, packed: [parcel({ ...packedOne, packedAt: '2026-12-27T01:43:00.000Z' })] };
  await openInPg();
  fireEvent.click(screen.getByRole('button', { name: /See list/ }));
  expect(await screen.findByText('2026/12/27 09:43 - Ali')).toBeTruthy();
});

it('still lists the time when the ERP does not give the name', async () => {
  h.names.mockRejectedValue(new Error('no access'));
  list = { ...list, packed: [packedOne] };
  await openInPg();
  fireEvent.click(screen.getByRole('button', { name: /See list/ }));
  expect(screen.getByText('09:43')).toBeTruthy();
});
