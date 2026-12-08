// ----------------------------------------------------------------------------
// so-money-queries — the money on a Sales Order (cancelled, or live since
// 2026-09-16: a live order keeps its deposit fraction and may move the rest)
// and its two exits (owner 2026-09-15; docs/bugs/0927, the backend;
// docs/bugs/0931, these screens): the panel's read, the refund request, the
// orders a new order may draw on, Finance's list — and the one vocabulary a CONVERTED
// payment row speaks on the desktop: the method label the select shows, the
// URL parameter the cancelled order's Convert button hands the New SO page,
// and the draft rows that parameter seeds.
// ----------------------------------------------------------------------------

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { useDebouncedValue } from './hooks';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

export type MoneyPayment = {
  id: string; paidOn: string; method: string; provider: string | null; amountSen: number;
  booked: boolean;
  /** Brought over from AutoCount — the order's money all the same (owner 2026-10-05). Optional for the minute a newer screen reads an older server. */
  imported?: boolean;
  collectedBy: string | null; convertedFrom: string | null;
};
export type MoneyRefund = { id: string; pvNumber: string; status: string; voucherDate: string; totalSen: number };
/** A refund asked of Finance as a payment request (owner 2026-10-14; server:
    lib/refund-request.ts). WAITING holds its money — first for its one approval
    (owner 2026-11-27), then, once approvedBy names who signed, for Finance;
    ANSWERED — a refund voucher answers it (pvNumber); RETURNED — refused, with
    why (financeNote). approvedBy is optional for the minute a newer screen reads an older server. */
export type MoneyRefundRequest = {
  id: string; requestNo: string; amountSen: number;
  state: 'WAITING' | 'ANSWERED' | 'RETURNED' | 'WITHDRAWN';
  reason: string; financeNote: string | null; requestedBy: string | null; requestedOn: string; pvNumber: string | null;
  approvedBy?: string | null; approvedOn?: string | null;
};
export type MoneyConversion = { paymentId: string; toDocNo: string; amountSen: number; paidOn: string; convertedOn: string };
export type OrderMoney = {
  docNo: string;
  status: string | null;
  cancelled: boolean;
  customer: { name: string | null; phone: string | null; customerId: string | null; debtorCode: string | null };
  payments: MoneyPayment[];
  bookedSen: number;
  importedSen?: number;
  refunds: MoneyRefund[];
  refundedSen: number;
  refundRequests?: MoneyRefundRequest[];
  requestedSen?: number;
  conversions: MoneyConversion[];
  convertedSen: number;
  remainingSen: number;
  totalSen: number;
  keepFraction: number;
  keepSen: number;
  movableSen: number;
  open: boolean;
  reason: string | null;
};
export type ConvertSource = {
  docNo: string; customer: string | null; status: string | null; cancelledOn: string | null;
  remainingSen: number; bookedSen: number;
  movableSen: number; keepSen: number;
};

export const ORDER_MONEY_KEY = (docNo: string) => ['so-money', docNo] as const;

/** The panel's read: what the order collected, what left, what is left, and
    this customer's other cancelled orders with money. */
export const useOrderMoney = (docNo: string | null | undefined) => useQuery({
  queryKey: ORDER_MONEY_KEY(docNo ?? ''),
  queryFn: () => authedFetch<{ money: OrderMoney; others: ConvertSource[] }>(`/mfg-sales-orders/${encodeURIComponent(docNo ?? '')}/money`),
  enabled: Boolean(docNo),
  staleTime: 15_000,
  retry: retryUnlessClientError,
});

/** The orders THIS order may draw on (its customer's, plus any named outright). */
export const useConvertSources = (docNo: string | null | undefined, also: string[] = []) => useQuery({
  queryKey: ['so-convert-sources', docNo ?? '', also.join(',')],
  queryFn: () => authedFetch<{ sources: ConvertSource[] }>(`/mfg-sales-orders/${encodeURIComponent(docNo ?? '')}/convert-sources${also.length ? `?also=${encodeURIComponent(also.join(','))}` : ''}`),
  enabled: Boolean(docNo),
  staleTime: 15_000,
  retry: retryUnlessClientError,
});

/** Every order of any status still holding money it may refund or move —
    the Sales Orders list's bar, the New SO page; narrowed to one customer's
    by phone when a phone is given (a page with no order yet). */
export const useOrdersWithMoney = (phone?: string | null, enabled = true) => useQuery({
  queryKey: ['so-with-money', phone ?? ''],
  queryFn: () => authedFetch<{ orders: ConvertSource[]; totalRemainingSen: number }>(`/mfg-sales-orders/with-money${phone ? `?phone=${encodeURIComponent(phone)}` : ''}`),
  enabled,
  staleTime: 15_000,
  retry: retryUnlessClientError,
});

/** Finance's list — every CANCELLED order still holding money (its money has
    to go somewhere). */
export const useCancelledWithMoney = (phone?: string | null, enabled = true) => useQuery({
  queryKey: ['so-cancelled-with-money', phone ?? ''],
  queryFn: () => authedFetch<{ orders: ConvertSource[]; totalRemainingSen: number }>(`/mfg-sales-orders/cancelled-with-money${phone ? `?phone=${encodeURIComponent(phone)}` : ''}`),
  enabled,
  staleTime: 15_000,
  retry: retryUnlessClientError,
});

/** What the Refund button sends (owner 2026-10-14): the amount, the reason and
    the customer's bank — all required; the server raises a payment request. */
export type RefundAsk = { amountSen: number; reason: string; bankName: string; bankAccountNo: string; bankAccountName: string };
export type RefundAskBank = Omit<RefundAsk, 'amountSen' | 'reason'>;
export const EMPTY_BANK: RefundAskBank = { bankName: '', bankAccountNo: '', bankAccountName: '' };
/** The fields still empty — none means the ask may go. */
export const refundAskGaps = (a: Pick<RefundAsk, 'reason'> & RefundAskBank): string[] => [
  !a.reason.trim() ? 'the reason' : null,
  !a.bankName.trim() ? "the customer's bank" : null,
  !a.bankAccountNo.trim() ? 'the account number' : null,
  !a.bankAccountName.trim() ? 'the name on the account' : null,
].filter((x): x is string => x != null);
const trimAsk = (a: RefundAsk): RefundAsk => ({
  amountSen: a.amountSen, reason: a.reason.trim(), bankName: a.bankName.trim(), bankAccountNo: a.bankAccountNo.trim(), bankAccountName: a.bankAccountName.trim(),
});
type Raised = { id: string; requestNo: string };

const afterRefundAsked = (qc: ReturnType<typeof useQueryClient>, docNos: string[]) => {
  for (const d of docNos) void qc.invalidateQueries({ queryKey: ORDER_MONEY_KEY(d) });
  void qc.invalidateQueries({ queryKey: ['pv-refund-source'] });
  void qc.invalidateQueries({ queryKey: ['so-cancelled-with-money'] });
  void qc.invalidateQueries({ queryKey: ['so-with-money'] });
  void qc.invalidateQueries({ queryKey: ['payment-requests'] });
};

/** One refund request for each of several orders (the SO list's bar). */
export const useRequestRefunds = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (asks: Array<RefundAsk & { docNo: string }>) => {
      const out: Array<{ docNo: string; requestNo?: string; error?: string }> = [];
      for (const { docNo, ...a } of asks) {
        try {
          const r = await authedFetch<Raised>(`/mfg-sales-orders/${encodeURIComponent(docNo)}/money/refund`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(trimAsk(a)),
          });
          out.push({ docNo, requestNo: r.requestNo });
        } catch (e) {
          out.push({ docNo, error: e instanceof Error ? e.message : String(e) });
        }
      }
      return out;
    },
    onSuccess: (out) => afterRefundAsked(qc, out.map((o) => o.docNo)),
  });
};

/** A cancelled order named by number, as a source to take money from — or
    why it cannot be one. */
export const readConvertSource = async (docNo: string): Promise<{ ok: true; source: ConvertSource } | { ok: false; reason: string }> => {
  const clean = docNo.trim();
  if (!clean) return { ok: false, reason: 'Type the order number.' };
  try {
    const r = await authedFetch<{ money: OrderMoney }>(`/mfg-sales-orders/${encodeURIComponent(clean)}/money`);
    const m = r.money;
    if (m.remainingSen <= 0) return { ok: false, reason: m.reason ?? `${m.docNo} has no money left on it.` };
    if (m.movableSen <= 0) return { ok: false, reason: `${m.docNo} keeps ${fmtRmPlain(m.keepSen)} (${Math.round(m.keepFraction * 100)}% of ${fmtRmPlain(m.totalSen)}) while it stands — nothing can move.` };
    return { ok: true, source: { docNo: m.docNo, customer: m.customer.name, status: m.status, cancelledOn: null, remainingSen: m.remainingSen, bookedSen: m.bookedSen, movableSen: m.movableSen, keepSen: m.keepSen } };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
};

/** The Refund button: a payment request for Finance (owner 2026-10-14) — the
    caller's own; Finance answers it with the refund voucher or returns it. */
export const useRequestRefund = (docNo: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: RefundAsk) =>
      authedFetch<Raised>(`/mfg-sales-orders/${encodeURIComponent(docNo)}/money/refund`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(trimAsk(p)),
      }),
    onSuccess: () => afterRefundAsked(qc, [docNo]),
  });
};


/** A picker that lists the customer's own orders takes another order by
    number — any customer's (owner 2026-09-16: 可能多张、不同顾客). The listed
    rows come first; an order named here joins them once the server says it
    has money to give. One home for the panel's picker, the payment row's
    select and the phone's field. */
export function useAddedConvertSources(listed: ConvertSource[]) {
  const [added, setAdded] = useState<ConvertSource[]>([]);
  const [more, setMore] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sources = useMemo(() => [...listed, ...added.filter((a) => !listed.some((l) => l.docNo === a.docNo))], [listed, added]);
  const add = async (): Promise<ConvertSource | null> => {
    setBusy(true);
    const r = await readConvertSource(more);
    setBusy(false);
    if (!r.ok) { setNote(r.reason); return null; }
    if (sources.some((x) => x.docNo === r.source.docNo)) { setNote(`${r.source.docNo} is already in the list.`); return null; }
    setAdded((a) => [...a, r.source]);
    setMore(''); setNote(null);
    return r.source;
  };
  const pick = (src: ConvertSource): ConvertSource => {
    const known = sources.find((x) => x.docNo === src.docNo);
    if (!known) setAdded((a) => [...a, src]);
    setMore(''); setNote(null);
    return known ?? src;
  };
  return { sources, more, setMore, note, busy, add, pick };
}
/** What one "Another order" box holds: its text, the orders added, the two ways in (a typed number, a type-ahead pick). */
export type AddedConvertSources = ReturnType<typeof useAddedConvertSources>;

/** Shorter text searches nothing: a single character matches most of the book. */
export const CONVERT_SEARCH_MIN = 2;

/** The type-ahead under every "Another order" box (owner 2026-12-08: 打的时候调出来选):
    the company's orders whose number, customer or phone holds the typed text
    and that still have money to move, asked once typing pauses. `settled` is
    the text the hits answer — the hits of the last answer stay up while the next is asked. */
export function useConvertSearch(text: string): { hits: ConvertSource[]; settled: string | null; failed: string | null } {
  const term = useDebouncedValue(text.trim(), 250);
  const [answer, setAnswer] = useState<{ term: string; hits: ConvertSource[]; failed: string | null } | null>(null);
  useEffect(() => {
    if (term.length < CONVERT_SEARCH_MIN) { setAnswer(null); return; }
    let current = true;
    authedFetch<{ sources: ConvertSource[] }>(`/mfg-sales-orders/convert-search?q=${encodeURIComponent(term)}`)
      .then((r) => { if (current) setAnswer({ term, hits: r.sources, failed: null }); })
      .catch((e: unknown) => { if (current) setAnswer({ term, hits: [], failed: e instanceof Error ? e.message : String(e) }); });
    return () => { current = false; };
  }, [term]);
  return { hits: answer?.hits ?? [], settled: answer?.term ?? null, failed: answer?.failed ?? null };
}

export const fmtRmPlain = (sen: number): string => `RM ${(sen / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The method label the select shows for money moved from another order —
    not a maintenance row (it is not a way money arrives), a label of its own. */
export const CONVERT_LABEL = 'Convert from another SO';
/** The ledger code the row is stored under (acc/payments.ts CONVERTED_METHOD). */
export const CONVERTED_METHOD = 'converted';

export type ConvertPick = { docNo: string; amountSen: number };

/** `?convert=SO-a:40000,SO-b:30000` — what the cancelled order's Convert
    button hands the New SO page: one pick per cancelled order, in sen. */
export const convertParamOf = (picks: ConvertPick[]): string =>
  picks.filter((p) => p.docNo && p.amountSen > 0).map((p) => `${p.docNo}:${p.amountSen}`).join(',');

export const convertPicksFrom = (param: string | null | undefined): ConvertPick[] =>
  String(param ?? '').split(',').map((s) => s.trim()).filter(Boolean).flatMap((s) => {
    const at = s.lastIndexOf(':');
    if (at <= 0) return [];
    const docNo = s.slice(0, at);
    const amountSen = Number(s.slice(at + 1));
    return Number.isInteger(amountSen) && amountSen > 0 ? [{ docNo, amountSen }] : [];
  });

/** Where the New SO page opens with the money already on it: the cancelled
    order's customer and lines copied (`copyFrom`), one converted row per pick. */
export const newOrderWithMoneyHref = (copyFrom: string, picks: ConvertPick[]): string =>
  `/scm/sales-orders/new?copyFrom=${encodeURIComponent(copyFrom)}&convert=${encodeURIComponent(convertParamOf(picks))}`;
