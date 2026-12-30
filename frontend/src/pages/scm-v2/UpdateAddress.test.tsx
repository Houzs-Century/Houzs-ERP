import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateSo } from '../../vendor/scm/lib/postage-address-update';
import type { PostageRow } from '../../vendor/scm/lib/postage-planning';

const h = vi.hoisted(() => ({ erp: vi.fn(), confirm: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: h.erp }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: vi.fn(), serviceConfirm: h.confirm }));

import { MobilePostagePlanning } from '../../mobile/MobilePostagePlanning';
import { PostagePlanningTab } from './PostagePlanningTab';

const AT = '2026-12-29T02:00:00.000Z';
const row = (soNo: string, status: PostageRow['postage_address_status']): PostageRow => ({
  so_doc_no: soNo, so_ref: null, row_type: 'so', debtor_name: `Customer ${soNo}`, phone: '0123456789', customer_state: 'Johor', postcode: '81300', regions: ['SOUTHERN'], postage_address_status: status,
  delivery_message_status: 'Done Postage', items_left: [{ itemCode: 'PIL-1', description: 'Latex Pillow', qty: 2, valueSen: 9900 }], items_left_sen: 9900, accessories_left: false,
} as unknown as PostageRow);
const ROWS = [row('SO-1', 'TO_UPDATE'), row('SO-2', null)];
let so: UpdateSo;
let postFails: string | null;
type Call = [string, { method?: string; body?: string } | undefined];
const calls = (method: string) => (h.erp.mock.calls as Call[]).filter(([, init]) => init?.method === method).map(([path, init]) => ({ path, body: JSON.parse(init!.body ?? '{}') as Record<string, unknown> }));

const show = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const SCREENS = [
  ['desktop', (canConvert: boolean) => show(<MemoryRouter><PostagePlanningTab rows={ROWS} error={null} onRetry={() => {}} ticked={new Set()} onTick={() => {}} canConvert={canConvert} /></MemoryRouter>)],
  ['phone', (canConvert: boolean) => show(<MobilePostagePlanning canConvert={canConvert} onBack={() => {}} onOpenSo={() => {}} />)],
] as const;
const SAVE = 'Save and mark address confirmed';
const openPanel = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Update address of SO-1' }));
  await screen.findByTestId('customer-words');
};
const save = () => fireEvent.click(screen.getByRole('button', { name: SAVE }));

beforeEach(() => {
  so = {
    soNumber: 'SO-1', customerName: 'Tan', phone: '+60123456789', version: 4, address1: '12 Jalan ABC', address2: 'Taman Satu', city: 'Skudai', state: 'Johor', postcode: '81300',
    refusal: null, addressLocked: null, parcelOnly: false, byAmendment: false, foldedLines: false, openDos: [],
    reply: { at: AT, event: 'postage_amend', words: 'send to 9 Jalan XYZ\nnear the shop', problem: 'The customer sent the address as one text, not in separate fields.', amendmentId: null },
  };
  postFails = null;
  h.confirm.mockReset().mockResolvedValue(true);
  h.erp.mockReset().mockImplementation(async (path: string, init?: { method?: string }) => {
    if (path === '/delivery-planning/postage') return { rows: ROWS, regions: [] };
    if (path === '/delivery-orders-mfg/postage-locks') return { locks: [], maxDays: 7 };
    if (path.startsWith('/localities')) return { localities: [{ postcode: '81300', city: 'Skudai', state: 'Johor', country: 'Malaysia' }] };
    if (path.endsWith('/amendments')) return { amendment: { id: 'am-1' }, amendments: [{ id: 'am-1' }], selfApprovable: [] };
    if (init?.method === 'PATCH') return { ok: true, version: 5 };
    if (init?.method === 'POST') { if (postFails) throw new Error(postFails); return { ok: true }; }
    return { salesOrder: so };
  });
});
afterEach(cleanup);

describe.each(SCREENS)('Update address on the %s', (_name, open) => {
  it.each([[null, 'The address from WhatsApp cannot be used.'], ['am-9', 'The address from WhatsApp is not used yet.']])('says whether the address waits for Logistic (SO Amendment %s)', async (amendmentId, heading) => {
    so.reply = { ...so.reply!, amendmentId };
    open(true);
    await openPanel();
    expect(screen.getByText(heading)).toBeTruthy();
  });

  it('marks only the SO with a reply to handle, and offers the button only to who may use it', async () => {
    open(false);
    await screen.findByText('SO-1');
    expect(screen.getAllByText('Address to update')).toHaveLength(1);
    expect(screen.getByText('Postage Confirm sent')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Update address/ })).toBeNull();
  });

  it("shows the customer's exact words, saves the correction on the SO, then marks it confirmed", async () => {
    open(true);
    await openPanel();
    expect(screen.getByTestId('customer-words').textContent).toBe('send to 9 Jalan XYZ\nnear the shop');
    fireEvent.change(screen.getByLabelText('Address Line 1'), { target: { value: '9 Jalan XYZ' } });
    fireEvent.change(screen.getByLabelText('Recipient name'), { target: { value: 'Lim' } });
    save();
    await waitFor(() => expect(screen.queryByTestId('customer-words')).toBeNull());
    expect(calls('PATCH')).toEqual([{ path: '/mfg-sales-orders/SO-1', body: {
      version: 4, address1: '9 Jalan XYZ', address2: 'Taman Satu', address3: '', address4: '', city: 'Skudai', postcode: '81300', customerState: 'Johor', debtorName: 'Lim',
    } }]);
    expect(calls('POST')).toEqual([{ path: '/delivery-orders-mfg/postage-address', body: { soNumber: 'SO-1', replyAt: AT } }]);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it('sends the correction for the parcel only when the SO has a DO, and says the DO keeps the old address', async () => {
    so = { ...so, parcelOnly: true, openDos: ['DO-1'] };
    open(true);
    await openPanel();
    expect(screen.getByText(/DO-1 was made with the address before this reply/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Address Line 1'), { target: { value: '9 Jalan XYZ' } });
    save();
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(calls('PATCH')).toEqual([]);
    expect(calls('POST')[0]!.body).toEqual({ soNumber: 'SO-1', replyAt: AT, address: { address1: '9 Jalan XYZ', address2: 'Taman Satu', city: 'Skudai', postcode: '81300', state: 'Johor' } });
  });

  it('asks first when nothing was changed', async () => {
    h.confirm.mockResolvedValue(false);
    open(true);
    await openPanel();
    save();
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    expect(calls('POST')).toEqual([]);
  });

  it('is not confirmed while the correction waits for approval', async () => {
    so = { ...so, byAmendment: true };
    open(true);
    await openPanel();
    fireEvent.change(screen.getByLabelText('Address Line 1'), { target: { value: '9 Jalan XYZ' } });
    save();
    await screen.findByText(/sent to Logistic for approval/);
    expect(calls('POST').map((c) => c.path)).toEqual(['/mfg-sales-orders/SO-1/amendments']);
  });

  it('stays open with the reason when it is refused, and will not save an empty address', async () => {
    postFails = 'The customer of SO-1 replied again just now.';
    open(true);
    await openPanel();
    fireEvent.change(screen.getByLabelText('Address Line 1'), { target: { value: ' ' } });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: SAVE }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Address Line 1'), { target: { value: '9 Jalan XYZ' } });
    save();
    await screen.findByText(/replied again just now/);
    expect(screen.getByTestId('customer-words')).toBeTruthy();
  });
});
