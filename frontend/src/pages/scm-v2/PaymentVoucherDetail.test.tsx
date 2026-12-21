/* PaymentVoucherDetail — Edit on a DRAFT AP Payment (owner 2026-09-08, on a
   rejected voucher whose bill was an AP invoice: 当我 reject ap payment 后, 他的
   edit 不是退回去 knock pi? 而是这样? → 做). The Edit used to show the plain
   voucher's line editor (a "Settle 1 invoice(s)" line demanding a debit
   account) and a picker of purchase invoices only, so the AP invoice the
   voucher paid was "no outstanding purchase invoices" and could not be
   re-knocked. Now the Edit IS the AP form PV New shows: no typed lines, both
   invoice kinds with the knock-off prefilled, a prepay box, the total
   following ticks + prepay, and the one AP-control line written on save. */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { updateAsync, approveAsync, idle, DETAIL, FILES } = vi.hoisted(() => {
  const FILES: Array<Record<string, unknown>> = [];
  const updateAsync = vi.fn(async (_b: Record<string, unknown>) => ({ ok: true }));
  const idle = () => ({ mutateAsync: vi.fn(async () => ({ ok: true })), isPending: false });
  const DETAIL = {
    paymentVoucher: {
      id: 'pv-9', pv_number: '2990-HPV-2609-009', status: 'DRAFT', purpose: 'SUPPLIER_PAYMENT',
      supplier_id: 'sup-meta', payee_name: 'META PLATFORM IRELAND LIMITED', credit_account_code: '310-0020',
      voucher_date: '2026-09-08', total_sen: 1007742, currency: 'MYR', exchange_rate: 1, notes: null,
      submitted_at: null, checked_at: null, approved_at: null, company_id: 2,
    },
    lines: [{ id: 'l1', line_no: 1, description: 'Settle 1 invoice(s) — META PLATFORM IRELAND LIMITED', debit_account_code: '405-0000', amount_sen: 1007742 }],
    allocations: [{ id: 'a1', kind: 'API', apInvoiceId: 'api-meta', invoiceNumber: '2990-API-2609-004', supplierInvoiceRef: 'META-SEP', invoiceDate: '2026-09-01', amountSen: 1007742, status: 'POSTED' }],
  };
  const approveAsync = vi.fn(async (_id: string) => ({ ok: true }));
  return { updateAsync, approveAsync, idle, DETAIL, FILES };
});
const finishPostMutate = vi.fn();
const setTfDueMutate = vi.fn();
/* 欠正式单 (item 3): Finance's marks and the requester's upload — stubbed. */
const markOfficial = vi.fn();
const uploadOfficialAsync = vi.fn(async (_b: unknown) => ({ ok: true, received: [{ kind: 'PV', number: 'HC-PV-2610-001' }], note: null as string | null }));
vi.mock('../../vendor/scm/lib/official-doc-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/official-doc-queries')>()),
  useMarkOfficialDoc: () => ({ mutate: markOfficial, isPending: false }),
  useUploadOfficialDoc: () => ({ mutateAsync: uploadOfficialAsync, isPending: false }),
}));
vi.mock('../../vendor/scm/lib/payment-voucher-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/payment-voucher-queries')>()),
  usePaymentVoucherDetail: () => ({ data: DETAIL, isLoading: false }),
  useUpdatePaymentVoucher: () => ({ mutateAsync: updateAsync, isPending: false }),
  useCancelPaymentVoucher: idle, useSubmitPaymentVoucher: idle, useWithdrawPaymentVoucher: idle,
  useCheckPaymentVoucher: idle, useApprovePaymentVoucher: () => ({ mutateAsync: approveAsync, isPending: false }), useRejectPaymentVoucher: idle,
  usePostPaymentVoucher: () => ({ mutate: finishPostMutate, isPending: false }),
  useApplyAdvance: idle, useUploadPvFile: idle, useDeletePvFile: idle, useUpdatePvText: idle,
  useSetPvTfDue: () => ({ mutate: setTfDueMutate, isPending: false }),
  useSupplierAdvances: () => ({ data: { advances: [], totalRemainingSen: 0 }, isLoading: false }),
  usePvFiles: () => ({ data: { files: FILES }, isLoading: false, refetch: async () => ({ data: { files: FILES } }) }),
  fetchPvFileBlobUrl: async () => ({ url: '', contentType: '' }),
  usePvReservations: () => ({ data: { byPi: {}, byApInvoice: {}, holders: {} }, isLoading: false }),
  NO_RESERVATIONS: { byPi: {}, byApInvoice: {}, holders: {} },
}));
vi.mock('../../vendor/scm/lib/ap-invoice-queries', () => ({
  useApInvoices: () => ({ data: { rows: [
    { kind: 'API', id: 'api-meta', invoiceNumber: '2990-API-2609-004', supplierId: 'sup-meta', supplierCode: '405-M001', supplierName: 'META PLATFORM IRELAND LIMITED', supplierInvoiceRef: 'META-SEP', invoiceDate: '2026-09-01', dueDate: null, currency: 'MYR', totalSen: 1007742, paidSen: 0, outstandingSen: 1007742, status: 'POSTED' },
    { kind: 'API', id: 'api-other', invoiceNumber: '2990-API-2609-777', supplierId: 'sup-x', supplierCode: '405-X001', supplierName: 'SOMEONE ELSE', supplierInvoiceRef: null, invoiceDate: '2026-09-02', dueDate: null, currency: 'MYR', totalSen: 5000, paidSen: 0, outstandingSen: 5000, status: 'POSTED' },
  ] }, isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/purchase-invoice-queries', () => ({
  useSupplierOpenPurchaseInvoices: () => ({ data: { purchaseInvoices: [] }, isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useSuppliers: () => ({ data: [{ id: 'sup-meta', code: '405-M001', name: 'META PLATFORM IRELAND LIMITED', currency: 'MYR' }], isLoading: false }),
  useSupplierDetail: () => ({ data: { supplier: { id: 'sup-meta', currency: 'MYR' } } }),
}));
vi.mock('../../vendor/scm/lib/accounting-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/accounting-queries')>()),
  useAccounts: () => ({ data: { accounts: [
    { account_code: '310-0020', account_name: 'CASH AT BANK - HLBB', account_type: 'ASSET', parent_code: null, is_active: true, acc_money: true },
    { account_code: '400-0000', account_name: 'ACCOUNT PAYABLE', account_type: 'LIABILITY', parent_code: null, is_active: true, acc_money: false },
    { account_code: '405-0000', account_name: 'OTHER CREDITOS', account_type: 'LIABILITY', parent_code: null, is_active: true, acc_money: false },
    { account_code: '900-A002', account_name: 'Advertisement', account_type: 'EXPENSE', parent_code: null, is_active: true, acc_money: false },
  ] }, isLoading: false }),
  useAccountRoles: () => ({ data: { roles: { AP: '400-0000', AP_OTHER: '405-0000', AR: '300-0000', BANK_DEFAULT: '310-0020' }, overridden: {} }, isLoading: false }),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true }) }));
/* usePrompt: the 欠正式单 remark is asked in the in-app prompt (OfficialDocActions, 2026-10-08). */
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({ useConfirm: () => vi.fn(async () => true), usePrompt: () => vi.fn(async () => null) }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('./EntityHistoryPanel', () => ({ EntityHistoryPanel: () => null }));
vi.mock('../../vendor/scm/lib/entity-audit-queries', () => ({ useEntityAuditLog: () => ({ data: [{ id: 't1', action: 'reject', actor_name_snapshot: 'Mei Ling', status_snapshot: 'DRAFT', note: 'Wrong bank account', created_at: '2026-11-02T03:00:00Z' }], isLoading: false, isError: false }) }));
const printed = vi.hoisted(() => ({ deliver: null as null | ((action: string) => Promise<void>), pdf: vi.fn(async (..._a: unknown[]) => {}) }));
vi.mock('../../vendor/scm/lib/payment-voucher-pdf', () => ({ generatePaymentVoucherPdf: printed.pdf }));
vi.mock('../../components/scm-v2/PrintPreviewModal', () => ({
  PrintPreviewModal: () => null,
  usePrintPreview: (deliver: (action: string) => Promise<void>) => { printed.deliver = deliver; return { open: false, close: () => {}, openPreview: () => {} }; },
  useOpenPrintPreviewFromUrl: () => {},
}));

/* Events (owner 2026-09-30, 5a) — the picker's list and the labels, stubbed; the real eventLabel stays. */
const EVENT_OPTIONS = [
  { id: 336, code: 'E-336', name: 'Pulau Pinang [AKEMI] HOMELOVE @ SETIA SPICE', startDate: '2026-09-04', endDate: '2026-09-06', status: 'confirmed', archived: false, venue: null, brand: 'AKEMI', organizer: 'HOMELOVE', boothNo: null },
  { id: 348, code: 'E-348', name: 'Pulau Pinang [AKEMI] MLE @ PWCC', startDate: '2026-09-25', endDate: '2026-09-27', status: 'confirmed', archived: false, venue: null, brand: 'AKEMI', organizer: 'MLE', boothNo: 'F1' },
];
const retagMutate = vi.fn();
vi.mock('../../vendor/scm/lib/event-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/event-queries')>()),
  useEventOptions: () => ({ data: EVENT_OPTIONS, isLoading: false }),
  useEventLabels: () => ({ data: new Map(EVENT_OPTIONS.map((e) => [e.id, e])) }),
  useRetagPvLine: () => ({ mutate: retagMutate, isPending: false }),
}));

import { PaymentVoucherDetail } from './PaymentVoucherDetail';
import { WorkspaceTabs } from '../../components/WorkspaceTabs';
import { resetWorkspaceTabsForTests } from '../../lib/workspaceTabs';
import { returnToWorkspaceOpener } from '../../lib/useWorkspaceOpener';

const draw = () => render(
  <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9?edit=1']}>
    <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
  </MemoryRouter>,
);

test('a voucher with no file of its own still prints with the files of the bills it pays', async () => {
  const own = FILES.splice(0);
  draw();
  await printed.deliver?.('print');
  expect(printed.pdf.mock.calls.at(-1)?.at(-1)).toEqual({ action: 'print', withFilesOf: 'pv-9' });
  FILES.push(...own);
});

describe('a voucher whose posting failed after approval', () => {
  const MARK = '2026-11-06T03:00:00Z';
  const at = (over: Record<string, unknown>) => {
    Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT', submitted_at: MARK, checked_at: MARK, approved_at: null, ...over });
    return render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>,
    );
  };
  afterEach(() => { Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT', submitted_at: null, checked_at: null, approved_at: null }); approveAsync.mockClear(); });

  test('offers Retry posting, which resumes the post through the approve call', async () => {
    at({ approved_at: MARK });
    expect(screen.queryByRole('button', { name: 'Approve & post' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry posting' }));
    await waitFor(() => expect(approveAsync).toHaveBeenCalledWith('pv-9'));
  });

  test('a checked voucher not yet approved shows Approve & post, not Retry; a posted one shows neither', () => {
    const { unmount } = at({});
    expect(screen.getByRole('button', { name: 'Approve & post' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry posting' })).toBeNull();
    unmount();
    at({ status: 'POSTED', approved_at: MARK });
    expect(screen.queryByRole('button', { name: 'Retry posting' })).toBeNull();
  });
});

/* Ported from Conts-ERP #1137 (D1). A posted voucher whose invoice was never settled offers Finish posting, which
   presses Post again (the server finishes what the first post left). Fails before the fix: no such button. */
describe('a posted voucher that did not finish its settlement', () => {
  afterEach(() => {
    Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT' });
    delete (DETAIL as Record<string, unknown>).unfinished;
    finishPostMutate.mockClear();
  });
  test('offers Finish posting, which posts again; a finished one does not', () => {
    Object.assign(DETAIL.paymentVoucher, { status: 'POSTED' });
    (DETAIL as Record<string, unknown>).unfinished = 'post';
    const { unmount } = render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Finish posting' }));
    expect(finishPostMutate).toHaveBeenCalledWith('pv-9', expect.anything());
    unmount();
    (DETAIL as Record<string, unknown>).unfinished = null;
    render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: 'Finish posting' })).toBeNull();
  });
});

/* Owner 2026-11-06: 有时我要改 description — a checked voucher takes its words only;
   2026-11-09: 可以，开放 — and the bank it pays into. */
describe('Edit text & bank: the words and the bank of a voucher the first yes has locked', () => {
  const atStage = (over: Record<string, unknown>) => {
    Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT', submitted_at: null, checked_at: null, approved_at: null, ...over });
    return render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>,
    );
  };
  const MARK = '2026-11-06T03:00:00Z';
  afterEach(() => { Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT', submitted_at: null, checked_at: null, approved_at: null, pay_bank: undefined, pay_account_no: undefined, pay_account_name: undefined }); });

  test('checked: Edit text & bank and no Edit; it opens the form with the voucher\'s words and bank, and closes', () => {
    atStage({ submitted_at: MARK, checked_at: MARK, pay_bank: 'CITIBANK', pay_account_no: '0123 4567', pay_account_name: null });
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit text & bank' }));
    expect((screen.getByLabelText('Line 1 description') as HTMLInputElement).value).toBe('Settle 1 invoice(s) — META PLATFORM IRELAND LIMITED');
    expect((screen.getByLabelText('Bank') as HTMLInputElement).value).toBe('CITIBANK');
    expect((screen.getByLabelText('Account no.') as HTMLInputElement).value).toBe('0123 4567');
    expect((screen.getByLabelText('Account name') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Line 1 description')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit text & bank' })).toBeTruthy();
  });

  test('prepared: the whole Edit, no Edit text & bank', () => {
    atStage({ submitted_at: MARK });
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit text & bank' })).toBeNull();
  });

  test('approved or posted: neither', () => {
    const { unmount } = atStage({ submitted_at: MARK, checked_at: MARK, approved_at: MARK });
    expect(screen.queryByRole('button', { name: 'Edit text & bank' })).toBeNull();
    unmount();
    atStage({ status: 'POSTED', submitted_at: MARK, checked_at: MARK, approved_at: MARK });
    expect(screen.queryByRole('button', { name: 'Edit text & bank' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  test('the list\'s Edit text & bank opens straight on the form', () => {
    Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT', submitted_at: MARK, checked_at: MARK, approved_at: null });
    render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9?text=1']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>,
    );
    expect(screen.getByLabelText('Line 1 description')).toBeTruthy();
  });
});

/* Owner 2026-11-09: 「payment 的attachment 不能delete? 如果我不小心放错」 → 可以 —
   a wrong file on a checked voucher may go until approval; approved, its files stay. */
describe('Files: a wrong file may go until the voucher is approved', () => {
  const MARK = '2026-11-06T03:00:00Z';
  const atStage = (over: Record<string, unknown>) => {
    FILES.splice(0, FILES.length, { id: 'f1', file_name: 'wrong-bill.jpg', mime: 'image/jpeg', sort_no: 1, size_bytes: 1024, created_at: MARK });
    Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT', submitted_at: null, checked_at: null, approved_at: null, ...over });
    return render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>,
    );
  };
  afterEach(() => {
    FILES.splice(0, FILES.length);
    Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT', submitted_at: null, checked_at: null, approved_at: null });
  });

  test('checked: the file can still be removed', () => {
    atStage({ submitted_at: MARK, checked_at: MARK });
    expect(screen.getByRole('button', { name: 'Remove wrong-bill.jpg' })).toBeTruthy();
  });

  test.each([
    ['approved', { submitted_at: MARK, checked_at: MARK, approved_at: MARK }],
    ['posted', { status: 'POSTED', submitted_at: MARK, checked_at: MARK, approved_at: MARK }],
  ])('%s: the file stays, and the card says why', (_name, over) => {
    atStage(over);
    expect(screen.queryByRole('button', { name: 'Remove wrong-bill.jpg' })).toBeNull();
    expect(screen.getByText(/Approved vouchers keep their files/)).toBeTruthy();
  });
});

describe('Edit on a DRAFT AP Payment is the AP form, not the plain voucher\'s', () => {
  test('no line editor; the supplier\'s AP invoice is on the picker with its knock-off prefilled; a prepay adds to the total; Save writes the one AP-control line and the allocation', async () => {
    updateAsync.mockClear();
    draw();
    await waitFor(() => expect(screen.getByText(/One line, written by the system on save/)).toBeTruthy());
    expect(screen.queryByText('Add another line')).toBeNull();
    expect(screen.queryByText('Account (Debit) *')).toBeNull();
    expect(screen.getByText('Lines (1)')).toBeTruthy();

    expect(screen.getByText('2990-API-2609-004')).toBeTruthy();
    expect(screen.queryByText('2990-API-2609-777')).toBeNull();
    expect(screen.queryByText(/no outstanding purchase invoices/)).toBeNull();
    expect((screen.getByLabelText('Pay 2990-API-2609-004 in full') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Apply to 2990-API-2609-004') as HTMLInputElement).value).toBe('10,077.42');
    expect(screen.getByText('Applying RM 10,077.42 = RM 10,077.42')).toBeTruthy();

    const prepay = screen.getByLabelText('Prepay amount') as HTMLInputElement;
    fireEvent.focus(prepay);
    fireEvent.change(prepay, { target: { value: '100' } });
    fireEvent.blur(prepay);
    expect(screen.getByText('Applying RM 10,077.42 + prepay RM 100.00 = RM 10,177.42')).toBeTruthy();
    expect(screen.getByText(/Books: Dr 405-0000 Account Payable RM 10,177\.42 \(incl\. prepay RM 100\.00\)/)).toBeTruthy();

    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(updateAsync).toHaveBeenCalledTimes(1));
    expect(updateAsync.mock.calls[0]![0]).toMatchObject({
      id: 'pv-9', purpose: 'SUPPLIER_PAYMENT', supplierId: 'sup-meta', creditAccountCode: '310-0020',
      lines: [{ debitAccountCode: '405-0000', amountSen: 1017742, description: 'Settle 1 invoice(s) + prepay 100.00 — META PLATFORM IRELAND LIMITED' }],
      allocations: [{ apInvoiceId: 'api-meta', amountSen: 1007742 }],
    });
  });

  test('unticking the invoice leaves only the prepay — nothing is knocked off, the line is the prepay alone', async () => {
    updateAsync.mockClear();
    draw();
    await waitFor(() => expect(screen.getByLabelText('Pay 2990-API-2609-004 in full')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Pay 2990-API-2609-004 in full'));
    expect(screen.getByText('Applying RM 0.00 = RM 0.00')).toBeTruthy();
    const prepay = screen.getByLabelText('Prepay amount') as HTMLInputElement;
    fireEvent.focus(prepay);
    fireEvent.change(prepay, { target: { value: '2500' } });
    fireEvent.blur(prepay);
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(updateAsync).toHaveBeenCalledTimes(1));
    expect(updateAsync.mock.calls[0]![0]).toMatchObject({
      lines: [{ debitAccountCode: '405-0000', amountSen: 250000, description: 'prepay 2500.00 — META PLATFORM IRELAND LIMITED' }],
      allocations: [],
    });
  });
});

/* Owner 2026-11-08 (pv notes 我不想要全部挤在一排，然后把notes 换成description): the
   Description says what the money is for; the bank it pays into has fields of its own. */
/* 2026-11-09 (对我来说 description 就是 purpose; 只显示单上的费用): the Description is
   what the bills say is paid for; the typed words are the Remark. */
describe('the Description, the Remark and the bank it pays into', () => {
  const BANK = { notes: 'META ADS SEPTEMBER', description_text: 'META ADS SEPTEMBER INVOICE', pay_bank: 'CITIBANK', pay_account_no: '0123 4567', pay_account_name: 'META PLATFORMS IRELAND' };
  afterEach(() => { Object.assign(DETAIL.paymentVoucher, { notes: null, description_text: undefined, pay_bank: undefined, pay_account_no: undefined, pay_account_name: undefined }); });

  test('the voucher shows its Description, its Remark and its bank; the edit starts from that bank and saves a change', async () => {
    updateAsync.mockClear();
    Object.assign(DETAIL.paymentVoucher, BANK);
    render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>,
    );
    for (const value of ['META ADS SEPTEMBER', 'META ADS SEPTEMBER INVOICE', 'CITIBANK', '0123 4567', 'META PLATFORMS IRELAND']) expect(screen.getByText(value)).toBeTruthy();
    expect(screen.queryByText('Purpose')).toBeNull();
    expect(screen.getByText('Remark')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Voucher remark') as HTMLTextAreaElement).value).toBe('META ADS SEPTEMBER');
    expect((screen.getByLabelText('Bank') as HTMLInputElement).value).toBe('CITIBANK');
    expect((screen.getByLabelText('Account name') as HTMLInputElement).value).toBe('META PLATFORMS IRELAND');
    fireEvent.change(screen.getByLabelText('Account no.'), { target: { value: '0123 9999' } });
    await waitFor(() => expect(screen.getByText('Save')).toBeTruthy());
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(updateAsync).toHaveBeenCalledTimes(1));
    expect(updateAsync.mock.calls[0]![0]).toMatchObject({
      notes: 'META ADS SEPTEMBER', payToBankName: 'CITIBANK', payToAccountNo: '0123 9999', payToAccountName: 'META PLATFORMS IRELAND',
    });
  });
});

/* Owner 2026-11-20, on a voucher's Applies to with an AP bill on it: 点开打开那
   invoice，退回来就是退回这一页 — every invoice it settles opens in its own tab of
   the strip, and that page's Back returns to the voucher. */
describe('Applies to: each invoice opens and its Back returns to the voucher', () => {
  const PI_ROW = { id: 'a2', kind: 'PI', piId: 'pi-7', invoiceNumber: '2990-PI-2609-011', supplierInvoiceRef: null, amountSen: 5000, status: 'POSTED' };
  const allocs = DETAIL.allocations as Array<Record<string, unknown>>;
  const Opened = ({ name }: { name: string }) => {
    const navigate = useNavigate();
    return <button type="button" onClick={() => navigate(returnToWorkspaceOpener() ?? '/scm/list')}>{`Back from ${name}`}</button>;
  };
  beforeEach(() => { sessionStorage.clear(); resetWorkspaceTabsForTests(); allocs.push(PI_ROW); });
  afterEach(() => { allocs.splice(1); });

  test('the AP bill and the purchase invoice open on their own pages, and Back lands on this voucher', () => {
    render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9']}>
        <WorkspaceTabs />
        <Routes>
          <Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} />
          <Route path="/scm/ap-invoices/:id" element={<Opened name="the AP bill" />} />
          <Route path="/scm/purchase-invoices/:id" element={<Opened name="the PI" />} />
          <Route path="/scm/list" element={<div>Some list</div>} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: '2990-API-2609-004' }).getAttribute('href')).toBe('/scm/ap-invoices/api-meta');
    expect(screen.getByRole('link', { name: '2990-PI-2609-011' }).getAttribute('href')).toBe('/scm/purchase-invoices/pi-7');
    const tabs = () => document.querySelectorAll('[role="tab"]').length;
    const before = tabs();

    fireEvent.click(screen.getByRole('link', { name: '2990-API-2609-004' }));
    expect(tabs()).toBe(before + 1);
    fireEvent.click(screen.getByRole('button', { name: 'Back from the AP bill' }));
    expect(screen.getByText('Applies to')).toBeTruthy();
    expect(tabs()).toBe(before);

    fireEvent.click(screen.getByRole('link', { name: '2990-PI-2609-011' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back from the PI' }));
    expect(screen.getByText('Applies to')).toBeTruthy();
    expect(screen.queryByText('Some list')).toBeNull();
  });
});

/* Owner 2026-12-17 (做 Payment 的时候可以放 Due Date): the trade finance due date on the
   details, changeable after approval too (it moves no money); a refund has none. */
describe('the trade finance due date on the details', () => {
  afterEach(() => { Object.assign(DETAIL.paymentVoucher, { status: 'DRAFT', purpose: 'SUPPLIER_PAYMENT', tf_due_date: undefined, tf_interest_sen: undefined }); setTfDueMutate.mockClear(); });
  const at = (over: Record<string, unknown>) => {
    Object.assign(DETAIL.paymentVoucher, over);
    return render(
      <MemoryRouter initialEntries={['/scm/payment-vouchers/pv-9']}>
        <Routes><Route path="/scm/payment-vouchers/:id" element={<PaymentVoucherDetail />} /></Routes>
      </MemoryRouter>,
    );
  };

  test('a posted voucher shows its day and interest, and the pencil changes them for this voucher', () => {
    at({ status: 'POSTED', tf_due_date: '2026-12-29', tf_interest_sen: 38_250 });
    expect(screen.getByText('Trade finance due date')).toBeTruthy();
    expect(screen.getByText('2026/12/29')).toBeTruthy();
    expect(screen.getByText(/^Interest RM\s?382\.50$/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Change the trade finance due date'));
    fireEvent.change(screen.getByLabelText('Trade finance due date'), { target: { value: '2027/01/05' } });
    fireEvent.click(screen.getByText('Save'));
    expect(setTfDueMutate.mock.calls[0]![0]).toEqual({ id: 'pv-9', tfDueDate: '2027-01-05', tfInterestSen: 38_250 });
  });

  test('a cancelled voucher shows the day with no pencil; a refund has no such field', () => {
    const { unmount } = at({ status: 'CANCELLED', tf_due_date: '2026-12-29' });
    expect(screen.getByText('2026/12/29')).toBeTruthy();
    expect(screen.queryByLabelText('Change the trade finance due date')).toBeNull();
    unmount();
    at({ status: 'POSTED', purpose: 'CUSTOMER_REFUND', tf_due_date: null });
    expect(screen.queryByText('Trade finance due date')).toBeNull();
  });
});
