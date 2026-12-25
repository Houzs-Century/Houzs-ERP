/* Deposit invoices (owner 2026-09-12; docs/bugs/0828): one per customer
   payment received before the order's final invoice, born off the payment
   hook when the company's switch is on. Finance's window: the list, one
   invoice with its payment, the switch (on/off + start day), the backlog
   button, cancel with a reason, post again. The server half is
   backend/src/scm/routes/deposit-invoices.ts. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import type { DepositInvoiceOrder } from './deposit-invoice-pdf';

export type DepositInvoiceStatus = 'ISSUED' | 'CANCELLED';

export type DepositInvoice = {
  id: string; company_id: number; di_number: string; payment_source: string; payment_id: string; so_doc_no: string;
  party_code: string | null; party_name: string | null; invoice_date: string; amount_sen: number; method: string | null;
  status: DepositInvoiceStatus; je_no: string | null; credit_note_id: string | null; credit_note_number?: string | null; cancel_reason: string | null;
  /** What a refund took off this invoice, note by note (docs/bugs/0860). */
  refunded_sen?: number;
  refund_notes?: Array<{ note_number: string; total_sen: number; status: string; note_date: string; pv_number: string | null }>;
  created_at: string; created_by: string | null; cancelled_at: string | null; cancelled_by: string | null;
};
export type DepositInvoicePayment = {
  id: string; paid_at: string | null; method: string | null; merchant_provider: string | null; online_type: string | null;
  amount_sen: number; is_deposit: boolean | null; collected_by: string | null;
};
export type DepositInvoiceSettings = { enabled: boolean; fromDate: string | null };

const KEY = 'deposit-invoices';
const invalidate = (qc: ReturnType<typeof useQueryClient>) => {
  void qc.invalidateQueries({ queryKey: [KEY] });
  void qc.invalidateQueries({ queryKey: ['journal-entries'] });
  void qc.invalidateQueries({ queryKey: ['gl-entries'] });
};

/** enabled: false when the reader may not see deposit invoices (Money in › Invoices' gates). */
export const useDepositInvoices = (status: DepositInvoiceStatus | 'ALL', so: string, enabled = true) => useQuery({
  queryKey: [KEY, status, so],
  enabled,
  queryFn: () => authedFetch<{ rows: DepositInvoice[] }>(`/deposit-invoices?status=${status === 'ALL' ? '' : status}&so=${encodeURIComponent(so)}`),
  staleTime: 15_000,
  retry: retryUnlessClientError,
});

export const useDepositInvoiceDetail = (id: string | null) => useQuery({
  queryKey: [KEY, 'detail', id],
  enabled: id != null,
  queryFn: () => authedFetch<{ invoice: DepositInvoice; payment: DepositInvoicePayment | null }>(`/deposit-invoices/${id}`),
  staleTime: 0,
  retry: retryUnlessClientError,
});

/** An invoice as it prints (owner 2026-10-06: the Sales Invoice's A4 layout) —
    the row plus the order behind it: address, phone, e-mail, the order's total
    and what had been received on it by this deposit. */
export type DepositInvoiceSheet = DepositInvoice & { order: DepositInvoiceOrder | null };

/** The sheets for these invoices, in the order asked — one, or a ticked batch. */
export const fetchDepositInvoiceSheets = async (ids: string[]): Promise<DepositInvoiceSheet[]> =>
  ids.length === 0 ? [] : (await authedFetch<{ sheets: DepositInvoiceSheet[] }>(`/deposit-invoices/sheets?ids=${ids.map(encodeURIComponent).join(',')}`)).sheets;

export const useDepositInvoiceSheet = (id: string | null) => useQuery({
  queryKey: [KEY, 'sheet', id],
  enabled: id != null,
  queryFn: async () => (await fetchDepositInvoiceSheets([id!])).at(0) ?? null,
  staleTime: 0,
  retry: retryUnlessClientError,
});

export const useDepositInvoiceSettings = (enabled = true) => useQuery({
  queryKey: [KEY, 'settings'],
  enabled,
  queryFn: () => authedFetch<{ settings: DepositInvoiceSettings; missingCount: number; deliveredUninvoicedCount: number }>('/deposit-invoices/settings'),
  staleTime: 0,
  retry: retryUnlessClientError,
});

export const useSaveDepositInvoiceSettings = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: DepositInvoiceSettings) =>
      authedFetch<{ ok: boolean; settings: DepositInvoiceSettings; missingCount: number | null }>('/deposit-invoices/settings', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => invalidate(qc),
  });
};

export const useIssueMissingDepositInvoices = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      authedFetch<{ ok: boolean; issued: string[]; skipped: Array<{ paymentId: string; why: string }> }>('/deposit-invoices/issue-missing', { method: 'POST', body: '{}' }),
    onSuccess: () => invalidate(qc),
  });
};

/** Why an order was not invoiced, in words; anything else is shown as the server says it. */
export const NOT_INVOICED_WHY: Record<string, string> = {
  delivery_price_differs_from_order: 'its deliveries and the order charge different amounts',
  left_to_person: 'it is cancelled, or an invoice of it is still a draft',
  invoice_drafted: 'an invoice of it is still a draft',
  invoice_cancelled: 'its invoice was cancelled',
  delivery_not_marked: 'a delivery of it is not marked delivered',
  before_books: 'delivered before the books start',
};

/** Invoice the orders that are delivered and not invoiced yet (docs/bugs/0832); `left` is what one press did not reach. */
export const useInvoiceDeliveredOrders = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      authedFetch<{ ok: boolean; invoiced: string[]; skipped: Array<{ docNo: string; why: string }>; left: number }>('/deposit-invoices/invoice-delivered', { method: 'POST', body: '{}' }),
    onSuccess: () => { invalidate(qc); void qc.invalidateQueries({ queryKey: ['sales-invoices'] }); },
  });
};

export const useCancelDepositInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      authedFetch<{ ok: boolean; status: string; contraJeNo: string | null }>(`/deposit-invoices/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) }),
    onSuccess: () => invalidate(qc),
  });
};

export const usePostDepositInvoice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => authedFetch<{ ok: boolean; jeNo: string; status: string }>(`/deposit-invoices/${id}/post`, { method: 'POST', body: '{}' }),
    onSuccess: () => invalidate(qc),
  });
};
