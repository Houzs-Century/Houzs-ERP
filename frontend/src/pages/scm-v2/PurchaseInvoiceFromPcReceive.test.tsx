import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { convertToLink } from '../../lib/convertScope';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';

const items = vi.hoisted(() => ({ list: [] as unknown[] }));
const createMutate = vi.hoisted(() => vi.fn());
vi.mock('../../vendor/scm/lib/consignment-sold-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/consignment-sold-queries')>()),
  useOutstandingPcReceiveItems: () => ({ data: { items: items.list }, isLoading: false, isError: false }),
  useCreatePiFromPcReceiveItems: () => ({ mutate: createMutate, isPending: false }),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));
const grnItems = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('../../vendor/scm/lib/suppliers-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/suppliers-queries')>()),
  useOutstandingGrnItems: () => ({ data: { items: grnItems.list, truncated: false }, isLoading: false, isError: false }),
}));
vi.mock('../../components/Layout', () => ({ PageHeader: ({ title, actions }: { title: string; actions: React.ReactNode }) => <div><h1>{title}</h1>{actions}</div> }));

import { PurchaseInvoiceFromPcReceive, defaultBillQty, nothingToBillReason } from './PurchaseInvoiceFromPcReceive';
import { PurchaseInvoiceFromGrn } from './PurchaseInvoiceFromGrn';

afterEach(cleanup);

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

  test('a bill quantity above the line\'s To Bill stays as typed and Create waits', () => {
    items.list = [line()];
    render(<MemoryRouter initialEntries={[convertToLink('pcrToPi', ['r-1'])]}><PurchaseInvoiceFromPcReceive /></MemoryRouter>);
    const qty = screen.getByLabelText('Bill quantity KABBIN-L(RHF)') as HTMLInputElement;
    fireEvent.change(qty, { target: { value: '9' } });
    expect(qty.value).toBe('9');
    expect(qty.title).toBe('Only 1 left to bill on this line.');
    expect((screen.getByTestId('pcr-create-pi') as HTMLButtonElement).disabled).toBe(true);
  });

  test('a line of another supplier is locked once one supplier is picked', () => {
    items.list = [line(), line({ receiveItemId: 'ri-9', receiveId: 'r-9', receiveNumber: '2990-PCR-2611-009', supplierId: 's-2', itemCode: 'OTHER' })];
    render(<MemoryRouter initialEntries={['/scm/purchase-invoices/from-pc-receive']}><PurchaseInvoiceFromPcReceive /></MemoryRouter>);
    fireEvent.click(screen.getByLabelText('Bill KABBIN-L(RHF)'));
    expect((screen.getByLabelText('Bill OTHER') as HTMLInputElement).disabled).toBe(true);
  });
});

describe('a receive with nothing sold', () => {
  test('reads Nothing sold yet, or Already billed once every sold unit is on an invoice', () => {
    expect(nothingToBillReason({ sold: 0, toBill: 0 })).toBe('Nothing sold yet');
    expect(nothingToBillReason({ sold: 2, toBill: 0 })).toBe('Already billed');
    expect(nothingToBillReason({ sold: 2, toBill: 1 })).toBeNull();
  });

  test('shows greyed with Nothing sold yet and cannot be ticked, beside a receive that can', () => {
    items.list = [
      line(),
      line({ receiveItemId: 'ri-5', receiveId: 'r-5', receiveNumber: '2990-PCR-2612-004', itemCode: 'REGAL-(K)', sold: 0, toBill: 0, soldTo: [], soldDates: [] }),
    ];
    render(<MemoryRouter initialEntries={['/scm/purchase-invoices/from-pc-receive']}><PurchaseInvoiceFromPcReceive /></MemoryRouter>);
    const docs = screen.getAllByTestId('bill-picker-doc');
    const unsold = docs.find((d) => within(d).queryByText('2990-PCR-2612-004'))!;
    expect(unsold.style.opacity).toBe('0.5');
    expect(within(unsold).getAllByText('Nothing sold yet').length).toBeGreaterThan(0);
    expect((screen.getByLabelText('Bill REGAL-(K)') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByLabelText('Bill quantity REGAL-(K)')).toBeNull();
    expect((screen.getByLabelText('Bill KABBIN-L(RHF)') as HTMLInputElement).disabled).toBe(false);
  });
});

describe('the PC Receive picker is the GRN picker', () => {
  const skeleton = (root: HTMLElement) => ({
    card: root.querySelectorAll('[data-testid="bill-picker"]').length,
    search: root.querySelectorAll('[data-testid="bill-picker"] input[type="search"], [data-testid="bill-picker"] input[aria-label^="Search"]').length,
    docs: root.querySelectorAll('[data-testid="bill-picker-doc"]').length,
    docTickAll: [...root.querySelectorAll('[data-testid="bill-picker-doc"]')].map((d) => d.querySelector(':scope > div > label > input[type="checkbox"]') !== null),
    lines: root.querySelectorAll('[data-testid="bill-picker-line"]').length,
    headStart: [...root.querySelector('[data-testid="bill-picker-head"]')!.children].slice(0, 4).map((c) => c.textContent),
    headEnd: [...root.querySelector('[data-testid="bill-picker-head"]')!.children].slice(-2).map((c) => c.textContent),
    clear: within(root).queryByText('Clear picks') !== null,
  });

  test('same card, search, documents with a tick-all box, lines, and the same leading and closing columns', () => {
    items.list = [line()];
    grnItems.list = [{
      grnItemId: 'g-1', grnId: 'grn-1', grnDocNo: 'HC-GRN-2609-065', supplierId: 's-1', supplierName: 'Supplier One', supplierCode: 'S1',
      purchaseOrderId: null, poDocNo: 'HC-PO-010068', receivedAt: '2026-09-12', currency: 'MYR', exchangeRate: 1,
      itemCode: 'KABBIN-L(RHF)', itemGroup: 'sofa', description: 'Kabbin', variants: null, qtyAccepted: 1, remaining: 1, unitPriceSen: 120000,
    }];
    const pcr = render(<MemoryRouter initialEntries={['/scm/purchase-invoices/from-pc-receive']}><PurchaseInvoiceFromPcReceive /></MemoryRouter>);
    const pcrShape = skeleton(pcr.container);
    cleanup();
    const grn = render(<MemoryRouter initialEntries={['/scm/purchase-invoices/from-grn']}><PurchaseInvoiceFromGrn /></MemoryRouter>);
    const grnShape = skeleton(grn.container);
    expect(pcrShape).toEqual({ ...grnShape, headStart: ['', 'Item Code', 'Description', 'To Bill'] });
    expect(grnShape.headStart).toEqual(['', 'Item Code', 'Description', 'Remaining']);
    expect(grnShape.headEnd).toEqual(['Bill Qty', 'Line Value']);
    expect(grnShape).toMatchObject({ card: 1, docs: 1, lines: 1, clear: true, docTickAll: [true] });
    expect(grnShape.search).toBe(1);
  });
});
