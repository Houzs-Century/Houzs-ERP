import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourierTab, Parcel } from '../../vendor/scm/lib/courier-parcels';
import type { BookingJob, BookingResult } from '../../vendor/scm/lib/courier-booking';
import type { AddressUpdate, ReadySo } from '../../vendor/scm/lib/spx-parcels';
import { parcel } from '../../vendor/scm/lib/courier-parcels.fixture';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), ask: vi.fn(), erp: vi.fn(), notify: vi.fn(), confirm: vi.fn(), csv: vi.fn(), ticks: [] as string[] }));
vi.mock('../../lib/csv', async (orig) => ({ ...(await orig<typeof import('../../lib/csv')>()), downloadCSV: h.csv }));
vi.mock('../../lib/tmsClient', () => ({ tms: { get: h.get, post: h.post, ask: h.ask } }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: h.erp }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['scm.access'], position_capabilities: h.ticks, capabilities: { 'scm.postage.on': true } }, can: () => false, pageAccess: () => 'full' }) }));
vi.mock('../../components/Layout', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: h.notify, serviceConfirm: h.confirm }));

import { CourierShipment } from './CourierShipment';
import { MobileCourierShipment } from '../../mobile/MobileCourierShipment';

const line = (soItemId: string, warehouse: string, valueSen = 5000) => ({ soItemId, itemCode: soItemId, description: `Pillow ${soItemId}`, qty: 2, valueSen, warehouseId: `wh-${warehouse}`, warehouseName: `${warehouse} Warehouse` });
const so = (soNumber: string, over: Partial<ReadySo>): ReadySo => ({ soNumber, customer: 'code:C-1', customerName: 'Tan Mei Ling', phone: '0123456789', address: '12 Jalan ABC, Johor Bahru, Johor', state: 'Johor', postcode: '81300', addressStatus: null, problem: null, lines: [line('a', 'PG')], ...over });
const SLOTS = [{ start: '2026-12-29T02:00:00.000Z', end: '2026-12-29T05:00:00.000Z' }, { start: '2026-12-30T02:00:00.000Z', end: '2026-12-30T05:00:00.000Z' }];
const result = (doId: string, over: Partial<BookingResult>): BookingResult => ({ doId, doNumber: `HC-DO-${doId}`, result: 'BOOKED', trackingNo: 'SPXMY1', feeEstimateSen: 950, error: null, note: null, ...over });
const jobOf = (...parcels: BookingResult[]): BookingJob => ({ jobId: 'job-1', finishedAt: '2026-12-28T03:00:00.000Z', parcels });
const draft = (over: Partial<Parcel>) => parcel({ doStatus: 'DRAFT', status: null, statusLabel: null, statusAt: null, trackingNo: null, bookedAt: null, pickupSlot: null, needsAttention: true, ...over });

let ready: ReadySo[];
let addressUpdates: AddressUpdate[];
let drafts: Parcel[];
let couriers: unknown[];
let job: BookingJob;
let created: () => Promise<unknown>;
let refusedBack: Array<{ soNumber: string; message: string }>;

const Where = () => { const at = useLocation(); return <output data-testid="where">{at.pathname}{at.search}</output>; };
notifyManager.setScheduler(queueMicrotask);
let client: QueryClient;
const wrap = (node: React.ReactNode) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
};
const leave = () => fireEvent.click(screen.getByText('Leave'));
const desktop = () => {
  wrap(<MemoryRouter initialEntries={['/scm/courier-shipment']}><Routes><Route path="/scm/courier-shipment" element={<CourierShipment />} /><Route path="*" element={null} /></Routes><Link to="/elsewhere">Leave</Link><Where /></MemoryRouter>);
};
function Phone() {
  const [view, setView] = useState<{ tab: CourierTab; job: string | null } | null>({ tab: 'ready', job: null });
  return (
    <>
      {view && <MobileCourierShipment tab={view.tab} job={view.job} canBook canMoveBack onView={(tab, j) => setView({ tab, job: j })} onBack={() => {}} onOpenSo={() => {}} onOpenDo={() => {}} />}
      <button type="button" onClick={() => setView(null)}>Leave</button><output data-testid="where">{view?.tab ?? '/elsewhere'}</output>
    </>
  );
}
const phone = () => { wrap(<Phone />); };

const sent = (path: string) => h.post.mock.calls.filter(([p]) => p === path);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string | RegExp) => screen.getAllByRole<HTMLButtonElement>('button', { name }).at(-1)!;
const press = (name: string | RegExp) => fireEvent.click(button(name));
async function toStep2() {
  fireEvent.click(await screen.findByLabelText('Select SO-1'));
  press('Create SPX Orders (1)');
  type('Weight of parcel 1 of SO-1 (kg)', '1.5');
  press('Next: pickup and fee');
  await screen.findByRole('option', { name: '10:00 - 13:00' });
}

beforeEach(() => {
  ready = [so('SO-1', {})];
  addressUpdates = [];
  drafts = [];
  couriers = [{ code: 'SPX', name: 'SPX', pickupSlots: SLOTS, problem: null }];
  job = jobOf(result('d1', {}));
  created = async () => ({ parcels: [{ index: 0, doId: 'd1', doNumber: 'HC-DO-d1', detailsSaved: true }] });
  h.ticks = ['scm.do.courier_manage'];
  refusedBack = [];
  h.notify.mockReset();
  h.confirm.mockReset().mockResolvedValue(true);
  h.erp.mockReset().mockImplementation(async (path: string) => (path.endsWith('/undo') ? { done: [], refused: refusedBack } : path.endsWith('/postage-ready')
    ? { salesOrders: ready, addressUpdates } : { deliveryOrder: { warehouse_id: 'wh-PG' }, items: [{ line_total_sen: 5000 }, { line_total_sen: 200 }] }));
  h.get.mockReset().mockImplementation(async (path: string) => {
    if (path === '/couriers') return { couriers };
    if (path.startsWith('/parcels/bookings/')) return job;
    const list = path.includes('NOT_BOOKED') ? drafts : [];
    return { salesOrders: list.map((p) => ({ soNumber: p.soNumbers[0], parcels: [p] })), page: 1, pageSize: 50, totalSalesOrders: list.length, soNumbersComplete: true };
  });
  h.ask.mockReset().mockImplementation(async (_path: string, { parcels }: { parcels: unknown[] }) => ({ estimates: parcels.map(() => ({ feeSen: 950, problem: null })) }));
  h.post.mockReset().mockImplementation(async (path: string) => (path === '/parcels' ? created() : job));
});
afterEach(cleanup);

describe.each([['desktop', desktop], ['phone', phone]] as const)('Create SPX Orders on the %s', (_name, open) => {
  it('moves a converted SO back to Postage Planning, and says so when the server refuses', async () => {
    open();
    fireEvent.click(await screen.findByLabelText('Move SO-1 back'));
    await waitFor(() => expect(h.erp).toHaveBeenCalledWith('/delivery-orders-mfg/postage-convert/undo', { method: 'POST', body: JSON.stringify({ soNumbers: ['SO-1'] }) }));
    expect(h.notify).not.toHaveBeenCalled();
    refusedBack = [{ soNumber: 'SO-1', message: 'SO-1 is being edited by someone else.' }];
    await waitFor(() => expect(screen.getByLabelText<HTMLButtonElement>('Move SO-1 back').disabled).toBe(false));
    fireEvent.click(screen.getByLabelText('Move SO-1 back'));
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ body: 'SO-1 is being edited by someone else.' })));
  });
  it('shows the reply of a customer whose SO is on no list, and why it is on none', async () => {
    addressUpdates = [
      { soNumber: 'SO-8', customerName: 'Lim', doNumbers: ['DO-8'], words: 'send to 9 Jalan XYZ' },
      { soNumber: 'SO-9', customerName: 'Wong', doNumbers: [], words: 'send to my shop' },
    ];
    open();
    expect(await screen.findByText(/The customer replied after DO-8 was made\./)).toBeTruthy();
    expect(screen.getByText(/this SO is on no postage list now, for example because it has goods for the lorry\./)).toBeTruthy();
    for (const u of addressUpdates) {
      expect(screen.getByText(u.words)).toBeTruthy();
      expect(screen.getByRole('button', { name: `Update address of ${u.soNumber}, on no list` })).toBeTruthy();
    }
  });
  it('asks before closing only when staff typed a weight themselves', async () => {
    ready = [so('SO-1', { lines: [{ ...line('a', 'PG'), pack: { weightG: 1400, sizeMm: null } }] })];
    open();
    const start = async () => { press('Create SPX Orders (1)'); await screen.findByText('Weight from product data: 2 x 1.40 kg'); };
    const shut = async () => { fireEvent.click(screen.getAllByRole('button', { name: /^(Cancel|Close)$/ }).at(-1)!); await waitFor(() => expect(screen.queryByLabelText('Weight of parcel 1 of SO-1 (kg)')).toBeNull()); };
    fireEvent.click(await screen.findByLabelText('Select SO-1'));
    await start();
    await shut();
    expect(h.confirm).not.toHaveBeenCalled();
    await start();
    type('Weight of parcel 1 of SO-1 (kg)', '1.5');
    await shut();
    expect(h.confirm).toHaveBeenCalledTimes(1);
  });
  it('makes the drafts, books them with the slot picked, and shows the created orders', async () => {
    open();
    await toStep2();
    fireEvent.change(screen.getByLabelText('Pickup date'), { target: { value: '2026/12/30' } });
    press('Create SPX Orders (1)');
    expect(await screen.findByText('1 SPX order created.')).toBeTruthy();
    expect(sent('/parcels')[0]).toEqual(['/parcels', { courier: 'SPX', parcels: [{
      warehouseId: 'wh-PG', lines: [{ soItemId: 'a', qty: 2 }],
      details: { returnWarehouseId: 'wh-PG', weightG: 1500, lengthMm: null, widthMm: null, heightMm: null, declaredValueSen: 5000 },
    }] }, { idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
    expect(sent('/parcels/book')[0]![1]).toEqual({ courier: 'SPX', pickupSlot: SLOTS[1], parcels: [{ doId: 'd1', details: null }] });
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('created'));
  });
  it('starts with one parcel for each warehouse and stops goods of two warehouses in one parcel', async () => {
    ready = [so('SO-1', { lines: [line('a', 'PG'), line('b', 'KL')] })];
    open();
    fireEvent.click(await screen.findByLabelText('Select SO-1'));
    press('Create SPX Orders (1)');
    type('Weight of parcel 1 of SO-1 (kg)', '1');
    type('Weight of parcel 2 of SO-1 (kg)', '1');
    const next = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Next: pickup and fee' });
    expect(next().disabled).toBe(false);
    type('Parcel of Pillow b', '0');
    expect(screen.getByText(/^Items from 2 warehouses/)).toBeTruthy();
    expect(screen.getByText('No items - remove this parcel')).toBeTruthy();
    expect(next().disabled).toBe(true);
  });
  it('sends the weight with the booking when the draft could not keep it', async () => {
    created = async () => ({ parcels: [{ index: 0, doId: 'd1', doNumber: 'HC-DO-d1', detailsSaved: false }] });
    open();
    await toStep2();
    press('Create SPX Orders (1)');
    await screen.findByText('1 SPX order created.');
    expect(sent('/parcels/book')[0]![1].parcels[0].details).toMatchObject({ weightG: 1500, declaredValueSen: 5000 });
  });
  it('keeps the key while nobody knows whether the drafts were made, and takes a new one after a refusal', async () => {
    created = async () => { throw Object.assign(new Error('The ERP gave no answer.'), { transient: true }); };
    open();
    await toStep2();
    press('Create SPX Orders (1)');
    expect(await screen.findByText(/The ERP gave no answer\./)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Back' }).disabled).toBe(true);
    created = async () => { throw Object.assign(new Error('We could not renew your sign-in.'), { transient: false }); };
    press('Create SPX Orders (1)');
    expect(await screen.findByText(/We could not renew your sign-in\./)).toBeTruthy();
    expect(screen.queryByText('Nothing was created.')).toBeNull();
    created = async () => { throw Object.assign(new Error('SO-1 is on hold.'), { transient: false, code: 'parcels_refused' }); };
    press('Create SPX Orders (1)');
    expect(await screen.findByText(/SO-1 is on hold\./)).toBeTruthy();
    expect(screen.getByText('Nothing was created.')).toBeTruthy();
    press('Create SPX Orders (1)');
    await waitFor(() => expect(sent('/parcels')).toHaveLength(4));
    const keys = sent('/parcels').map((c) => c[2].idempotencyKey);
    expect(new Set(keys.slice(0, 3)).size).toBe(1);
    expect(keys[3]).not.toBe(keys[2]);
    expect(sent('/parcels/book')).toHaveLength(0);
  });
  it('shows why each parcel failed, stays on the tab, and finishes what SPX already has without a slot', async () => {
    job = jobOf(result('d1', { result: 'FAILED', error: { kind: 'DATA', message: 'The phone number is not valid.' } }), result('d2', { result: 'ERP_PENDING', error: { kind: 'SYSTEM', message: 'The DO is not updated yet.' } }));
    open();
    await toStep2();
    press('Create SPX Orders (1)');
    const box = await screen.findByText('0 SPX orders created, 2 failed.');
    expect(within(box.closest('[role=status]')!).getByText(/The phone number is not valid\./)).toBeTruthy();
    expect(screen.getByTestId('where').textContent).not.toContain('created');
    press('Try again now');
    await waitFor(() => expect(sent('/parcels/book')).toHaveLength(2));
    expect(sent('/parcels/book')[1]![1]).toEqual({ courier: null, pickupSlot: null, parcels: [{ doId: 'd2', details: null }] });
  });
  it('asks SPX for slots only when the slot is picked, and says so when the picked one is gone', async () => {
    const now = vi.spyOn(Date, 'now');
    open();
    fireEvent.click(await screen.findByLabelText('Select SO-1'));
    press('Create SPX Orders (1)');
    expect(h.get.mock.calls.some(([p]) => p === '/couriers')).toBe(false);
    type('Weight of parcel 1 of SO-1 (kg)', '1.5');
    press('Next: pickup and fee');
    await screen.findByRole('option', { name: '10:00 - 13:00' });
    press('Back');
    couriers = [{ code: 'SPX', name: 'SPX', pickupSlots: SLOTS.slice(1), problem: null }];
    now.mockReturnValue(new Date().getTime() + 120_000);
    press('Next: pickup and fee');
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Pickup date').value).toBe('2026/12/30'));
    expect(screen.queryByText(/no longer offers the slot/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Pickup date'), { target: { value: '2026/12/30' } });
    press('Back');
    couriers = [{ code: 'SPX', name: 'SPX', pickupSlots: SLOTS.slice(0, 1), problem: null }];
    now.mockReturnValue(new Date().getTime() + 240_000);
    press('Next: pickup and fee');
    expect(await screen.findByText(/SPX no longer offers the slot you picked\./)).toBeTruthy();
    now.mockRestore();
  });
  it('books on without moving staff who left the page', async () => {
    let answer: (made: unknown) => void = () => {};
    created = () => new Promise((resolve) => { answer = resolve; });
    open();
    await toStep2();
    press('Create SPX Orders (1)');
    await screen.findByRole('button', { name: 'Creating...' });
    leave();
    answer({ parcels: [{ index: 0, doId: 'd1', doNumber: 'HC-DO-d1', detailsSaved: true }] });
    await waitFor(() => expect(sent('/parcels/book')).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/elsewhere'));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/elsewhere'));
  });
  it('tells staff who left the page why the drafts were refused', async () => {
    let refuse: (e: Error) => void = () => {};
    created = () => new Promise((_resolve, reject) => { refuse = reject; });
    open();
    await toStep2();
    press('Create SPX Orders (1)');
    await screen.findByRole('button', { name: 'Creating...' });
    leave();
    refuse(new Error('SO-1 is on hold.'));
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'The SPX orders were not created', body: 'SO-1 is on hold.' })));
  });
  it('asks SPX for the fee when step 2 opens, and shows each fee and the total', async () => {
    ready = [so('SO-1', { lines: [line('a', 'PG'), line('b', 'KL', 11800)] })];
    h.ask.mockResolvedValue({ estimates: [{ feeSen: 950, problem: null }, { feeSen: 1205, problem: null }] });
    open();
    fireEvent.click(await screen.findByLabelText('Select SO-1'));
    press('Create SPX Orders (1)');
    type('Weight of parcel 1 of SO-1 (kg)', '1.5');
    type('Weight of parcel 2 of SO-1 (kg)', '2');
    expect(h.ask).not.toHaveBeenCalled();
    press('Next: pickup and fee');
    expect(await screen.findByText('Estimated shipping fee RM 21.55')).toBeTruthy();
    expect(screen.getByText(/RM 9\.50$/)).toBeTruthy();
    expect(screen.getByText(/RM 12\.05$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ask again' })).toBeNull();
    const recipient = { address: '12 Jalan ABC, Johor Bahru, Johor', postcode: '81300' };
    const size = { lengthMm: null, widthMm: null, heightMm: null };
    expect(h.ask.mock.calls).toEqual([['/parcels/fee-estimates', { courier: 'SPX', parcels: [
      { warehouseId: 'wh-PG', recipient, details: { returnWarehouseId: 'wh-PG', weightG: 1500, ...size, declaredValueSen: 5000 } },
      { warehouseId: 'wh-KL', recipient, details: { returnWarehouseId: 'wh-KL', weightG: 2000, ...size, declaredValueSen: 11800 } },
    ] }]]);
  });
  it('shows why a parcel has no fee, leaves it out of the total, and still books', async () => {
    ready = [so('SO-1', { lines: [line('a', 'PG'), line('b', 'KL')] })];
    h.ask.mockResolvedValue({ estimates: [{ feeSen: 950, problem: null }, { feeSen: null, problem: 'SPX does not deliver to this postcode.' }] });
    open();
    fireEvent.click(await screen.findByLabelText('Select SO-1'));
    press('Create SPX Orders (1)');
    type('Weight of parcel 1 of SO-1 (kg)', '1');
    type('Weight of parcel 2 of SO-1 (kg)', '1');
    press('Next: pickup and fee');
    expect(await screen.findByText('Estimated shipping fee RM 9.50')).toBeTruthy();
    expect(screen.getByText(/SPX does not deliver to this postcode\.$/)).toBeTruthy();
    expect(screen.getByText(/^1 of 2 parcels has no fee estimate and is not in this total\. You can still create the SPX orders\./)).toBeTruthy();
    await screen.findByRole('option', { name: '10:00 - 13:00' });
    press('Create SPX Orders (2)');
    await waitFor(() => expect(sent('/parcels')).toHaveLength(1));
  });
  it('gives no total when no parcel has a fee, and does not blame SPX', async () => {
    h.ask.mockResolvedValue({ estimates: [{ feeSen: null, problem: 'The sending warehouse has no sender details.' }] });
    open();
    await toStep2();
    expect(await screen.findByText('Estimated shipping fee -')).toBeTruthy();
    expect(screen.getByText(/^There is no fee estimate\. You can still create the SPX orders\./)).toBeTruthy();
  });
  it('says when the estimate failed, still lets staff create, and asks again on a press', async () => {
    h.ask.mockRejectedValueOnce(new Error('Courier is not available yet, please contact IT.'));
    open();
    await toStep2();
    expect(await screen.findByText(/^The fee estimate could not be loaded\. Courier is not available yet, please contact IT\./)).toBeTruthy();
    expect(button('Create SPX Orders (1)').disabled).toBe(false);
    expect(h.ask).toHaveBeenCalledTimes(1);
    press('Ask again');
    expect(await screen.findByText('Estimated shipping fee RM 9.50')).toBeTruthy();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
    expect(h.ask).toHaveBeenCalledTimes(2);
  });
  it('asks once for the same parcels, and anew after a change without showing the old fee', async () => {
    open();
    await toStep2();
    await screen.findByText('Estimated shipping fee RM 9.50');
    press('Back');
    press('Next: pickup and fee');
    expect(await screen.findByText('Estimated shipping fee RM 9.50')).toBeTruthy();
    expect(h.ask).toHaveBeenCalledTimes(1);
    press('Back');
    type('Length of parcel 1 of SO-1 (cm)', '40');
    type('Width of parcel 1 of SO-1 (cm)', '30');
    type('Height of parcel 1 of SO-1 (cm)', '20');
    let answer: (value: unknown) => void = () => {};
    h.ask.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    press('Next: pickup and fee');
    expect(await screen.findByText('Estimated shipping fee Asking SPX...')).toBeTruthy();
    expect(screen.queryByText(/RM 9\.50/)).toBeNull();
    answer({ estimates: [{ feeSen: 1400, problem: null }] });
    expect(await screen.findByText('Estimated shipping fee RM 14.00')).toBeTruthy();
    expect(h.ask.mock.calls[1]![1].parcels[0].details).toMatchObject({ lengthMm: 400, widthMm: 300, heightMm: 200 });
  });
  it('keeps the fee when a save in another tab refreshes every list', async () => {
    open();
    await toStep2();
    await screen.findByText('Estimated shipping fee RM 9.50');
    const lists = h.get.mock.calls.length;
    await act(() => client.invalidateQueries());
    expect(h.get.mock.calls.length).toBeGreaterThan(lists);
    press('Back');
    press('Next: pickup and fee');
    expect(await screen.findByText('Estimated shipping fee RM 9.50')).toBeTruthy();
    expect(h.ask).toHaveBeenCalledTimes(1);
  });
  it('creates the orders while SPX has not answered with a fee', async () => {
    h.ask.mockReturnValue(new Promise(() => {}));
    open();
    await toStep2();
    expect(screen.getByText('You can create the SPX orders without waiting for the fee.')).toBeTruthy();
    press('Create SPX Orders (1)');
    expect(await screen.findByText('1 SPX order created.')).toBeTruthy();
  });
  it('says why there is no pickup slot, and does not book', async () => {
    couriers = [{ code: 'SPX', name: 'SPX', pickupSlots: [], problem: 'SPX did not answer.' }];
    open();
    fireEvent.click(await screen.findByLabelText('Select SO-1'));
    press('Create SPX Orders (1)');
    type('Weight of parcel 1 of SO-1 (kg)', '1.5');
    press('Next: pickup and fee');
    expect(await screen.findByText(/SPX did not answer\./)).toBeTruthy();
    expect(button('Create SPX Orders (1)').disabled).toBe(true);
  });
  const addressOf = (soNumber: string, address1: string) => ({ soNumber, customerName: 'Tan Mei Ling', phone: '0123456789', address1, address2: null, city: 'Johor Bahru', state: 'Johor', postcode: '81300' });
  const askOnePlace = () => { throw Object.assign(new Error('The SOs in this parcel have different addresses.'), {
    transient: false, code: 'parcels_refused', answer: { addressesDiffer: { index: 0, addresses: [addressOf('SO-1', '12 Jalan ABC'), addressOf('SO-2', 'No 12 Jln ABC')] } } }); };
  async function shareAndCreate(day: string | null = null) {
    ready = [so('SO-1', {}), so('SO-2', { address: 'No 12 Jln ABC', lines: [line('b', 'PG')] })];
    created = async () => askOnePlace();
    open();
    fireEvent.click(await screen.findByLabelText('Select SO-1'));
    fireEvent.click(screen.getByLabelText('Select SO-2'));
    press('Create SPX Orders (2)');
    fireEvent.change(screen.getByLabelText('Parcel of Pillow b'), { target: { value: screen.getByRole<HTMLOptionElement>('option', { name: 'With SO-1, parcel 1' }).value } });
    expect(screen.getByText('No parcel of its own.')).toBeTruthy();
    type('Weight of parcel 1 of SO-1 (kg)', '1.5');
    press('Next: pickup and fee');
    await screen.findByRole('option', { name: '10:00 - 13:00' });
    if (day) fireEvent.change(screen.getByLabelText('Pickup date'), { target: { value: day } });
    press('Create SPX Orders (1)');
    await screen.findByText('Which address should the parcel use?');
  }
  it('puts goods of two SOs in one parcel, and sends the address staff pick with a new key', async () => {
    await shareAndCreate();
    expect(screen.getByText('No 12 Jln ABC')).toBeTruthy();
    expect(button('Same place, use this address').disabled).toBe(true);
    created = async () => ({ parcels: [{ index: 0, doId: 'd1', doNumber: 'HC-DO-d1', detailsSaved: true }] });
    fireEvent.click(screen.getByLabelText('Use the address of SO-2'));
    press('Same place, use this address');
    expect(await screen.findByText('1 SPX order created.')).toBeTruthy();
    const [first, second] = sent('/parcels');
    expect(first![1].parcels).toMatchObject([{ lines: [{ soItemId: 'a', qty: 2 }, { soItemId: 'b', qty: 2 }], details: { declaredValueSen: 10000 } }]);
    expect(first![1].parcels[0]).not.toHaveProperty('addressSoNumber');
    expect(second![1].parcels[0].addressSoNumber).toBe('SO-2');
    expect(second![2].idempotencyKey).not.toBe(first![2].idempotencyKey);
  });
  it('sends nothing after the pick when the picked slot is gone, and says so', async () => {
    await shareAndCreate('2026/12/30');
    couriers = [{ code: 'SPX', name: 'SPX', pickupSlots: SLOTS.slice(0, 1), problem: null }];
    await act(async () => { await client.refetchQueries({ queryKey: ['couriers'] }); });
    fireEvent.click(screen.getByLabelText('Use the address of SO-2'));
    press('Same place, use this address');
    expect(await screen.findByText(/SPX no longer offers the slot you picked\./)).toBeTruthy();
    expect(sent('/parcels')).toHaveLength(1);
    press('Create SPX Orders (1)');
    await waitFor(() => expect(sent('/parcels')).toHaveLength(2));
    expect(sent('/parcels')[1]![1].parcels[0].addressSoNumber).toBe('SO-2');
  });
  it('gives each SO its own parcel when it is not one place, and asks for the weights again', async () => {
    await shareAndCreate();
    press('Not the same place');
    expect(screen.getByLabelText<HTMLInputElement>('Weight of parcel 1 of SO-1 (kg)').value).toBe('');
    expect(screen.getByLabelText<HTMLInputElement>('Weight of parcel 1 of SO-2 (kg)').value).toBe('');
    expect(button('Next: pickup and fee').disabled).toBe(true);
    expect(sent('/parcels')).toHaveLength(1);
  });
  it('does not let SOs of two customers share a parcel', async () => {
    ready = [so('SO-1', {}), so('SO-2', { customer: 'code:C-2', lines: [line('b', 'PG')] })];
    open();
    fireEvent.click(await screen.findByLabelText('Select SO-1'));
    fireEvent.click(screen.getByLabelText('Select SO-2'));
    press('Create SPX Orders (2)');
    expect(screen.queryByRole('option', { name: /^With/ })).toBeNull();
  });
  it('does not let an SO with a problem be ticked, and says what to correct', async () => {
    ready = [so('SO-1', { problem: 'SO-1 has no phone number. Add it on the SO first.' })];
    open();
    expect(await screen.findByText('SO-1 has no phone number. Add it on the SO first.')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Select SO-1').disabled).toBe(true);
  });
  it('books a draft again, and asks for the weight it never kept', async () => {
    drafts = [draft({ doId: 'd1', doNumber: 'HC-DO-d1', weightG: null, lastError: { kind: 'DATA', message: 'The phone number is not valid.' } })];
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry HC-DO-d1' }));
    const again = await screen.findByRole<HTMLButtonElement>('button', { name: 'Book again (1)' });
    await screen.findByRole('option', { name: '10:00 - 13:00' });
    expect(again.disabled).toBe(true);
    type('Weight of HC-DO-d1 (kg)', '2');
    fireEvent.click(again);
    await waitFor(() => expect(sent('/parcels/book')).toHaveLength(1));
    expect(sent('/parcels/book')[0]![1]).toEqual({ courier: 'SPX', pickupSlot: SLOTS[0], parcels: [{ doId: 'd1', details: {
      returnWarehouseId: 'wh-PG', weightG: 2000, lengthMm: null, widthMm: null, heightMm: null, declaredValueSen: 5200 } }] });
  });

  it('says where to correct an address SPX refused, and not when SPX was only out of reach', async () => {
    drafts = [draft({ doId: 'd1', doNumber: 'HC-DO-d1', lastError: { kind: 'DATA', message: 'SPX does not deliver to this postcode.' } }),
      draft({ doId: 'd2', doNumber: 'HC-DO-d2', lastError: { kind: 'SYSTEM', message: 'SPX cannot be reached.' } })];
    open();
    await screen.findByText(/SPX cannot be reached\./);
    expect(screen.getAllByText('If the address or phone is wrong, correct it on the DO, then press Retry.')).toHaveLength(1);
  });
});

describe('the first tab', () => {
  it('shows the list but no way to book to staff with Courier view only, even when they may edit DOs', async () => {
    h.ticks = ['scm.do.courier_view'];
    drafts = [draft({ doId: 'd1', doNumber: 'HC-DO-d1', lastError: { kind: 'DATA', message: 'Refused.' } })];
    desktop();
    await screen.findByText('SO-1');
    await screen.findByText('HC-DO-d1');
    expect(screen.queryByText(/then press Retry/)).toBeNull();
    expect(screen.queryByLabelText('Select SO-1')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Retry/ })).toBeNull();
  });
  it('still shows the SOs when the TMS does not answer, and says so', async () => {
    h.get.mockRejectedValue(Object.assign(new Error('Courier is not available yet, please contact IT.'), { status: 403 }));
    desktop();
    expect(await screen.findByText('SO-1')).toBeTruthy();
    expect(await screen.findByText(/Courier is not available yet, please contact IT\./)).toBeTruthy();
  });
  it('exports the drafts and the SOs of the tab', async () => {
    drafts = [draft({ doId: 'd1', doNumber: 'HC-DO-d1' })];
    desktop();
    await screen.findByText('HC-DO-d1');
    await screen.findByText('SO-1');
    press('Export');
    expect(String(h.csv.mock.calls[0]![1])).toMatch(/HC-DO-d1[\s\S]*SO-1[\s\S]*Pillow a x2,50/);
  });
  it('tells staff when the booking could not start, and keeps the drafts', async () => {
    h.post.mockImplementation(async (path: string) => { if (path === '/parcels') return created(); throw new Error('Network error.'); });
    desktop();
    await toStep2();
    press('Create SPX Orders (1)');
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'The SPX booking was not started. The draft postage DOs are kept', body: 'Network error.' })));
  });
  it('does not say that a booking did not start when its answer was lost', async () => {
    h.post.mockImplementation(async (path: string) => { if (path === '/parcels') return created(); throw Object.assign(new Error('No answer.'), { transient: true }); });
    desktop();
    await toStep2();
    press('Create SPX Orders (1)');
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'We do not know yet whether the SPX booking started. The draft postage DOs are kept' })));
  });
});
