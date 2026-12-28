import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { DialogProvider } from '../../hooks/useDialog';
import { LeaveGuardBridge } from '../../components/LeaveGuardBridge';
import { resetLeaveGuardForTests } from '../../lib/leaveGuard';
import { bindBrowserStorageIdentity } from '../../lib/storageIdentity';
import { returnToWorkspaceOpener } from '../../lib/useWorkspaceOpener';
import { recordWorkspaceVisit, resetWorkspaceTabsForTests } from '../../lib/workspaceTabs';

const { bills } = vi.hoisted(() => ({ bills: { down: null as null | { data: undefined; isLoading: boolean; isError: boolean; refetch: () => void } } }));
const idle = { mutateAsync: vi.fn(), isPending: false };
vi.mock('../../vendor/scm/lib/payment-voucher-queries', () => ({
  useCreatePaymentVoucher: () => idle, useSubmitPaymentVoucher: () => idle, useExtractBills: () => idle,
  useExtractRequestBill: () => idle, useUploadPvFile: () => idle,
  usePvReservations: () => ({ data: { byPi: {}, byApInvoice: {}, holders: {} } }),
  NO_RESERVATIONS: { byPi: {}, byApInvoice: {}, holders: {} },
  usePaymentVoucherDetail: () => ({ data: undefined }),
  useRefundSource: () => ({ data: undefined, isError: false, error: null }),
  useSupplierAdvances: () => ({ data: { advances: [], totalRemainingSen: 0 } }),
}));
vi.mock('../../lib/idempotency', () => ({ useIdempotencyKey: () => 'idem-1' }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('../../vendor/scm/lib/ap-invoice-queries', () => ({
  useApInvoices: () => bills.down ?? ({ data: { rows: [
    { kind: 'API', id: 'api-1', invoiceNumber: 'API-1', supplierId: 'sup-1', supplierInvoiceRef: null, invoiceDate: '2026-09-03', totalSen: 42000, paidSen: 0, outstandingSen: 42000, status: 'POSTED' },
  ] } }),
}));
vi.mock('../../vendor/scm/lib/accounting-queries', async (orig) => ({
  ...(await orig<object>()),
  useAccounts: () => ({ data: { accounts: [
    { account_code: '310-0010', account_name: 'Bank A', account_type: 'ASSET', is_active: true, acc_money: true },
    { account_code: '400-0000', account_name: 'Account Payable', account_type: 'LIABILITY', is_active: true, acc_money: false },
  ] } }),
  useAccountRoles: () => ({ data: { roles: { BANK_DEFAULT: '310-0010', AP: '400-0000' } } }),
}));
vi.mock('../../vendor/scm/lib/purchase-invoice-queries', () => ({
  useSupplierOpenPurchaseInvoices: (s: string | null) => bills.down ?? ({ data: { purchaseInvoices: s ? [
    { id: 'pi-1', invoice_number: 'PI-1', supplier_id: 'sup-1', status: 'POSTED', total_sen: 255000, paid_sen: 0, invoice_date: '2026-09-01' },
  ] : [] } }),
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useSuppliers: () => ({ data: [{ id: 'sup-1', code: 'S001', name: 'Chairs', currency: 'MYR' }] }),
  useSupplierDetail: () => ({ data: undefined }),
}));
vi.mock('../../vendor/scm/lib/currencies-queries', async (orig) => ({ ...(await orig<object>()), useActiveCurrencies: () => ({ data: [] }), rateFor: () => 1 }));
vi.mock('../../vendor/scm/lib/payment-request-queries', () => ({
  usePaymentRequest: () => ({ data: undefined }), usePaymentRequestsByIds: () => ({ requests: null, error: null }),
  useBillMatches: () => ({ data: undefined }), billMatchText: () => '',
}));
vi.mock('../../vendor/scm/components/SupplierFinanceReminder', () => ({ SupplierFinanceReminder: () => null, SupplierPayTo: () => null }));
vi.mock('../../vendor/scm/components/BackToPile', () => ({ BackToPile: () => null }));

import { PaymentVoucherNew } from './PaymentVoucherNew';

function Strip() {
  const l = useLocation();
  useEffect(() => { recordWorkspaceVisit(l.pathname, l.search); }, [l]);
  return null;
}
function Bill() {
  const navigate = useNavigate();
  return (
    <>
      <h1>The bill</h1>
      <button type="button" onClick={() => navigate(returnToWorkspaceOpener() ?? '/list')}>Back</button>
      <Link to="/scm/payment-vouchers/new?type=ap">Another payment</Link>
    </>
  );
}
const open = () => {
  window.history.replaceState(null, '', '/scm/payment-vouchers/new?type=ap');
  render(
    <BrowserRouter><DialogProvider>
      <Strip />
      <Routes>
        <Route path="/scm/payment-vouchers/new" element={<PaymentVoucherNew />} />
        <Route path="/scm/purchase-invoices/:id" element={<Bill />} />
        <Route path="/scm/ap-invoices/:id" element={<Bill />} />
        <Route path="/list" element={<h1>List</h1>} />
      </Routes>
      <LeaveGuardBridge />
    </DialogProvider></BrowserRouter>,
  );
  fireEvent.focus(screen.getByLabelText(/Supplier \*/));
  fireEvent.mouseDown(screen.getByText('S001 · Chairs'));
};
const start = () => {
  open();
  fireEvent.click(screen.getByLabelText('Pay PI-1 in full'));
  fireEvent.change(screen.getByLabelText('Voucher remark'), { target: { value: 'PAY BY FRIDAY' } });
};

beforeEach(() => {
  sessionStorage.clear(); resetWorkspaceTabsForTests(); resetLeaveGuardForTests();
  bindBrowserStorageIdentity(1);
});
afterEach(() => { cleanup(); resetLeaveGuardForTests(); bills.down = null; });

const remark = () => (screen.getByLabelText('Voucher remark') as HTMLTextAreaElement).value;

test.each([['PI-1', '/scm/purchase-invoices/pi-1'], ['API-1', '/scm/ap-invoices/api-1']])(
  'opening %s asks nothing, and Back lands on the payment as it was', async (number, path) => {
    start();
    fireEvent.click(screen.getByRole('link', { name: number }));
    expect(screen.getByText('The bill')).toBeTruthy();
    expect(window.location.pathname).toBe(path);
    expect(screen.queryByText('Leave without saving?')).toBeNull();

    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByText('New AP payment')).toBeTruthy();
    expect((screen.getByLabelText('Pay PI-1 in full') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/Applying RM 2,550\.00/)).toBeTruthy();
    expect(remark()).toBe('PAY BY FRIDAY');
  },
);

test('the payment brought back is still unsaved work: leaving it asks', async () => {
  start();
  fireEvent.click(screen.getByRole('link', { name: 'PI-1' }));
  fireEvent.click(screen.getByText('Back'));
  fireEvent.click(screen.getByText('Cancel'));
  await waitFor(() => expect(screen.getByText('Leave without saving?')).toBeTruthy());
});

test('a new AP payment started from the bill is empty', () => {
  start();
  fireEvent.click(screen.getByRole('link', { name: 'PI-1' }));
  fireEvent.click(screen.getByText('Another payment'));
  expect(screen.getByText('New AP payment')).toBeTruthy();
  expect(remark()).toBe('');
  expect(screen.queryByText('PI-1')).toBeNull();
});

test("bills that did not load are not called \"no outstanding bill\": it says so, and Try again reads them again", () => {
  const refetch = vi.fn();
  bills.down = { data: undefined, isLoading: false, isError: true, refetch };
  open();
  expect(screen.getByRole('alert').textContent).toContain("Couldn't load this supplier's bills. There may be bills to pay.");
  expect(screen.queryByText(/No outstanding bill from this supplier/)).toBeNull();
  expect(screen.getByText(/Prepay \(advance\)/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(refetch).toHaveBeenCalledTimes(2);
});
