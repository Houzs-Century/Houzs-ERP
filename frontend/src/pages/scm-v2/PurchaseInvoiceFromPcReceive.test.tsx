import { fireEvent, render, screen } from '@testing-library/react';
import { convertToLink } from '../../lib/convertScope';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';

const items = vi.hoisted(() => ({ list: [] as unknown[] }));
const createMutate = vi.hoisted(() => vi.fn());
vi.mock('../../vendor/scm/lib/consignment-sold-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/consignment-sold-queries')>()),
  useOutstandingPcReceiveItems: () => ({ data: { items: items.list }, isLoading: false, isError: false }),
  useCreatePiFromPcReceiveItems: () => ({ mutate: createMutate, isPending: false }),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('../../components/Layout', () => ({ PageHeader: ({ title, actions }: { title: string; actions: React.ReactNode }) => <div><h1>{title}</h1>{actions}</div> }));

import { PurchaseInvoiceFromPcReceive, defaultBillQty } from './PurchaseInvoiceFromPcReceive';

const line = (over: Record<string, unknown> = {}) => ({
  receiveItemId: 'ri-1', receiveId: 'r-1', receiveNumber: '2990-PCR-2611-001', pcOrderNo: '2990-PCO-2610-021',
  supplierId: 's-1', supplierCode: 'S1', supplierName: 'Supplier One', receivedAt: '2026-11-03', currency: 'MYR',
  itemCode: 'KABBIN-L(RHF)', description: 'Kabbin', itemGroup: null, variants: null, unitPriceSen: 120000,
  received: 3, returnedToSupplier: 0, sold: 1, billed: 0, toBill: 1, billable: 3, soldTo: ['2990-SO-000009'], soldDates: ['2026-12-02'], ...over,
});

describe('defaultBillQty', () => {
  test('only sold units not billed yet', () => {
    expect(defaultBillQty({ toBill: 1 })).toBe(1);
    expect(defaultBillQty({ toBill: 0 })).toBe(0);
  });
});

describe('Bill a Consignment Receive', () => {
  test('a receive opened from its row starts with every To Bill line ticked, shows Sold To / Sold Date, and creates with those quantities', () => {
    items.list = [line(), line({ receiveItemId: 'ri-2', itemCode: 'KABBIN-2A(LHF)', sold: 2, billed: 1, toBill: 1, soldTo: [], soldDates: [] })];
    render(<MemoryRouter initialEntries={[convertToLink('pcrToPi', ['r-1'])]}><PurchaseInvoiceFromPcReceive /></MemoryRouter>);
    expect(screen.getByText('2990-SO-000009')).toBeTruthy();
    expect((screen.getByLabelText('Bill KABBIN-L(RHF)') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Bill KABBIN-2A(LHF)') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('pcr-create-pi'));
    expect(createMutate.mock.calls[0]?.[0]).toEqual({ picks: [{ receiveItemId: 'ri-1', qty: 1 }, { receiveItemId: 'ri-2', qty: 1 }], supplierInvoiceRef: null });
  });

  test('the bill quantity cannot go above the line\'s To Bill', () => {
    items.list = [line()];
    render(<MemoryRouter initialEntries={[convertToLink('pcrToPi', ['r-1'])]}><PurchaseInvoiceFromPcReceive /></MemoryRouter>);
    const qty = screen.getByLabelText('Bill quantity KABBIN-L(RHF)') as HTMLInputElement;
    fireEvent.change(qty, { target: { value: '9' } });
    expect(qty.value).toBe('1');
  });

  test('a line of another supplier is locked once one supplier is picked', () => {
    items.list = [line(), line({ receiveItemId: 'ri-9', receiveId: 'r-9', receiveNumber: '2990-PCR-2611-009', supplierId: 's-2', itemCode: 'OTHER' })];
    render(<MemoryRouter initialEntries={['/scm/purchase-invoices/from-pc-receive']}><PurchaseInvoiceFromPcReceive /></MemoryRouter>);
    fireEvent.click(screen.getByLabelText('Bill KABBIN-L(RHF)'));
    expect((screen.getByLabelText('Bill OTHER') as HTMLInputElement).disabled).toBe(true);
  });
});
