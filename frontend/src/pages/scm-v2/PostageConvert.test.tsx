import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConvertSo } from '../../vendor/scm/lib/postage-convert';
import type { PostageRow } from '../../vendor/scm/lib/postage-planning';

const h = vi.hoisted(() => ({ erp: vi.fn(), confirm: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: h.erp }));
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: vi.fn(), serviceConfirm: h.confirm }));

import { MobilePostagePlanning } from '../../mobile/MobilePostagePlanning';
import { PostagePlanningTab } from './PostagePlanningTab';

const row = (soNo: string): PostageRow => ({
  so_doc_no: soNo, so_ref: null, row_type: 'so', debtor_name: `Customer ${soNo}`, phone: '0123456789', customer_state: 'Johor', postcode: '81300', regions: ['SOUTHERN'],
  delivery_message_status: null, items_left: [{ itemCode: 'PIL-1', description: 'Latex Pillow', qty: 2, valueSen: 9900 }], items_left_sen: 9900, accessories_left: false,
} as unknown as PostageRow);
const check = (soNumber: string, over: Partial<ConvertSo>): ConvertSo => ({
  soNumber, customerName: `Customer ${soNumber}`, phone: '0123456789', version: 4, items: [{ itemCode: 'PIL-1', description: 'Latex Pillow', qty: 2 }],
  address1: '12 Jalan ABC', address2: 'Taman Satu', city: 'Skudai', state: 'Johor', postcode: '81300', refusal: null, problem: null, addressLocked: null, parcelOnly: false, byAmendment: false, foldedLines: false, ...over,
});
const LOCALITIES = [{ postcode: '81300', city: 'Skudai', state: 'Johor', country: 'Malaysia' }, { postcode: '81000', city: 'Kulai', state: 'Johor', country: 'Malaysia' }, { postcode: '40000', city: 'Shah Alam', state: 'Selangor', country: 'Malaysia' }];

let checks: ConvertSo[];
let refused: Array<{ soNumber: string; message: string }>;
let saveFails: string | null;
let mayApprove: boolean;
let ticked: ReadonlySet<string>;
type Call = [string, { method?: string; body?: string } | undefined];
const calls = (method: string): Array<{ path: string; body: Record<string, unknown> }> =>
  (h.erp.mock.calls as Call[]).filter(([, init]) => init?.method === method).map(([path, init]) => ({ path, body: JSON.parse(init!.body ?? '{}') as Record<string, unknown> }));

function Desktop({ canConvert }: { canConvert: boolean }) {
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  ticked = on;
  return <MemoryRouter><PostagePlanningTab rows={checks.map((c) => row(c.soNumber))} error={null} onRetry={() => {}} ticked={on} onTick={setOn} canConvert={canConvert} /></MemoryRouter>;
}
const show = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const SCREENS = [
  ['desktop', (canConvert: boolean) => show(<Desktop canConvert={canConvert} />)],
  ['phone', (canConvert: boolean) => show(<MobilePostagePlanning canConvert={canConvert} onBack={() => {}} onOpenSo={() => {}} />)],
] as const;

async function openPanel(...soNumbers: string[]) {
  for (const n of soNumbers) fireEvent.click(await screen.findByLabelText(`Select ${n}`));
  fireEvent.click(screen.getByRole('button', { name: `Convert to postage (${soNumbers.length})` }));
  return (n: string) => within(screen.getByRole('region', { name: n }));
}
const convert = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
type Card = Awaited<ReturnType<typeof openPanel>> extends (n: string) => infer C ? C : never;
async function pick(card: Card, label: string, value: string) {
  await waitFor(() => expect(card.getByLabelText<HTMLInputElement>(label).disabled).toBe(false));
  fireEvent.focus(card.getByLabelText(label));
  fireEvent.change(card.getByLabelText(label), { target: { value } });
  fireEvent.mouseDown(await screen.findByRole('option', { name: value }));
}
const placeOf = (card: Card) => ['State', 'City', 'Postcode'].map((label) => card.getByLabelText<HTMLInputElement>(label).value);

beforeEach(() => {
  checks = [check('SO-1', {}), check('SO-2', {})];
  refused = [];
  saveFails = null;
  mayApprove = true;
  h.confirm.mockReset().mockResolvedValue(true);
  h.erp.mockReset().mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    if (path === '/delivery-planning/postage') return { rows: checks.map((c) => row(c.soNumber)), regions: [] };
    if (path === '/delivery-orders-mfg/postage-locks') return { locks: [], maxDays: 7 };
    if (path.startsWith('/localities')) return { localities: LOCALITIES };
    if (path.endsWith('/amendments') && !mayApprove) checks = checks.map((c) => ({ ...c, refusal: 'A new name, phone or address of SO-1 waits for approval in SO Amendments.' }));
    if (path.endsWith('/amendments')) return { amendment: { id: 'am-1' }, amendments: [{ id: 'am-1' }], selfApprovable: mayApprove ? ['am-1'] : [] };
    if (init?.method === 'PATCH') { if (saveFails) throw new Error(saveFails); return { ok: true, version: 5 }; }
    if (init?.method === 'POST') {
      const asked = (JSON.parse(init.body!) as { soNumbers: string[] }).soNumbers;
      return { done: asked.filter((n) => !refused.some((r) => r.soNumber === n)), refused: refused.filter((r) => asked.includes(r.soNumber)) };
    }
    const asked = decodeURIComponent(path.split('soNumbers=')[1]!).split(',');
    return { salesOrders: checks.filter((c) => asked.includes(c.soNumber)) };
  });
});
afterEach(cleanup);

describe.each(SCREENS)('Convert to postage on the %s', (name, open) => {
  it('is not offered to someone who may not manage DOs', async () => {
    open(false);
    await screen.findByText('SO-1');
    if (name === 'desktop') fireEvent.click(screen.getByLabelText('Select SO-1')); else expect(screen.queryByLabelText('Select SO-1')).toBeNull();
    expect(screen.queryByRole('button', { name: /Convert to postage/ })).toBeNull();
  });

  it('converts without touching the SO when the address is right, then closes and clears the ticks', async () => {
    open(true);
    await openPanel('SO-1', 'SO-2');
    await screen.findByRole('region', { name: 'SO-1' });
    convert('Convert 2 SOs');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'SO-1' })).toBeNull());
    expect(calls('PATCH')).toEqual([]);
    expect(calls('POST')).toEqual([{ path: '/delivery-orders-mfg/postage-convert', body: { soNumbers: ['SO-1', 'SO-2'] } }]);
    if (name === 'desktop') expect(ticked.size).toBe(0);
    expect(screen.queryByRole('button', { name: /Convert to postage/ })).toBeNull();
  });

  it('saves a corrected address on the SO first, with the old town cleared', async () => {
    open(true);
    const card = await openPanel('SO-1');
    await screen.findByRole('region', { name: 'SO-1' });
    await pick(card('SO-1'), 'State', 'Selangor');
    expect(placeOf(card('SO-1'))).toEqual(['Selangor', '', '']);
    expect(card('SO-1').getByRole('alert').textContent).toContain('Fill in City, Postcode first.');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Convert 0 SOs' }).disabled).toBe(true);
    await pick(card('SO-1'), 'Postcode', '40000');
    expect(placeOf(card('SO-1'))).toEqual(['Selangor', 'Shah Alam', '40000']);
    fireEvent.change(card('SO-1').getByLabelText('Address Line 1'), { target: { value: ' ' } });
    expect(card('SO-1').getByRole('alert').textContent).toContain('Fill in Address Line 1 first.');
    fireEvent.change(card('SO-1').getByLabelText('Address Line 1'), { target: { value: '9 Jalan XYZ' } });
    convert('Convert 1 SO');
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(calls('PATCH')).toEqual([{ path: '/mfg-sales-orders/SO-1', body: {
      version: 4, address1: '9 Jalan XYZ', address2: 'Taman Satu', address3: '', address4: '', city: 'Shah Alam', postcode: '40000', customerState: 'Selangor',
    } }]);
  });

  it('does not convert an SO whose address was not saved, and keeps what was typed', async () => {
    saveFails = 'This order was changed on another screen.';
    open(true);
    const card = await openPanel('SO-1');
    await screen.findByRole('region', { name: 'SO-1' });
    await pick(card('SO-1'), 'City', 'Kulai');
    await pick(card('SO-1'), 'Postcode', '81000');
    convert('Convert 1 SO');
    expect((await card('SO-1').findByRole('alert')).textContent).toContain('changed on another screen');
    expect(calls('POST')).toEqual([]);
    expect(placeOf(card('SO-1'))).toEqual(['Johor', 'Kulai', '81000']);
  });

  it('corrects a locked SO through an amendment, only the changed fields, and converts it when that applies at once', async () => {
    checks = [check('SO-1', { byAmendment: true, foldedLines: true })];
    open(true);
    const card = await openPanel('SO-1');
    await screen.findByRole('region', { name: 'SO-1' });
    await pick(card('SO-1'), 'City', 'Kulai');
    await pick(card('SO-1'), 'Postcode', '81000');
    convert('Convert 1 SO');
    await waitFor(() => expect(calls('POST').map((c) => c.path)).toEqual(['/mfg-sales-orders/SO-1/amendments', '/delivery-orders-mfg/postage-convert']));
    expect(calls('POST')[0]!.body.headerChanges).toEqual({ address2: 'Taman Satu', address3: null, address4: null, city: 'Kulai', postcode: '81000' });
    expect(calls('PATCH').map((c) => c.path)).toEqual(['/so-amendments/am-1/approve-so']);
  });

  it('does not convert a locked SO while its amendment waits for approval, and cannot send it twice', async () => {
    mayApprove = false;
    checks = [check('SO-1', { byAmendment: true })];
    open(true);
    const card = await openPanel('SO-1');
    await screen.findByRole('region', { name: 'SO-1' });
    await pick(card('SO-1'), 'City', 'Kulai');
    await pick(card('SO-1'), 'Postcode', '81000');
    convert('Convert 1 SO');
    await waitFor(() => expect(card('SO-1').getByRole('alert').textContent).toContain('waits for approval in SO Amendments'));
    expect(calls('POST').map((c) => c.path)).toEqual(['/mfg-sales-orders/SO-1/amendments']);
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Convert 0 SOs' }).disabled).toBe(true));
  });

  it('holds back a short SO with the reason, and one the server refuses stays in the panel', async () => {
    checks = [check('SO-1', {}), check('SO-2', {}), check('SO-3', { refusal: 'Latex Pillow is not ready.' })];
    refused = [{ soNumber: 'SO-2', message: 'SO-2 is being edited by someone else.' }];
    open(true);
    const card = await openPanel('SO-1', 'SO-2', 'SO-3');
    expect((await screen.findByRole('region', { name: 'SO-3' })).textContent).toContain('Not converted. Latex Pillow is not ready.');
    expect(card('SO-3').queryByLabelText('City')).toBeNull();
    expect(screen.getByText(/2 SOs will go to Courier Shipment.*1 SO cannot go now/)).toBeTruthy();
    convert('Convert 2 SOs');
    expect((await screen.findByRole('status')).textContent).toBe('1 converted. The SOs below were not.');
    await waitFor(() => expect(screen.getByRole('region', { name: 'SO-2' }).textContent).toContain('being edited by someone else'));
    expect(screen.queryByRole('region', { name: 'SO-1' })).toBeNull();
  });

  it('sends a corrected address of an SO with a DO for the parcel only, and does not touch the SO', async () => {
    checks = [check('SO-1', { parcelOnly: true, problem: 'SO-1 has no postcode. Add it on the SO first.', postcode: null }), check('SO-2', { parcelOnly: true })];
    open(true);
    const card = await openPanel('SO-1', 'SO-2');
    await screen.findByRole('region', { name: 'SO-1' });
    expect(card('SO-1').getByText(/used for the parcel only/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Convert 1 SO' })).toBeTruthy();
    await pick(card('SO-1'), 'City', 'Kulai');
    await pick(card('SO-1'), 'Postcode', '81000');
    convert('Convert 2 SOs');
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(calls('POST')[0]!.body).toEqual({ soNumbers: ['SO-1', 'SO-2'], addresses: { 'SO-1': { address1: '12 Jalan ABC', address2: 'Taman Satu', city: 'Kulai', postcode: '81000', state: 'Johor' } } });
    expect(calls('PATCH')).toEqual([]);
  });

  it('locks the address seen from another company, and converts it only when nothing is missing', async () => {
    checks = [check('SO-1', { addressLocked: 'Switch to Houzs Century to change the address.' }), check('SO-2', { problem: 'SO-2 has no postcode. Add it on the SO first.', postcode: null })];
    open(true);
    const card = await openPanel('SO-1', 'SO-2');
    await screen.findByRole('region', { name: 'SO-1' });
    expect(card('SO-1').getByLabelText<HTMLInputElement>('City').disabled).toBe(true);
    expect(card('SO-1').getByText(/Switch to Houzs Century/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Convert 1 SO' })).toBeTruthy();
    await pick(card('SO-2'), 'Postcode', '81300');
    expect(screen.getByRole('button', { name: 'Convert 2 SOs' })).toBeTruthy();
  });
});
