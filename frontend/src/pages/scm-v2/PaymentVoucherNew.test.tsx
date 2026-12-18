/* The two-document split (owner 2026-08-30, AutoCount in hand: 正常 auto count
   是可以选payment voucher / AP Payment). What is pinned:
     • ?type=ap — supplier required, NO hand-written lines, tick a PI to pay it
       in full, and the save composes ONE GL line debiting the AP control;
     • plain /new — expense lines, no supplier, no PI section;
     • Paid From offers ONLY money accounts, pre-filled from BANK_DEFAULT.
   The server-side halves (money-account refusal, the roles window) are
   backend/src/scm/routes/accountRoles.test.ts. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';

const mutateAsync = vi.fn(async (_body: Record<string, unknown>) => ({ id: 'pv-1', pvNumber: 'PV-2609-001' }));

const extractAsync = vi.fn(async () => ({ bills: [] }));
const extractRequestAsync = vi.fn(async (_id: string): Promise<{ bills: unknown[] }> => ({ bills: [] }));
const uploadPvAsync = vi.fn(async (_v: { pvId: string; file: { name: string } }) => ({ ok: true, file: { id: 'f1' } }));
let copySourceDetail: { paymentVoucher: Record<string, unknown>; lines: Array<Record<string, unknown>>; allocations: unknown[] } | undefined;
/* What other unposted vouchers already applied (docs/bugs/0653) — empty
   everywhere but the reservations test, which sets and restores it. */
let reservations: { byPi: Record<string, number>; byApInvoice: Record<string, number>; holders: Record<string, string[]> } = { byPi: {}, byApInvoice: {}, holders: {} };
let refundSource: Record<string, unknown> | undefined;
/* Each read of the refund source: the document and the request left out of the held money (owner 2026-10-14). */
const refundSourceAsks: Array<[string, string | null]> = [];
const submitAsync = vi.fn(async (_id: string) => ({}));
vi.mock('../../vendor/scm/lib/payment-voucher-queries', () => ({
  useCreatePaymentVoucher: () => ({ mutateAsync, isPending: false }),
  useSubmitPaymentVoucher: () => ({ mutateAsync: submitAsync, isPending: false }),
  usePvReservations: () => ({ data: reservations, isLoading: false }),
  NO_RESERVATIONS: { byPi: {}, byApInvoice: {}, holders: {} },
  usePaymentVoucherDetail: (id: string | null) => ({ data: id ? copySourceDetail : undefined, isLoading: false }),
  useRefundSource: (_type: string, docNo: string, _excludePvId?: string | null, excludeRequestId: string | null = null) => {
    refundSourceAsks.push([docNo, excludeRequestId]);
    return { data: docNo && refundSource ? { source: refundSource } : undefined, isLoading: false, isError: false, error: null };
  },
  useExtractBills: () => ({ mutateAsync: extractAsync, isPending: false }),
  useExtractRequestBill: () => ({ mutateAsync: extractRequestAsync, isPending: false }),
  useUploadPvFile: () => ({ mutateAsync: uploadPvAsync, isPending: false }),
  fileToBase64: async (f: File) => `b64:${f.name}`,
  useSupplierAdvances: () => ({ data: { advances: [
    { id: 1, supplier_id: 'sup-1', pv_id: 'pv-old', pv_number: 'PV-2608-777', amount_sen: 80000, applied_sen: 30000, remaining_sen: 50000, created_at: '2026-08-20' },
  ], totalRemainingSen: 50000 }, isLoading: false }),
}));
/* The accounts the payee's past bills give each read line (owner 2026-12-07,
   先改科目) — answered only when a test sets it; every other call is refused
   as an unsigned-in session would be. */
type LineAccountAsk = { supplierId: string | null; payeeName: string | null; descriptions: Array<string | null> };
const lineAccountAsks: LineAccountAsk[] = [];
let lineAccountAnswer: Array<string | null> | null = null;
vi.mock('../../vendor/scm/lib/authed-fetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/authed-fetch')>()),
  authedFetch: async (path: string, init?: RequestInit) => {
    if (path === '/payment-vouchers/line-accounts' && lineAccountAnswer) {
      lineAccountAsks.push(JSON.parse(String(init?.body)) as LineAccountAsk);
      return { accounts: lineAccountAnswer };
    }
    throw new Error('Your session has expired — please sign in again.');
  },
}));
vi.mock('../../lib/idempotency', () => ({ useIdempotencyKey: () => 'idem-1' }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('../../vendor/scm/lib/ap-invoice-queries', () => ({
  useApInvoices: () => ({ data: { rows: [
    { kind: 'API', id: 'api-1', invoiceNumber: '2990-API-2609-001', supplierId: 'sup-1', supplierCode: 'S001', supplierName: 'Foshan Chairs', supplierInvoiceRef: 'RENT-9', invoiceDate: '2026-09-03', dueDate: null, currency: 'MYR', totalSen: 42000, paidSen: 0, outstandingSen: 42000, status: 'POSTED' },
  ] }, isLoading: false }),
}));
let payFromRole: string | null = null;
let supplierBank: Record<string, string> = {};
vi.mock('../../vendor/scm/lib/accounting-queries', async (importOriginal) => ({
  /* The real pure helpers stay (postableAccounts — docs/bugs/0693); only the hooks are stubbed. */
  ...(await importOriginal<typeof import('../../vendor/scm/lib/accounting-queries')>()),
  isControlSpecial: (s: string | null | undefined) => s === 'SDC' || s === 'SCC' || s === 'SBS',
  useAccounts: () => ({ data: { accounts: [
    { account_code: '310-0010', account_name: 'Bank — Maybank', account_type: 'ASSET', is_active: true, acc_money: true },
    { account_code: '310-0020', account_name: 'Bank — Hong Leong', account_type: 'ASSET', is_active: true, acc_money: true },
    { account_code: '320-1000', account_name: 'Cash in hand', account_type: 'ASSET', is_active: true, acc_money: true },
    { account_code: '900-A002', account_name: 'Advertisement', account_type: 'EXPENSE', is_active: true, acc_money: false },
    { account_code: '400-0000', account_name: 'Account Payable', account_type: 'LIABILITY', is_active: true, acc_money: false },
    { account_code: '405-0000', account_name: 'Other Creditos', account_type: 'LIABILITY', is_active: true, acc_money: false },
  ] }, isLoading: false }),
  useAccountRoles: () => ({ data: { roles: { BANK_DEFAULT: '310-0010', ...(payFromRole ? { BANK_PAY_DEFAULT: payFromRole } : {}), AP: '400-0000', AP_OTHER: '405-0000', AR: '300-0000' }, overridden: {} }, isLoading: false }),
  useSaveBankDefault: () => ({ mutate: vi.fn(), isPending: false }),
}));
const piReadsFor: Array<string | null> = [];
vi.mock('../../vendor/scm/lib/purchase-invoice-queries', () => ({
  useSupplierOpenPurchaseInvoices: (supplierId: string | null) => {
    piReadsFor.push(supplierId);
    return { data: { purchaseInvoices: [
      { id: 'pi-1', invoice_number: '2990-PI-2609-001', supplier_invoice_ref: 'INV-77', supplier_id: 'sup-1', status: 'POSTED', total_sen: 255000, paid_sen: 0, invoice_date: '2026-09-01' },
      { id: 'pi-2', invoice_number: '2990-PI-2609-002', supplier_invoice_ref: null, supplier_id: 'sup-1', status: 'POSTED', total_sen: 100000, paid_sen: 40000, invoice_date: '2026-08-15' },
      { id: 'pi-9', invoice_number: '2990-PI-2608-018', supplier_invoice_ref: null, supplier_id: 'sup-405', status: 'POSTED', total_sen: 1644000, paid_sen: 0, invoice_date: '2026-08-20' },
    ] }, isLoading: false };
  },
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useSuppliers: () => ({ data: [
    { id: 'sup-1', code: 'S001', name: 'Foshan Chairs', currency: 'MYR' },
    { id: 'sup-405', code: '405-Z002', name: 'Zhejiang Ju Miao', currency: 'MYR' },
    { id: 'sup-2', code: 'S002', name: 'Empty Hands Sdn Bhd', currency: 'MYR' },
  ], isLoading: false }),
  useSupplierDetail: () => ({ data: { supplier: { id: 'sup-1', currency: 'MYR', ...supplierBank } } }),
}));
vi.mock('../../vendor/scm/lib/currencies-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useActiveCurrencies: () => ({ data: [] }),
  rateFor: () => 1,
}));

/* Events (owner 2026-09-30, 5a) — the picker's list and the labels, stubbed; the real eventLabel stays. */
const EVENT_OPTIONS = [
  { id: 336, code: 'E-336', name: 'Pulau Pinang [AKEMI] HOMELOVE @ SETIA SPICE', startDate: '2026-09-04', endDate: '2026-09-06', status: 'confirmed', archived: false, venue: null, brand: 'AKEMI', organizer: 'HOMELOVE', boothNo: null },
  { id: 348, code: 'E-348', name: 'Pulau Pinang [AKEMI] MLE @ PWCC', startDate: '2026-09-25', endDate: '2026-09-27', status: 'confirmed', archived: false, venue: null, brand: 'AKEMI', organizer: 'MLE', boothNo: 'F1' },
];
const retagMutate = vi.fn();
/* 申请付款 — the request a voucher may answer (?fromRequest=); set by that test only. */
let requestDetail: Record<string, unknown> | undefined;
/* Several requests one voucher answers (?fromRequests=, owner 2026-11-04). */
let manyRequests: Record<string, Record<string, unknown>> = {};
/* 同一张单 (2026-10-01): other documents carrying the typed bill number and date. */
let billMatches: Array<Record<string, unknown>> = [];
const billMatchAsks: Array<[string, string, string | null]> = [];
vi.mock('../../vendor/scm/lib/payment-request-queries', () => ({
  usePaymentRequest: (id: string | null) => ({ data: id && requestDetail ? { request: requestDetail, finance: true } : undefined, isLoading: false }),
  usePaymentRequestsByIds: (ids: string[]) => ({ requests: ids.length > 0 ? ids.map((id) => manyRequests[id]).filter(Boolean) : null, error: null }),
  useBillMatches: (no: string, date: string, excludeRequest: string | null) => {
    billMatchAsks.push([no, date, excludeRequest]);
    return { data: no && date ? { matches: billMatches } : undefined };
  },
  billMatchText: (m: { number: string }) => `match ${m.number}`,
}));
vi.mock('../../vendor/scm/lib/event-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/event-queries')>()),
  useEventOptions: () => ({ data: EVENT_OPTIONS, isLoading: false }),
  useEventLabels: () => ({ data: new Map(EVENT_OPTIONS.map((e) => [e.id, e])) }),
  useRetagPvLine: () => ({ mutate: retagMutate, isPending: false }),
}));

import { PaymentVoucherNew } from './PaymentVoucherNew';
import { stashPvFiles, takePvFiles } from '../../vendor/scm/lib/pv-file-handoff';
import { todayMyt } from '../../vendor/scm/lib/dates';

const draw = (url: string) => render(
  <MemoryRouter initialEntries={[url]}><PaymentVoucherNew /></MemoryRouter>,
);

describe('the AP Payment (?type=ap)', () => {
  test('supplier required, no hand-written lines, tick pays in full, and the save debits AP', async () => {
    draw('/scm/payment-vouchers/new?type=ap');
    expect(screen.getByText('New AP payment')).toBeTruthy();
    expect(screen.queryByText('Lines')).toBeNull();

    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));
    /* The list shows each invoice's DATE, oldest first — the order you settle
       a supplier in (owner: 我也要看invoice 的日期). */
    const numbers = screen.getAllByText(/2990-PI-26/).map((el) => el.textContent);
    expect(numbers).toEqual(['2990-PI-2609-002', '2990-PI-2609-001']);
    expect(screen.getByText('2026/08/15')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Pay 2990-PI-2609-001 in full'));
    expect(screen.getByText(/Applying RM 2,550\.00/)).toBeTruthy();
    expect(screen.getByText(/Books: Dr 400-0000 Account Payable RM 2,550\.00/)).toBeTruthy();

    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.purpose).toBe('SUPPLIER_PAYMENT');
    expect(payload.supplierId).toBe('sup-1');
    expect(payload.lines).toEqual([
      expect.objectContaining({ debitAccountCode: '400-0000', amountSen: 255000 }),
    ]);
    expect(payload.allocations).toEqual([{ piId: 'pi-1', amountSen: 255000 }]);
  });

  /* Owner 2026-12-04 (为什么ap payment 看没有): the bills are read for the supplier picked,
     every open one, not picked out of the company's newest 500 invoices. */
  test('the bills listed are read for the supplier picked, nothing before one is picked', () => {
    piReadsFor.length = 0;
    draw('/scm/payment-vouchers/new?type=ap');
    expect(piReadsFor.length).toBeGreaterThan(0);
    expect(piReadsFor.every((s) => s === null)).toBe(true);
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));
    expect(piReadsFor.at(-1)).toBe('sup-1');
  });

  /* Owner 2026-11-08 (pv notes 我不想要全部挤在一排): the bank in fields of its own. */
  test('the supplier\'s bank fills the bank fields, not the Description; a typed number stays; the save sends them', async () => {
    mutateAsync.mockClear();
    supplierBank = { bank_name: 'PUBLIC BANK', bank_account_no: '3188 0000 11', bank_account_name: 'FOSHAN CHAIRS SDN BHD' };
    draw('/scm/payment-vouchers/new?type=ap');
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));
    expect((screen.getByLabelText('Bank') as HTMLInputElement).value).toBe('PUBLIC BANK');
    expect((screen.getByLabelText('Account no.') as HTMLInputElement).value).toBe('3188 0000 11');
    expect((screen.getByLabelText('Account name') as HTMLInputElement).value).toBe('FOSHAN CHAIRS SDN BHD');
    expect((screen.getByLabelText('Voucher remark') as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Account no.'), { target: { value: '3188 0000 99' } });
    fireEvent.click(screen.getByLabelText('Pay 2990-PI-2609-001 in full'));
    expect((screen.getByLabelText('Account no.') as HTMLInputElement).value).toBe('3188 0000 99');
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync.mock.calls[0]![0]).toMatchObject({
      payToBankName: 'PUBLIC BANK', payToAccountNo: '3188 0000 99', payToAccountName: 'FOSHAN CHAIRS SDN BHD',
    });
    supplierBank = {};
  });

  test('a 405-x supplier debits AP_OTHER — the split follows the code, not the screen', async () => {
    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new?type=ap');
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('405-Z002 · Zhejiang Ju Miao'));
    fireEvent.click(screen.getByLabelText('Pay 2990-PI-2608-018 in full'));
    const books = String(screen.getByText(/Books:/).textContent);
    expect(books).toContain('Dr 405-0000');
    expect(books).toContain('16,440.00');
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.supplierId).toBe('sup-405');
    expect(payload.lines).toEqual([
      expect.objectContaining({ debitAccountCode: '405-0000', amountSen: 1644000 }),
    ]);
  });

  test('unticking takes the invoice back out — nothing applied, save refused with a sentence', () => {
    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new?type=ap');
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));
    const tick = screen.getByLabelText('Pay 2990-PI-2609-002 in full');
    fireEvent.click(tick);
    expect(screen.getByText(/Applying RM 600\.00/)).toBeTruthy();
    fireEvent.click(tick);
    expect(screen.getByText(/Applying RM 0\.00/)).toBeTruthy();
    expect((screen.getByText('Save draft').closest('button') as HTMLButtonElement).disabled).toBe(true);
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});

describe('an AP invoice beside the purchase invoices (owner 2026-09-06)', () => {
  test('the supplier\'s open AP invoice lists with an AP tag, ticks like a PI, and the payload names apInvoiceId', async () => {
    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new?type=ap');
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));
    expect(screen.getByText('2990-API-2609-001')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Pay 2990-API-2609-001 in full'));
    expect(screen.getByText(/Applying RM 420\.00/)).toBeTruthy();
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.allocations).toEqual([{ apInvoiceId: 'api-1', amountSen: 42000 }]);
    expect(payload.lines).toEqual([expect.objectContaining({ debitAccountCode: '400-0000', amountSen: 42000 })]);
  });

  /* Item 2 (owner 2026-10-01): a balance request of a bill booked as an AP
     invoice is paid ON that invoice — ticked for the instalment, not the whole. */
  test('a balance request opens on its bill\'s AP invoice, ticked for the instalment, and the save names the request', async () => {
    mutateAsync.mockClear(); extractRequestAsync.mockClear();
    requestDetail = { id: 'prq-2', request_no: 'HC-PRQ-2610-002', requested_by_name: 'James Seow', payee_name: 'Foshan Chairs', amount_sen: 30000, purpose: 'Balance — rent', project_id: null, bank_name: null, bank_account_no: null, bank_account_name: null, status: 'SUBMITTED', stage: 'SUBMITTED', voucher: null, parent_request_id: 'prq-1', installment_no: 2 };
    draw('/scm/payment-vouchers/new?type=ap&supplier=sup-1&pi=api-1&amount=30000&fromRequest=prq-2');
    expect(await screen.findByText(/Applying RM 300\.00/)).toBeTruthy();
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.allocations).toEqual([{ apInvoiceId: 'api-1', amountSen: 30000 }]);
    expect(payload.paymentRequestId).toBe('prq-2');
    expect(extractRequestAsync).not.toHaveBeenCalled();
    requestDetail = undefined;
  });
});

/* docs/bugs/0889 — a purchase invoice's Record payment opens this page with
   ?supplier= and ?pi=, because the voucher is the only way a supplier is paid. */
describe('opened from a purchase invoice', () => {
  test('arrives with the supplier chosen and that invoice ticked in full, and saves it', async () => {
    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new?type=ap&supplier=sup-1&pi=pi-1');
    expect((screen.getByLabelText('Pay 2990-PI-2609-001 in full') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Pay 2990-PI-2609-002 in full') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/Applying RM 2,550\.00/)).toBeTruthy();
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.supplierId).toBe('sup-1');
    expect(payload.allocations).toEqual([{ piId: 'pi-1', amountSen: 255000 }]);
  });

  test('an operator who unticks it is not overruled', () => {
    draw('/scm/payment-vouchers/new?type=ap&supplier=sup-1&pi=pi-1');
    const tick = screen.getByLabelText('Pay 2990-PI-2609-001 in full') as HTMLInputElement;
    fireEvent.click(tick);
    expect(tick.checked).toBe(false);
    expect(screen.getByText(/Applying RM 0\.00/)).toBeTruthy();
  });

  test('an invoice the supplier\'s list does not carry is not ticked', () => {
    draw('/scm/payment-vouchers/new?type=ap&supplier=sup-1&pi=pi-9');
    expect(screen.getByText(/Applying RM 0\.00/)).toBeTruthy();
  });

  test('a plain Payment Voucher ignores both', () => {
    draw('/scm/payment-vouchers/new?supplier=sup-1&pi=pi-1');
    expect(screen.getByText('New payment voucher')).toBeTruthy();
    expect(screen.queryByLabelText('Pay 2990-PI-2609-001 in full')).toBeNull();
  });
});

describe('paying ahead (预付) on the AP Payment', () => {
  test('a prepay figure joins the total, the payload, and the Books line; the old advance is pointed at', async () => {
    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new?type=ap');
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));

    expect(screen.getByText(/already holds RM 500\.00 of unspent advance/)).toBeTruthy();
    expect(screen.getByText('PV-2608-777')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Pay 2990-PI-2609-002 in full'));
    const prepay = screen.getByLabelText('Prepay amount') as HTMLInputElement;
    fireEvent.focus(prepay);
    fireEvent.change(prepay, { target: { value: '1000.00' } });
    fireEvent.blur(prepay);
    expect(screen.getByText(/incl\. prepay RM 1,000\.00/)).toBeTruthy();

    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.lines).toEqual([
      expect.objectContaining({ debitAccountCode: '400-0000', amountSen: 60000 + 100000 }),
    ]);
    expect(payload.allocations).toEqual([{ piId: 'pi-2', amountSen: 60000 }]);
  });

  test('a supplier with NO outstanding invoice still gets the prepay box — the advance is the whole voucher (owner 2026-09-06)', async () => {
    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new?type=ap');
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S002 · Empty Hands Sdn Bhd'));
    expect(screen.getByText(/No outstanding bill from this supplier/)).toBeTruthy();
    const prepay = screen.getByLabelText('Prepay amount') as HTMLInputElement;
    fireEvent.focus(prepay);
    fireEvent.change(prepay, { target: { value: '500.00' } });
    fireEvent.blur(prepay);
    const save = screen.getByText('Save draft').closest('button') as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.lines).toEqual([expect.objectContaining({ debitAccountCode: '400-0000', amountSen: 50000 })]);
    expect(payload.allocations ?? []).toEqual([]);
  });
});

describe('copy as new (?copyFrom=…)', () => {
  test('content rides over — payee, Paid From, lines — while date stays today and nothing is applied', async () => {
    copySourceDetail = {
      paymentVoucher: {
        id: 'pv-9', pv_number: 'PV-2608-009', payee_name: 'TNB', voucher_date: '2026-08-01',
        credit_account_code: '320-1000', notes: 'august bill', currency: 'MYR', exchange_rate: 1, purpose: 'OTHER',
      },
      lines: [
        { description: 'Electricity Aug', debit_account_code: '900-A002', amount_sen: 45000 },
        { description: 'Deposit topup', debit_account_code: '900-A002', amount_sen: 5000 },
      ],
      allocations: [],
    };
    try {
      draw('/scm/payment-vouchers/new?copyFrom=pv-9');
      await waitFor(() => expect(screen.getByDisplayValue('TNB')).toBeTruthy());
      expect(screen.getByText(/Copied from PV-2608-009/)).toBeTruthy();
      expect(screen.getByDisplayValue('Electricity Aug')).toBeTruthy();
      expect(screen.getByDisplayValue('Deposit topup')).toBeTruthy();
      expect(screen.queryByDisplayValue('2026-08-01')).toBeNull();
    } finally {
      copySourceDetail = undefined;
    }
  });
});

describe('the plain Payment Voucher (/new)', () => {
  test('expense lines only — no supplier, no PI section, and Paid From offers only money', () => {
    draw('/scm/payment-vouchers/new');
    expect(screen.getByText('New payment voucher')).toBeTruthy();
    expect(screen.getByText('Lines')).toBeTruthy();
    expect(screen.queryByLabelText(/Supplier/)).toBeNull();
    expect(screen.queryByText('Outstanding bills')).toBeNull();

    const paidFrom = screen.getByLabelText(/Pay from/) as HTMLInputElement;
    expect(paidFrom.value).toBe('310-0010 · Bank — Maybank');
    fireEvent.focus(paidFrom);
    expect(screen.getByText('320-1000 · Cash in hand')).toBeTruthy();
    expect(screen.queryByText(/900-A002/)).toBeNull();
    expect(screen.queryByText(/400-0000/)).toBeNull();
  });

  /* Owner 2026-11-04: Houzs Century receives in Maybank, pays from Hong Leong. */
  test('Paid From pre-fills the pay-from bank when the company has one, not the receive bank', () => {
    payFromRole = '310-0020';
    try {
      draw('/scm/payment-vouchers/new');
      expect((screen.getByLabelText(/Pay from/) as HTMLInputElement).value).toBe('310-0020 · Bank — Hong Leong');
    } finally {
      payFromRole = null;
    }
  });

  test('a scanned bill with vendor memory pre-fills payee AND account — 记忆自动帮我填', () => {
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/scm/payment-vouchers/new',
        state: { billPrefill: {
          extraction: {
            vendorName: 'TENAGA NASIONAL BERHAD', vendorRegNo: null, documentKind: 'bill' as const,
            invoiceNumber: 'INV-77', invoiceDate: '2026-09-01', dueDate: null,
            currency: 'MYR', totalSen: 15000, sstSen: null, lines: [],
          },
          memory: { payeeName: 'TNB', debitAccountCode: '900-A002', purpose: 'OTHER', timesSeen: 3 },
        } },
      }]}><PaymentVoucherNew /></MemoryRouter>,
    );
    expect((screen.getByLabelText(/Pay to/) as HTMLInputElement).value).toBe('TNB');
    expect((screen.getByLabelText('Account (debit) *') as HTMLInputElement).value).toBe('900-A002 · Advertisement');
  });

  test("a scanned bill's lines take accounts from the payee's past bills, line by line; a line with none stays blank (先改科目)", async () => {
    lineAccountAsks.length = 0;
    lineAccountAnswer = ['900-A002', null];
    try {
      render(
        <MemoryRouter initialEntries={[{
          pathname: '/scm/payment-vouchers/new',
          state: { billPrefill: {
            extraction: {
              vendorName: 'TENAGA NASIONAL BERHAD', vendorRegNo: null, documentKind: 'bill' as const,
              invoiceNumber: 'INV-78', invoiceDate: '2026-09-01', dueDate: null,
              currency: 'MYR', totalSen: 15000, sstSen: null,
              lines: [{ description: 'Banner printing', amountSen: 10000 }, { description: 'Misc', amountSen: 5000 }],
            },
            memory: { payeeName: 'TNB', debitAccountCode: null, purpose: 'OTHER', timesSeen: 1 },
          } },
        }]}><PaymentVoucherNew /></MemoryRouter>,
      );
      await waitFor(() => expect(lineAccountAsks).toHaveLength(1));
      expect(lineAccountAsks[0]).toEqual({ supplierId: null, payeeName: 'TNB', descriptions: ['BANNER PRINTING', 'MISC'] });
      await waitFor(() => expect(screen.getByDisplayValue('900-A002 · Advertisement')).toBeTruthy());
      expect(screen.getAllByLabelText('Account (debit) *').map((el) => (el as HTMLInputElement).value)).toEqual(['900-A002 · Advertisement', '']);
    } finally {
      lineAccountAnswer = null;
    }
  });

  /* 普通 payment scan bill 可以 default 放今天吗 → 做 (owner 2026-09-08): the
     bill's date no longer overwrites the voucher's — that stays today, the
     day he records the payment. Its number and date ride in their own fields, and no
     longer in the Remark (owner 2026-11-09: 不要像之前一样显示bill no.). */
  test('a scanned bill leaves the voucher dated TODAY; the bill\'s number and date go to their own fields, not the Remark', () => {
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/scm/payment-vouchers/new',
        state: { billPrefill: {
          extraction: {
            vendorName: '99 SPEEDMART S/B', vendorRegNo: null, documentKind: 'receipt' as const,
            invoiceNumber: 'T0012', invoiceDate: '2026-08-25', dueDate: '2026-09-15',
            currency: 'MYR', totalSen: 1910, sstSen: null, lines: [],
          },
          memory: null,
        } },
      }]}><PaymentVoucherNew /></MemoryRouter>,
    );
    const [y, m, d] = todayMyt().split('-');
    const date = screen.getByLabelText(/Voucher date/) as HTMLInputElement;
    expect(date.value).toBe(`${y}/${m}/${d}`);
    expect(date.value).not.toBe('2026/08/25');
    expect((screen.getByLabelText('Voucher remark') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByLabelText('Bill no.') as HTMLInputElement).value).toBe('T0012');
    expect((screen.getByLabelText('Bill date') as HTMLInputElement).value).toBe('2026/08/25');
  });

  test('a scanned bill\'s FILES ride the stash and attach right after the save (print pv include ocr 的文件一起)', async () => {
    mutateAsync.mockClear();
    uploadPvAsync.mockClear();
    stashPvFiles([
      { name: 'tnb-page-1.pdf', mime: 'application/pdf', dataBase64: 'b64:tnb-page-1.pdf' },
      { name: 'tnb-page-2.jpg', mime: 'image/jpeg', dataBase64: 'b64:tnb-page-2.jpg' },
    ]);
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/scm/payment-vouchers/new',
        state: { billPrefill: {
          extraction: {
            vendorName: 'TENAGA NASIONAL BERHAD', vendorRegNo: null, documentKind: 'bill' as const,
            invoiceNumber: 'INV-77', invoiceDate: '2026-09-01', dueDate: null,
            currency: 'MYR', totalSen: 15000, sstSen: null, lines: [],
          },
          memory: { payeeName: 'TNB', debitAccountCode: '900-A002', purpose: 'OTHER', timesSeen: 3 },
        } },
      }]}><PaymentVoucherNew /></MemoryRouter>,
    );
    expect(takePvFiles()).toEqual([]);
    expect(screen.getByText(/2 scanned file\(s\) will be attached/)).toBeTruthy();
    expect(screen.getByText(/tnb-page-1\.pdf, tnb-page-2\.jpg/)).toBeTruthy();

    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(uploadPvAsync).toHaveBeenCalledTimes(2));
    expect(uploadPvAsync.mock.calls.map((c) => [c[0].pvId, c[0].file.name])).toEqual([
      ['pv-1', 'tnb-page-1.pdf'],
      ['pv-1', 'tnb-page-2.jpg'],
    ]);
    await waitFor(() => expect(screen.queryByText(/did not attach/)).toBeNull());
  });

  /* 越学越会认 (owner 2026-12-07): the name read off the bill rides the save, so the next bill printing it finds this payee. */
  test('a voucher saved from a scanned bill sends the name read off it; a bill with no name read sends none', async () => {
    const saveFrom = async (vendorName: string | null) => {
      mutateAsync.mockClear();
      const view = render(
        <MemoryRouter initialEntries={[{
          pathname: '/scm/payment-vouchers/new',
          state: { billPrefill: {
            extraction: {
              vendorName, vendorRegNo: null, documentKind: 'bill' as const,
              invoiceNumber: 'INV-79', invoiceDate: '2026-09-01', dueDate: null,
              currency: 'MYR', totalSen: 15000, sstSen: null, lines: [],
            },
            memory: { payeeName: 'TNB', debitAccountCode: '900-A002', purpose: 'OTHER', timesSeen: 3 },
          } },
        }]}><PaymentVoucherNew /></MemoryRouter>,
      );
      fireEvent.click(screen.getByText('Save draft'));
      await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
      const payload = mutateAsync.mock.calls[0]![0];
      view.unmount();
      return payload;
    };
    expect(await saveFrom(' Tenaga Nasional Berhad ')).toMatchObject({ payeeName: 'TNB', printedName: 'Tenaga Nasional Berhad' });
    expect(await saveFrom(null)).not.toHaveProperty('printedName');
  });

  test('Insert adds a line and lands on its account; Enter on an amount moves down, adding a line at the end (owner 2026-09-06)', () => {
    draw('/scm/payment-vouchers/new');
    expect(screen.queryByLabelText('line 2 amount')).toBeNull();
    fireEvent.keyDown(screen.getByLabelText('line 1 amount'), { key: 'Insert' });
    const second = screen.getByLabelText('line 2 amount');
    const landed = document.activeElement as HTMLElement | null;
    expect(landed?.getAttribute('role')).toBe('combobox');
    expect(landed?.closest('[data-line]')?.contains(second)).toBe(true);

    fireEvent.keyDown(second, { key: 'Enter' });
    const third = screen.getByLabelText('line 3 amount');
    expect((document.activeElement as HTMLElement | null)?.closest('[data-line]')?.contains(third)).toBe(true);
  });

  /* The owner's typing order (2026-09-08: 可以先 account, 再到 description, 再到
     amount 吗) — Tab follows the DOM, so the DOM says account, description,
     amount, as the AP invoice and the Other Debtor bill already do. */
  test('a line reads account, then description, then amount — in that Tab order', () => {
    draw('/scm/payment-vouchers/new');
    const line = screen.getByLabelText('line 1 amount').closest('[data-line]')!;
    const account = line.querySelector('[role="combobox"]')!;
    const description = line.querySelector('input[placeholder^="e.g. Sea freight"]')!;
    const amount = screen.getByLabelText('line 1 amount');
    const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(before(account, description)).toBe(true);
    expect(before(description, amount)).toBe(true);
  });

  /* 像 autocount 按 f3 (owner 2026-09-08): F3 anywhere on the form is the
     Create button; Ctrl+S too. An unfinished voucher gets the button's own
     sentence, not a half save. */
  test('F3 creates the voucher once it is complete; on an unfinished one it only explains', async () => {
    mutateAsync.mockClear();
    const filled = render(
      <MemoryRouter initialEntries={[{
        pathname: '/scm/payment-vouchers/new',
        state: { billPrefill: {
          extraction: {
            vendorName: 'TENAGA NASIONAL BERHAD', vendorRegNo: null, documentKind: 'bill' as const,
            invoiceNumber: 'INV-77', invoiceDate: '2026-09-01', dueDate: null,
            currency: 'MYR', totalSen: 15000, sstSen: null, lines: [],
          },
          memory: { payeeName: 'TNB', debitAccountCode: '900-A002', purpose: 'OTHER', timesSeen: 3 },
        } },
      }]}><PaymentVoucherNew /></MemoryRouter>,
    );
    expect(screen.getByText('F3 saves')).toBeTruthy();
    const f3 = new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true });
    window.dispatchEvent(f3);
    expect(f3.defaultPrevented).toBe(true);
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    filled.unmount();

    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true, bubbles: true }));
    expect(await screen.findByText('Enter a payee')).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  test('Bank Charges is sent as its own sen figure and leaves the lines alone', async () => {
    mutateAsync.mockClear();
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/scm/payment-vouchers/new',
        state: { billPrefill: {
          extraction: {
            vendorName: 'TENAGA NASIONAL BERHAD', vendorRegNo: null, documentKind: 'bill' as const,
            invoiceNumber: 'INV-77', invoiceDate: '2026-09-01', dueDate: null,
            currency: 'MYR', totalSen: 15000, sstSen: null, lines: [],
          },
          memory: { payeeName: 'TNB', debitAccountCode: '900-A002', purpose: 'OTHER', timesSeen: 3 },
        } },
      }]}><PaymentVoucherNew /></MemoryRouter>,
    );
    const charge = screen.getByLabelText('Bank charges') as HTMLInputElement;
    fireEvent.focus(charge);
    fireEvent.change(charge, { target: { value: '10.50' } });
    fireEvent.blur(charge);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.bankChargeSen).toBe(1050);
    expect(payload.lines).toEqual([expect.objectContaining({ amountSen: 15000 })]);
  });

  test('the account search actually narrows — 打关键字眼 finds the account', () => {
    draw('/scm/payment-vouchers/new');
    const paidFrom = screen.getByLabelText(/Pay from/) as HTMLInputElement;
    fireEvent.focus(paidFrom);
    fireEvent.change(paidFrom, { target: { value: 'cash' } });
    expect(screen.getByText('320-1000 · Cash in hand')).toBeTruthy();
    expect(screen.queryByText(/Bank — Maybank/)).toBeNull();
    fireEvent.mouseDown(screen.getByText('320-1000 · Cash in hand'));
    expect(paidFrom.value).toBe('320-1000 · Cash in hand');
  });
});

describe('the event each line is for (owner 2026-09-30, 5a — the header a default)', () => {
  test('the header event sets every line and each new one; a line may name its own; the payload carries each', async () => {
    mutateAsync.mockClear();
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/scm/payment-vouchers/new',
        state: { billPrefill: {
          extraction: {
            vendorName: 'HOMELOVE EXPO', vendorRegNo: null, documentKind: 'invoice' as const,
            invoiceNumber: 'HL-0904', invoiceDate: '2026-09-01', dueDate: null,
            currency: 'MYR', totalSen: 10500, sstSen: null,
            lines: [{ description: 'Booth rental', amountSen: 10000 }, { description: 'Admin fee', amountSen: 500 }],
          },
          memory: { payeeName: 'HOMELOVE EXPO', debitAccountCode: '900-A002', purpose: 'OTHER', timesSeen: 2 },
        } },
      }]}><PaymentVoucherNew /></MemoryRouter>,
    );
    fireEvent.focus(screen.getByLabelText('Event for all lines'));
    fireEvent.mouseDown(screen.getByText(/HOMELOVE @ SETIA SPICE/));
    expect((screen.getByLabelText('line 1 event') as HTMLInputElement).value).toMatch(/HOMELOVE @ SETIA SPICE/);
    expect((screen.getByLabelText('line 2 event') as HTMLInputElement).value).toMatch(/HOMELOVE @ SETIA SPICE/);

    fireEvent.focus(screen.getByLabelText('line 2 event'));
    fireEvent.mouseDown(screen.getByText(/MLE @ PWCC/));
    expect((screen.getByLabelText('line 2 event') as HTMLInputElement).value).toMatch(/MLE @ PWCC/);

    fireEvent.keyDown(screen.getByLabelText('line 2 amount'), { key: 'Insert' });
    expect((screen.getByLabelText('line 3 event') as HTMLInputElement).value).toMatch(/HOMELOVE @ SETIA SPICE/);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0]![0].lines).toEqual([
      expect.objectContaining({ description: 'BOOTH RENTAL', amountSen: 10000, projectId: 336 }),
      expect.objectContaining({ description: 'ADMIN FEE', amountSen: 500, projectId: 348 }),
    ]);
  });
});

describe('the event a scanned bill names (6a — suggest, never bind)', () => {
  test('the pile hands the suggestion over; Use sets the header event and every line', () => {
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/scm/payment-vouchers/new',
        state: { billPrefill: {
          extraction: {
            vendorName: 'HOMELOVE EXPO', vendorRegNo: null, documentKind: 'invoice' as const,
            invoiceNumber: 'HL-0904', invoiceDate: '2026-09-01', dueDate: null, currency: 'MYR', totalSen: 10500, sstSen: null,
            lines: [{ description: 'Booth rental', amountSen: 10000 }, { description: 'Admin fee', amountSen: 500 }],
          },
          memory: null,
          eventSuggestions: [{ id: 336, score: 95, reasons: ['booth 1129', 'same days'], event: EVENT_OPTIONS[0] }],
        } },
      }]}><PaymentVoucherNew /></MemoryRouter>,
    );
    const note = screen.getByRole('note', { name: 'Events the bill names' });
    expect(note.textContent).toContain('booth 1129 · same days');
    fireEvent.click(screen.getByLabelText('Use Pulau Pinang [AKEMI] HOMELOVE @ SETIA SPICE'));
    expect((screen.getByLabelText('Event for all lines') as HTMLInputElement).value).toMatch(/HOMELOVE @ SETIA SPICE/);
    expect((screen.getByLabelText('line 2 event') as HTMLInputElement).value).toMatch(/HOMELOVE @ SETIA SPICE/);
    expect(screen.getByText('✓ in use')).toBeTruthy();
  });
});

describe('answering several payment requests with ONE voucher (?fromRequests=)', () => {
  const req = (id: string, no: string, payee: string, purpose: string, amount: number) => ({
    id, request_no: no, payee_name: payee, purpose, amount_sen: amount, project_id: null,
    bank_name: 'Maybank', bank_account_no: '5232', bank_account_name: payee, status: 'SUBMITTED', stage: 'SUBMITTED',
  });
  test('one line per request; different payees leave the payee blank; the save names every request', async () => {
    mutateAsync.mockClear();
    manyRequests = {
      a: req('a', '2990-PRQ-2611-002', 'CHOW WAI MAN', 'lalamove to Armani', 3320),
      b: req('b', '2990-PRQ-2611-010', 'LOO WEN WEI', 'meta ads invoice', 11786),
    };
    draw('/scm/payment-vouchers/new?fromRequests=a,b');
    expect((screen.getByLabelText(/^Pay to/) as HTMLInputElement).value).toBe('');
    expect(screen.getByText(/Answering 2 payment requests, RM 151.06 in all/)).toBeTruthy();
    expect(screen.getByText(/They name different payees/)).toBeTruthy();
    expect(screen.getByText(/They name different banks: type the bank yourself/)).toBeTruthy();
    expect((screen.getByLabelText('Bank') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Voucher remark') as HTMLTextAreaElement).value).toBe('lalamove to Armani; meta ads invoice');
    fireEvent.change(screen.getByLabelText(/^Pay to/), { target: { value: 'STAFF CLAIMS' } });
    for (const n of [1, 2]) {
      const account = screen.getByLabelText(`line ${n} amount`).closest('[data-line]')!.querySelector('[role="combobox"]') as HTMLInputElement;
      fireEvent.focus(account);
      fireEvent.mouseDown(screen.getByText('900-A002 · Advertisement'));
    }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.paymentRequestIds).toEqual(['a', 'b']);
    expect(payload.paymentRequestId).toBeUndefined();
    expect((payload.lines as Array<{ description: string; amountSen: number }>).map((l) => [l.description, l.amountSen])).toEqual([
      ['2990-PRQ-2611-002 lalamove to Armani', 3320],
      ['2990-PRQ-2611-010 meta ads invoice', 11786],
    ]);
    manyRequests = {};
  });

  /* Owner 2026-12-18 (merge 两张 request 去一张 PV 时，它的 account 不会带过去). */
  test("each line's account follows the payee's past bills; one account typed two ways still fills the bank", async () => {
    mutateAsync.mockClear();
    lineAccountAsks.length = 0;
    lineAccountAnswer = ['900-A002', '900-A002'];
    manyRequests = {
      a: { ...req('a', 'PRQ-A', 'TEST PAYEE', 'Paper cups', 2700), bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'EXAMPLE BANK' },
      b: { ...req('b', 'PRQ-B', 'TEST PAYEE', 'Hex key set', 790), bank_name: 'EXAMPLE BANK', bank_account_no: '1234567890', bank_account_name: 'TEST PAYEE' },
    };
    try {
      draw('/scm/payment-vouchers/new?fromRequests=a,b');
      await waitFor(() => expect(lineAccountAsks).toHaveLength(1));
      expect(lineAccountAsks[0]).toEqual({ supplierId: null, payeeName: 'TEST PAYEE', descriptions: ['PRQ-A Paper cups', 'PRQ-B Hex key set'] });
      await waitFor(() => expect(screen.getAllByLabelText('Account (debit) *').map((el) => (el as HTMLInputElement).value))
        .toEqual(['900-A002 · Advertisement', '900-A002 · Advertisement']));
      expect(screen.queryByText(/They name different banks/)).toBeNull();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
      await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
      const payload = mutateAsync.mock.calls[0]![0];
      expect(payload).toMatchObject({ payToBankName: 'EXAMPLE BANK', payToAccountNo: '1234567890', payToAccountName: 'TEST PAYEE' });
      expect((payload.lines as Array<{ debitAccountCode: string }>).map((l) => l.debitAccountCode)).toEqual(['900-A002', '900-A002']);
    } finally {
      lineAccountAnswer = null;
      manyRequests = {};
    }
  });
});

describe('answering a payment request (?fromRequest=, 申请付款)', () => {
  test('the payee, the asked amount, the purpose, the event and the request fill in; the save names the request', async () => {
    mutateAsync.mockClear();
    requestDetail = { id: 'prq-1', request_no: 'HC-PRQ-2609-004', requested_by_name: 'James Seow', payee_name: 'MLE EVENTS SDN BHD', amount_sen: 850000, purpose: 'Booth F1 rental', project_id: 348, bank_name: 'Maybank', bank_account_no: '5123', bank_account_name: 'MLE EVENTS SDN BHD', status: 'SUBMITTED', stage: 'SUBMITTED', voucher: null };
    draw('/scm/payment-vouchers/new?fromRequest=prq-1');
    expect((screen.getByLabelText(/^Pay to/) as HTMLInputElement).value).toBe('MLE EVENTS SDN BHD');
    expect(screen.getByText(/Answering HC-PRQ-2609-004 from James Seow/)).toBeTruthy();
    expect((screen.getByLabelText('line 1 event') as HTMLInputElement).value).toMatch(/MLE @ PWCC/);
    expect((screen.getByLabelText('Event for all lines') as HTMLInputElement).value).toMatch(/MLE @ PWCC/);
    const account = screen.getByLabelText('line 1 amount').closest('[data-line]')!.querySelector('[role="combobox"]') as HTMLInputElement;
    fireEvent.focus(account);
    fireEvent.mouseDown(screen.getByText('900-A002 · Advertisement'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.paymentRequestId).toBe('prq-1');
    /* What it is for in the Description; the bank in its own fields (owner 2026-11-08). */
    expect(payload.notes).toBe('Booth F1 rental');
    expect(payload).toMatchObject({ payToBankName: 'Maybank', payToAccountNo: '5123', payToAccountName: 'MLE EVENTS SDN BHD' });
    expect(payload.lines).toEqual([expect.objectContaining({ description: 'Booth F1 rental', debitAccountCode: '900-A002', amountSen: 850000, projectId: 348 })]);
    requestDetail = undefined;
  });

  /* Owner 2026-10-02 (多一个第五给他们写note): the requester's note comes along. */
  test('the requester\'s note comes along into the voucher\'s notes', async () => {
    mutateAsync.mockClear();
    requestDetail = { id: 'prq-1', request_no: 'HC-PRQ-2609-004', requested_by_name: 'James Seow', payee_name: 'MLE EVENTS SDN BHD', amount_sen: 850000, purpose: 'Booth F1 rental', project_id: 348, bank_name: 'Maybank', bank_account_no: '5123', bank_account_name: 'MLE EVENTS SDN BHD', status: 'SUBMITTED', stage: 'SUBMITTED', voucher: null, note: 'Pay before 25/09' };
    draw('/scm/payment-vouchers/new?fromRequest=prq-1');
    const account = screen.getByLabelText('line 1 amount').closest('[data-line]')!.querySelector('[role="combobox"]') as HTMLInputElement;
    fireEvent.focus(account);
    fireEvent.mouseDown(screen.getByText('900-A002 · Advertisement'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0]![0].notes).toBe('Booth F1 rental · Pay before 25/09');
    requestDetail = undefined;
  });

  /* 6.2 (owner 2026-09-30): the requester's bill is READ on opening — its lines
     replace the one asked for, on the request's event, under the account this
     vendor was last paid from; its number and date join the notes; a total that
     differs from the amount asked is said. */
  test('its bill is read on opening: the lines, the bill in the Description, and a total that differs is said', async () => {
    mutateAsync.mockClear(); extractRequestAsync.mockClear();
    requestDetail = { id: 'prq-1', request_no: 'HC-PRQ-2609-004', requested_by_name: 'James Seow', payee_name: 'MLE EVENTS SDN BHD', amount_sen: 850000, purpose: 'Booth F1 rental', project_id: 348, bank_name: null, bank_account_no: null, bank_account_name: null, status: 'SUBMITTED', stage: 'SUBMITTED', voucher: null };
    extractRequestAsync.mockResolvedValueOnce({ bills: [{
      index: 0, ok: true,
      extraction: { vendorName: 'MLE EVENTS SDN BHD', vendorRegNo: null, documentKind: 'invoice', invoiceNumber: 'MLE-0925', invoiceDate: '2026-09-01', dueDate: null, currency: 'MYR', totalSen: 800000, sstSen: null, lines: [{ description: 'Booth F1 rental 50%', amountSen: 800000 }] },
      supplierMatch: null, memory: { payeeName: 'MLE EVENTS', debitAccountCode: '900-A002', purpose: 'OTHER', timesSeen: 2 }, eventSuggestions: [],
    }] });
    draw('/scm/payment-vouchers/new?fromRequest=prq-1');
    expect(await screen.findByText(/The bill reads RM 8,000\.00 but James Seow asked for RM 8,500\.00 — check which is right\./)).toBeTruthy();
    expect(extractRequestAsync).toHaveBeenCalledWith('prq-1');
    expect((screen.getByLabelText(/^Pay to/) as HTMLInputElement).value).toBe('MLE EVENTS SDN BHD');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload.paymentRequestId).toBe('prq-1');
    expect(payload.notes).toBe('Booth F1 rental');
    expect(payload).toMatchObject({ billRef: 'MLE-0925', billDate: '2026-09-01' });
    expect(payload).toMatchObject({ payToBankName: null, payToAccountNo: null, payToAccountName: null });
    expect(payload.lines).toEqual([expect.objectContaining({ description: 'BOOTH F1 RENTAL 50%', debitAccountCode: '900-A002', amountSen: 800000, projectId: 348 })]);
    expect(payload).toMatchObject({ billRef: 'MLE-0925', billDate: '2026-09-01' });
    requestDetail = undefined;
  });

  /* Item 3 (owner 2026-10-01): a bill read as a PROFORMA is paid owing its official invoice — pre-ticked. */
  test('a proforma read off the request\'s bill pre-ticks 欠正式单; the save sends it', async () => {
    mutateAsync.mockClear(); extractRequestAsync.mockClear();
    requestDetail = { id: 'prq-1', request_no: 'HC-PRQ-2609-004', requested_by_name: 'James Seow', payee_name: 'MLE EVENTS SDN BHD', amount_sen: 850000, purpose: 'Booth F1 rental', project_id: 348, bank_name: null, bank_account_no: null, bank_account_name: null, status: 'SUBMITTED', stage: 'SUBMITTED', voucher: null };
    extractRequestAsync.mockResolvedValueOnce({ bills: [{
      index: 0, ok: true,
      extraction: { vendorName: 'MLE EVENTS SDN BHD', vendorRegNo: null, documentKind: 'proforma', invoiceNumber: 'PF-0925', invoiceDate: '2026-09-01', dueDate: null, currency: 'MYR', totalSen: 850000, sstSen: null, lines: [{ description: 'Booth F1 rental', amountSen: 850000 }] },
      supplierMatch: null, memory: { payeeName: 'MLE EVENTS', debitAccountCode: '900-A002', purpose: 'OTHER', timesSeen: 2 }, eventSuggestions: [],
    }] });
    draw('/scm/payment-vouchers/new?fromRequest=prq-1');
    await waitFor(() => expect((screen.getByLabelText('Official invoice owed') as HTMLInputElement).checked).toBe(true));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0]![0]).toMatchObject({ officialDocOwed: true, billRef: 'PF-0925' });
    requestDetail = undefined;
  });

  /* Item 1 (owner 2026-10-01): the request's bill number and date fill the
     voucher's; the same pair on another document is said out loud. */
  test('the request\'s bill number and date fill in; the same bill elsewhere is said; the save carries the pair', async () => {
    mutateAsync.mockClear(); billMatchAsks.length = 0;
    billMatches = [{ kind: 'PV', id: 'pv-4', number: 'HC-PV-2609-004', amountSen: 850000, status: 'POSTED', answeredBy: null }];
    requestDetail = { id: 'prq-1', request_no: 'HC-PRQ-2609-004', requested_by_name: 'James Seow', payee_name: 'MLE EVENTS SDN BHD', amount_sen: 850000, purpose: 'Booth F1 rental', project_id: 348, bank_name: null, bank_account_no: null, bank_account_name: null, status: 'SUBMITTED', stage: 'SUBMITTED', voucher: null, bill_no: 'MLE-0925', bill_date: '2026-09-01' };
    draw('/scm/payment-vouchers/new?fromRequest=prq-1');
    expect((screen.getByLabelText('Bill no.') as HTMLInputElement).value).toBe('MLE-0925');
    expect(screen.getByText('match HC-PV-2609-004')).toBeTruthy();
    expect(billMatchAsks).toContainEqual(['MLE-0925', '2026-09-01', 'prq-1']);
    const account = screen.getByLabelText('line 1 amount').closest('[data-line]')!.querySelector('[role="combobox"]') as HTMLInputElement;
    fireEvent.focus(account);
    fireEvent.mouseDown(screen.getByText('900-A002 · Advertisement'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', cancelable: true, bubbles: true }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0]![0]).toMatchObject({ billRef: 'MLE-0925', billDate: '2026-09-01', paymentRequestId: 'prq-1' });
    requestDetail = undefined; billMatches = [];
  });
});

describe('invoices another unapproved voucher already applies stay off the picker (owner 2026-09-07: payment 已经分配了就不要显示)', () => {
  test('a fully reserved invoice is not offered; a partly reserved one offers only what is left', () => {
    reservations = {
      byPi: { 'pi-2': 60000, 'pi-1': 55000 },
      byApInvoice: { 'api-1': 42000 },
      holders: { 'pi-2': ['2990-HPV-2609-003'], 'pi-1': ['2990-HPV-2609-004'], 'api-1': ['2990-HPV-2604-006'] },
    };
    try {
      draw('/scm/payment-vouchers/new?type=ap');
      fireEvent.focus(screen.getByLabelText(/Supplier \*/));
      fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));
      expect(screen.queryByText('2990-PI-2609-002')).toBeNull();
      expect(screen.queryByText('2990-API-2609-001')).toBeNull();
      expect(screen.getByText('2990-PI-2609-001')).toBeTruthy();
      fireEvent.click(screen.getByLabelText('Pay 2990-PI-2609-001 in full'));
      expect(screen.getByText(/Applying RM 2,000\.00/)).toBeTruthy();
    } finally {
      reservations = { byPi: {}, byApInvoice: {}, holders: {} };
    }
  });
});

describe('the Customer Refund (?type=refund, §14)', () => {
  test('names the document, reads its customer and payments, and the save carries the source and the amount — no lines, no payee typed', async () => {
    mutateAsync.mockClear();
    refundSource = {
      type: 'SO', docNo: '2990-SO-2607-001', status: 'CANCELLED',
      customer: { name: 'Ah Meng', phone: '0123', customerId: 'cust-1', debtorCode: null },
      payments: [
        { id: 'p1', paidOn: '2026-07-01', method: 'transfer', provider: null, amountSen: 50000, booked: true },
        { id: 'p2', paidOn: '2026-07-02', method: 'imported', provider: null, amountSen: 30000, booked: false },
      ],
      bookedSen: 50000, refunds: [{ id: 'pv-old', pvNumber: '2990-MRF-2607-001', status: 'POSTED', voucherDate: '2026-07-20', totalSen: 20000 }],
      refundedSen: 20000, refundableSen: 30000, eligible: true, reason: null,
      /* Two deposit invoices still stand on the order (docs/bugs/0860). */
      deposits: { count: 2, standingSen: 150000 },
    };
    draw('/scm/payment-vouchers/new?type=refund');
    expect(screen.getByText('New customer refund')).toBeTruthy();
    expect(screen.queryByText('Lines')).toBeNull();
    expect(screen.queryByText('Internal transfer')).toBeNull();
    const doc = screen.getByLabelText('Refunded document') as HTMLInputElement;
    fireEvent.change(doc, { target: { value: ' 2990-SO-2607-001 ' } });
    fireEvent.keyDown(doc, { key: 'Enter' });
    await waitFor(() => expect((screen.getByLabelText('Customer') as HTMLInputElement).value).toBe('Ah Meng · 0123'));
    /* The deposit-invoice half is said before the voucher is raised (docs/bugs/0860). */
    expect(screen.getByText(/2 deposit invoices standing for/)).toBeTruthy();
    /* Payments with their ledger flag; on an order the AutoCount row counts
       too (owner 2026-10-05) and says so. */
    expect(screen.getByText('✓ booked')).toBeTruthy();
    expect(screen.getByText('from AutoCount — counts')).toBeTruthy();
    expect(screen.getByText('RM 300.00 refundable')).toBeTruthy();
    expect(screen.getByText('2990-MRF-2607-001').closest('a')!.getAttribute('href')).toBe('/scm/payment-vouchers/pv-old');
    const amount = screen.getByLabelText('Refund amount') as HTMLInputElement;
    expect(amount.value).toBe('300.00');
    fireEvent.focus(amount);
    fireEvent.change(amount, { target: { value: '120' } });
    fireEvent.blur(amount);
    expect(screen.getByText(/Books: Dr 300-0000 Trade Debtors \(Ah Meng\) RM 120\.00 · Cr 310-0010 RM 120\.00/)).toBeTruthy();
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload).toMatchObject({
      purpose: 'CUSTOMER_REFUND', payeeName: 'Ah Meng', supplierId: null, creditAccountCode: '310-0010',
      refundSourceType: 'SO', refundSourceDocNo: '2990-SO-2607-001', refundAmountSen: 12000, lines: [],
    });
    refundSource = undefined;
  });

  test('an ineligible document says why and the amount stays shut', async () => {
    mutateAsync.mockClear();
    refundSource = {
      type: 'SI', docNo: 'HC-SI-2607-001', status: 'SENT',
      customer: { name: 'Ali', phone: null, customerId: null, debtorCode: 'D001' },
      payments: [{ id: 'sp1', paidOn: '2026-07-01', method: 'transfer', provider: null, amountSen: 80000, booked: true }],
      bookedSen: 80000, refunds: [], refundedSen: 0, refundableSen: 80000, eligible: false,
      reason: 'HC-SI-2607-001 still stands (SENT) — a refund would leave the customer owing it again.',
    };
    draw('/scm/payment-vouchers/new?type=refund');
    fireEvent.click(screen.getByText('Sales Invoice'));
    const doc = screen.getByLabelText('Refunded document') as HTMLInputElement;
    fireEvent.change(doc, { target: { value: 'HC-SI-2607-001' } });
    fireEvent.blur(doc);
    await waitFor(() => expect(screen.getByText(/still stands/)).toBeTruthy());
    expect((screen.getByLabelText('Refund amount') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByText('Save draft').closest('button') as HTMLButtonElement).disabled).toBe(true);
    refundSource = undefined;
  });

  /* Owner 2026-10-14: a refund raised from a Sales Order is a payment request — Finance
     approves it here, on its own order, for the amount asked. */
  test('answering a refund request: its order fixed, its amount, the customer\'s bank in the bank fields, no bill read; the save names the request', async () => {
    mutateAsync.mockClear(); extractRequestAsync.mockClear(); refundSourceAsks.length = 0;
    requestDetail = {
      id: 'r9', request_no: 'HC-PRQ-2610-009', requested_by_name: 'Nancy', payee_name: 'NG WAN JUN', amount_sen: 120_000,
      purpose: 'Customer want cancel this bill', bank_name: 'Maybank', bank_account_no: '5123 4567 8901', bank_account_name: 'NG WAN JUN',
      note: null, project_id: null, bill_no: null, bill_date: null, refund_source_type: 'SO', refund_source_doc_no: 'HC-SO-2610-144',
    };
    refundSource = {
      type: 'SO', docNo: 'HC-SO-2610-144', status: 'CANCELLED',
      customer: { name: 'NG WAN JUN', phone: '012', customerId: 'c9', debtorCode: null },
      payments: [{ id: 'p1', paidOn: '2026-10-01', method: 'transfer', provider: null, amountSen: 336_500, booked: true }],
      bookedSen: 336_500, refunds: [], refundedSen: 0, requestedSen: 50_000, refundableSen: 286_500, eligible: true, reason: null,
    };
    draw('/scm/payment-vouchers/new?type=refund&fromRequest=r9');
    const doc = screen.getByLabelText('Refunded document') as HTMLInputElement;
    await waitFor(() => expect(doc.value).toBe('HC-SO-2610-144'));
    expect(doc.readOnly).toBe(true);
    expect((screen.getByText('Sales Invoice').closest('button') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Answering HC-PRQ-2610-009 from Nancy — a refund of RM 1,200\.00 on HC-SO-2610-144/)).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Refund amount') as HTMLInputElement).value).toBe('1,200.00'));
    expect(refundSourceAsks.some(([d, ex]) => d === 'HC-SO-2610-144' && ex === 'r9')).toBe(true);
    expect(screen.getByText(/Waiting on other refund requests/)).toBeTruthy();
    expect(extractRequestAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    const payload = mutateAsync.mock.calls[0]![0];
    expect(payload).toMatchObject({
      purpose: 'CUSTOMER_REFUND', refundSourceType: 'SO', refundSourceDocNo: 'HC-SO-2610-144', refundAmountSen: 120_000, paymentRequestId: 'r9',
    });
    expect(payload.notes).toBe('Customer want cancel this bill');
    expect(payload).toMatchObject({ payToBankName: 'Maybank', payToAccountNo: '5123 4567 8901', payToAccountName: 'NG WAN JUN' });
    requestDetail = undefined; refundSource = undefined;
  });
});

/* Owner 2026-12-17 (我需要做 Payment 的时候可以放 Due Date): the day the bank is repaid
   when the payment was made with trade finance, and beside it once a day is typed
   the interest repaid with it (owner 2026-12-18: 照银行单打; 重要的是利息罢了, no fee box);
   the server's rules are backend/tests/pvTfDueDate.test.ts. */
describe('the trade finance due date', () => {
  test('a typed day goes with the save; none typed, none sent; a refund has no such field', async () => {
    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new?type=ap');
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));
    fireEvent.click(screen.getByLabelText('Pay 2990-PI-2609-001 in full'));
    expect(screen.queryByLabelText('Trade finance interest')).toBeNull();
    fireEvent.change(screen.getByLabelText('Trade finance due date'), { target: { value: '2027/01/13' } });
    expect(screen.queryByLabelText('Trade finance fee')).toBeNull();
    const interest = screen.getByLabelText('Trade finance interest');
    fireEvent.focus(interest);
    fireEvent.change(interest, { target: { value: '382.50' } });
    fireEvent.blur(interest);
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect(mutateAsync.mock.calls[0]![0]).toMatchObject({ tfDueDate: '2027-01-13', tfInterestSen: 38_250 });
    expect(mutateAsync.mock.calls[0]![0]).not.toHaveProperty('tfFeeSen');

    cleanup();
    mutateAsync.mockClear();
    draw('/scm/payment-vouchers/new?type=ap');
    fireEvent.focus(screen.getByLabelText(/Supplier \*/));
    fireEvent.mouseDown(screen.getByText('S001 · Foshan Chairs'));
    fireEvent.click(screen.getByLabelText('Pay 2990-PI-2609-001 in full'));
    fireEvent.click(screen.getByText('Save draft'));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled());
    expect('tfDueDate' in mutateAsync.mock.calls[0]![0]).toBe(false);
    expect('tfInterestSen' in mutateAsync.mock.calls[0]![0]).toBe(false);

    cleanup();
    draw('/scm/payment-vouchers/new?type=refund');
    expect(screen.getByText('New customer refund')).toBeTruthy();
    expect(screen.queryByLabelText('Trade finance due date')).toBeNull();
  });
});
