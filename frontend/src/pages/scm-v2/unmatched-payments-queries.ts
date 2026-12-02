// The lists behind "Payments not matched yet" (owner 2026-09-30: 我有没有一个表
// 是显示全部还没 match 的; 2026-11-10: the bank's money with no entry too). Every
// rule lives on the server (backend acc/unmatched-payments,
// acc/unmatched-bank-lines); this is transport only. The merchant report lines
// are Merchant Recon's own reports (settlement-queries).

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import { retryUnlessClientError } from '../../lib/retryPolicy';

/** Where an unmatched payment is stuck. */
export type UnmatchedState =
  | 'CARD_NOT_REPORTED'
  | 'CARD_TO_CONFIRM'
  | 'CARD_NO_MERCHANT'
  | 'TRANSFER_NOT_BOOKED'
  | 'TRANSFER_NOT_MATCHED'
  | 'TRANSFER_NO_STATEMENT'
  | 'CASH_NOT_MATCHED';

/** The merchant report a card payment's line is on (owner 2026-11-10). */
export type UnmatchedReport = {
  batchId: number;
  fileName: string | null;
  acquirerCode: string;
  waitingLines: number;
};

export type UnmatchedPayment = {
  source: 'SOPAY' | 'SIPAY';
  paymentId: string;
  docNo: string;
  customerName: string | null;
  salespersonName: string | null;
  collectedByName: string | null;
  paidOn: string;
  kind: 'card' | 'transfer' | 'cash';
  /** card: the bank it was keyed with (null = none, 未标); transfer: its sub-type; cash: null. */
  channel: string | null;
  amountSen: number;
  reference: string | null;
  ref: string | null;
  customer_so_no: string | null;
  ageDays: number;
  state: UnmatchedState;
  bankAccountCode: string | null;
  statementUpTo: string | null;
  jeNo?: string | null;
  report?: UnmatchedReport | null;
  /** The card terminal the report line claiming it names (owner 2026-11-27). */
  terminalId?: string | null;
};

export type UnmatchedPayments = { from: string; to: string; rows: UnmatchedPayment[] };

/** What an OPEN money-in bank line is, as Bank Recon decides it today. */
export type BankLineWhat = 'CARD' | 'QR' | 'TRANSFER';

export type UnmatchedBankLine = {
  lineId: number;
  statementId: number;
  accountCode: string;
  bankName: string | null;
  bookedOn: string;
  month: string;
  description: string;
  reference: string | null;
  amountSen: number;
  what: BankLineWhat;
  kind: string;
  acquirerCode: string | null;
  note: string | null;
  entryCount: number;
  entries: Array<{ jeNo: string; entryDate: string; doc: string | null; who: string | null; daysApart: number }>;
  ageDays: number;
};

export type UnmatchedBankLines = { from: string; to: string; rows: UnmatchedBankLine[] };

/** `enabled` false while the dates cannot make a window (From after To). */
export const useUnmatchedPayments = (from: string, to: string, enabled = true) => useQuery({
  queryKey: ['unmatched-payments', from, to],
  queryFn: () => authedFetch<UnmatchedPayments>(
    `/accounting/unmatched-payments?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  ),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
  retryDelay: 800,
});

/** The bank's money-in lines nothing in the books is matched to (owner 2026-11-10). */
export const useUnmatchedBankLines = (from: string, to: string, enabled = true) => useQuery({
  queryKey: ['unmatched-bank-lines', from, to],
  queryFn: () => authedFetch<UnmatchedBankLines>(
    `/accounting/unmatched-bank-lines?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  ),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
  retryDelay: 800,
});

/* ── Previous records (owner 2026-11-11: 我检查确定后，就直接说这个是之前record，
   我哪里都不会take-in) — a salesperson's payment record marked as the previous
   system's, shown on no list and offered to no merchant or bank line. The rule
   is the server's (backend acc/previous-payments). */

/** A payment, as the server names it. */
export type PaymentRef = { source: 'SOPAY' | 'SIPAY'; id: string };

/** One marked payment, as the Previous records list shows it. */
export type PreviousPayment = PaymentRef & {
  docNo: string | null;
  customer: string | null;
  paidOn: string;
  method: string;
  channel: string | null;
  amountSen: number;
  reference: string | null;
  markedBy: string | null;
  markedAt: string;
};

/** One the server would not mark, and why — its sentence is the screen's. */
export type PreviousRefusal = PaymentRef & { docNo: string | null; reason: 'not_found' | 'merchant_line' | 'in_the_books'; message: string };

export const usePreviousPayments = (enabled = true) => useQuery({
  queryKey: ['previous-payments'],
  queryFn: () => authedFetch<{ rows: PreviousPayment[] }>('/accounting/previous-payments'),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
  retryDelay: 800,
});

const refreshAfterMark = (qc: QueryClient) => {
  for (const key of ['previous-payments', 'unmatched-payments', 'settlement-watchlist']) void qc.invalidateQueries({ queryKey: [key] });
  void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('report-rp') });
};

export const useMarkPrevious = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payments: PaymentRef[]) => authedFetch<{ ok: boolean; marked: number; refused: PreviousRefusal[] }>(
      '/accounting/previous-payments', { method: 'POST', body: JSON.stringify({ payments }) },
    ),
    onSuccess: () => refreshAfterMark(qc),
  });
};

export const useUndoPrevious = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payments: PaymentRef[]) => authedFetch<{ ok: boolean; undone: number }>(
      '/accounting/previous-payments/undo', { method: 'POST', body: JSON.stringify({ payments }) },
    ),
    onSuccess: () => refreshAfterMark(qc),
  });
};

/* ── Money another company holds (owner 2026-11-30: 我到时要自动tally) — a
   customer's transfer into that company's bank or a swipe on its terminal,
   booked to the account kept for it until that company pays it back. The rules
   are the server's (backend acc/money-at-company). */

export type MoneyAtRow = PaymentRef & {
  docNo: string | null;
  customer: string | null;
  paidOn: string;
  method: string;
  channel: string | null;
  reference: string | null;
  kind: 'transfer' | 'card';
  grossSen: number;
  chargeSen: number;
  owedSen: number;
  chargeKnown: boolean;
  holder: string;
  accountCode: string;
  jeNo: string | null;
  markedBy: string | null;
  markedAt: string;
  paidBack: { pvNumber: string; on: string } | null;
};

/** A voucher line of a transfer back that paid none of the payments marked here. */
export type MoneyAtReturnLine = { pvNumber: string; lineNo: number; description: string | null; amountSen: number; on: string };

/** A company this one keeps an account for, and where that account stands (debit: that company owes this one). */
export type MoneyAtHolder = {
  companyId: number;
  code: string;
  name: string;
  accountCode: string;
  accountName: string | null;
  usable: boolean;
  balanceSen: number;
  openSen: number;
  unmatchedReturns: MoneyAtReturnLine[];
};

/** One the server would not mark or put back, and why — its sentence is the screen's. */
export type MoneyAtRefusal = PaymentRef & { docNo: string | null; message: string };

export const useMoneyAt = (enabled = true) => useQuery({
  queryKey: ['money-at-company'],
  queryFn: () => authedFetch<{ self: string; rows: MoneyAtRow[]; holders: MoneyAtHolder[] }>('/accounting/money-at-company'),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
  retryDelay: 800,
});

const refreshAfterMoneyAt = (qc: QueryClient) => {
  for (const key of ['money-at-company', 'unmatched-payments', 'unmatched-bank-lines', 'settlement-watchlist', 'bank-card-payments']) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
  void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('report-rp') });
};

export const useMarkMoneyAt = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { otherCompanyId: number; payments: PaymentRef[] }) => authedFetch<{
      ok: boolean; holder: string; accountCode: string; marked: Array<PaymentRef & { docNo: string | null; owedSen: number; chargeKnown: boolean }>; refused: MoneyAtRefusal[];
    }>('/accounting/money-at-company', { method: 'POST', body: JSON.stringify(v) }),
    onSuccess: () => refreshAfterMoneyAt(qc),
  });
};

export const useUndoMoneyAt = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payments: PaymentRef[]) => authedFetch<{ ok: boolean; undone: number; refused: MoneyAtRefusal[] }>(
      '/accounting/money-at-company/undo', { method: 'POST', body: JSON.stringify({ payments }) },
    ),
    onSuccess: () => refreshAfterMoneyAt(qc),
  });
};

/** Look again for the swipes of marked card payments whose charges are not known yet, and book what was kept. */
export const useFindMoneyAtCharges = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payments: PaymentRef[]) => authedFetch<{ ok: boolean; found: number; missing: MoneyAtRefusal[] }>(
      '/accounting/money-at-company/charges', { method: 'POST', body: JSON.stringify({ payments }) },
    ),
    onSuccess: () => refreshAfterMoneyAt(qc),
  });
};

/* ── Cash vouchers (owner 2026-11-30: 钱已经进银行为什还会再列表？ then 要，做这个功能) —
   a voucher that moved cash into a bank, told which cash payments it banked; they
   leave this list with nothing posted. The rule is the server's (backend
   acc/cash-voucher-links). */

export type VoucherPayment = PaymentRef & { docNo: string | null; amountSen: number };

export type CashVoucher = {
  jeNo: string;
  docNo: string;
  date: string;
  narration: string | null;
  bankAccountCode: string;
  bankedOn: string | null;
  cashSen: number;
  linkedSen: number;
  linked: VoucherPayment[];
  bankLineId: number | null;
  problem: string | null;
};

export const useCashVouchers = (enabled = true) => useQuery({
  queryKey: ['cash-vouchers'],
  queryFn: () => authedFetch<{ vouchers: CashVoucher[] }>('/accounting/cash-vouchers'),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
  retryDelay: 800,
});

const refreshAfterVoucher = (qc: QueryClient) => {
  for (const key of ['cash-vouchers', 'unmatched-payments', 'settlement-watchlist', 'bank-card-payments']) void qc.invalidateQueries({ queryKey: [key] });
  void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('report-rp') });
};

export const useLinkCashVoucher = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { jeNo: string; payments: PaymentRef[] }) => authedFetch<{ ok: boolean; linked: VoucherPayment[]; voucher: CashVoucher }>(
      '/accounting/cash-vouchers/link', { method: 'POST', body: JSON.stringify(v) },
    ),
    onSuccess: () => refreshAfterVoucher(qc),
  });
};

export const useUnlinkCashVoucher = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (jeNo: string) => authedFetch<{ ok: boolean; undone: number }>(
      '/accounting/cash-vouchers/unlink', { method: 'POST', body: JSON.stringify({ jeNo }) },
    ),
    onSuccess: () => refreshAfterVoucher(qc),
  });
};

/* ── Customer deposits (owner 2026-12-01: 我这边verify从定金转, then 用订金户口) — money a
   customer paid before the order, recorded on the deposit account; Finance says
   which order payment it paid. The rule is the server's (backend
   acc/customer-deposits). A deposit has the shape of a cash voucher. */

export const useCustomerDeposits = (enabled = true) => useQuery({
  queryKey: ['customer-deposits'],
  queryFn: () => authedFetch<{ account: string; deposits: CashVoucher[] }>('/accounting/customer-deposits'),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
  retryDelay: 800,
});

const refreshAfterDeposit = (qc: QueryClient) => {
  for (const key of ['customer-deposits', 'unmatched-payments', 'settlement-watchlist', 'bank-card-payments']) void qc.invalidateQueries({ queryKey: [key] });
  void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('report-rp') });
};

export const useTakeCustomerDeposit = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { jeNo: string; payments: PaymentRef[] }) => authedFetch<{ ok: boolean; used: VoucherPayment[]; deposit: CashVoucher }>(
      '/accounting/customer-deposits/use', { method: 'POST', body: JSON.stringify(v) },
    ),
    onSuccess: () => refreshAfterDeposit(qc),
  });
};

export const useUndoCustomerDeposit = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (jeNo: string) => authedFetch<{ ok: boolean; undone: number }>(
      '/accounting/customer-deposits/undo', { method: 'POST', body: JSON.stringify({ jeNo }) },
    ),
    onSuccess: () => refreshAfterDeposit(qc),
  });
};
