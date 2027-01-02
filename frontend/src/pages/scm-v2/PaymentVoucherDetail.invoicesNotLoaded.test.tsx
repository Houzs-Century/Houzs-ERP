import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', async (orig) => ({ ...(await orig<object>()), authedFetch }));
vi.mock('../../auth/AuthContext', async (orig) => ({
  ...(await orig<object>()),
  useAuth: () => ({ can: () => true, user: { id: 7, permissions: ['*'] }, pageAccess: () => 'full' }),
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({ useConfirm: () => vi.fn(), usePrompt: () => vi.fn() }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('./EntityHistoryPanel', () => ({ EntityHistoryPanel: () => null }));

import { PaymentVoucherDetail } from './PaymentVoucherDetail';

const FAILED = "Couldn't load this supplier's invoices. There may be invoices to pay.";
const NONE = /This supplier has no outstanding invoice/;
const SUPPLIER = { id: 'sup-1', code: 'ZZ-1', name: 'ZZTEST Supplier', currency: 'MYR', status: 'ACTIVE' };
const VOUCHER = {
  paymentVoucher: {
    id: 'pv-1', pv_number: 'ZZPV-1', status: 'DRAFT', purpose: 'SUPPLIER_PAYMENT', supplier_id: 'sup-1',
    payee_name: 'ZZTEST Supplier', credit_account_code: '310-0020', voucher_date: '2026-12-31',
    total_sen: 120000, currency: 'MYR', exchange_rate: 1, notes: null,
  },
  lines: [],
  allocations: [],
};
const PURCHASE = {
  purchaseInvoices: [{
    id: 'pi-1', supplier_id: 'sup-1', invoice_number: 'ZZPI-1', supplier_invoice_ref: null, invoice_date: '2026-12-01',
    status: 'POSTED', total_sen: 50000, paid_sen: 0,
  }],
};
const AP = {
  rows: [{
    kind: 'API', id: 'api-1', supplierId: 'sup-1', invoiceNumber: 'ZZAPI-1', supplierInvoiceRef: null, invoiceDate: '2026-12-02',
    status: 'POSTED', totalSen: 7000, paidSen: 0, outstandingSen: 7000,
  }],
};
const refused = () => Promise.reject(Object.assign(new Error('ZZTEST could not load'), { status: 403 }));
const gives = (body: unknown) => () => Promise.resolve(body);

let purchase: () => Promise<unknown>;
let ap: () => Promise<unknown>;
let asked: string[] = [];

beforeEach(() => {
  asked = [];
  purchase = gives({ purchaseInvoices: [] });
  ap = gives({ rows: [] });
  authedFetch.mockReset();
  authedFetch.mockImplementation((path: string) => {
    if (path.startsWith('/purchase-invoices?openFor=')) { asked.push('purchase'); return purchase(); }
    if (path.startsWith('/ap-invoices?')) { asked.push('ap'); return ap(); }
    if (path === '/payment-vouchers/pv-1') return Promise.resolve(VOUCHER);
    if (path.startsWith('/payment-vouchers/reservations/')) return Promise.resolve({ byPi: {}, byApInvoice: {}, holders: {} });
    if (path.startsWith('/suppliers/sup-1')) return Promise.resolve({ supplier: SUPPLIER, bindings: [] });
    if (path.startsWith('/suppliers')) return Promise.resolve({ suppliers: [SUPPLIER] });
    if (path.startsWith('/accounting/accounts')) return Promise.resolve({ accounts: [] });
    if (path.includes('roles')) return Promise.resolve({ roles: { AP: '400-0000', AP_OTHER: '405-0000' }, overridden: {} });
    if (path.endsWith('/files') || path.startsWith('/scan-files/')) return Promise.resolve({ files: [] });
    if (path.startsWith('/payment-vouchers/advances/')) return Promise.resolve({ advances: [], totalRemainingSen: 0 });
    if (path.startsWith('/acc-events')) return Promise.resolve({ events: [] });
    return Promise.resolve({});
  });
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

const edit = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['payment-voucher-detail', 'pv-1'], VOUCHER);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-1?edit=1']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe('Edit Payment Voucher when the supplier\'s invoices did not load', () => {
  it('says so, and not that the supplier has no outstanding invoice', async () => {
    purchase = refused;
    ap = refused;
    edit();
    expect((await screen.findByRole('alert')).textContent).toContain(FAILED);
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.getByText('Prepay (advance)')).toBeTruthy();
  });

  it('Try again reads both lists and shows the invoices', async () => {
    purchase = refused;
    ap = refused;
    edit();
    const again = await screen.findByRole('button', { name: 'Try again' });
    asked = [];
    purchase = gives(PURCHASE);
    ap = gives(AP);
    fireEvent.click(again);
    expect(await screen.findByText('ZZPI-1')).toBeTruthy();
    expect(screen.getByText('ZZAPI-1')).toBeTruthy();
    expect(asked.sort()).toEqual(['ap', 'purchase']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('one list loaded: its invoices show under the message, and Try again reads only the other', async () => {
    purchase = gives(PURCHASE);
    ap = refused;
    edit();
    expect(await screen.findByText('ZZPI-1')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(FAILED);
    asked = [];
    ap = gives(AP);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('ZZAPI-1')).toBeTruthy();
    expect(asked).toEqual(['ap']);
  });

  it('one list loaded with nothing in it: still says the invoices did not load', async () => {
    purchase = refused;
    edit();
    expect((await screen.findByRole('alert')).textContent).toContain(FAILED);
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it('says so when there is no connection to read them', async () => {
    onlineManager.setOnline(false);
    edit();
    expect((await screen.findByRole('alert')).textContent).toContain(FAILED);
    expect(asked).toEqual([]);
    expect(screen.queryByText(NONE)).toBeNull();
  });

  it('still says there is no outstanding invoice when both lists loaded empty', async () => {
    edit();
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
