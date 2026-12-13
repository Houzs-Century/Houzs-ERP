import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { writeFailedAs } from './mutation-error';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

/** A Consignment Note / Order line lent to a customer for a Sales Order line (owner 2026-12-07). */
export type LoanerLink = {
  kind: 'cn' | 'co';
  docId: string;
  docNo: string;
  docStatus: string | null;
  lineId: string;
  itemCode: string;
  description: string | null;
  qty: number;
  soItemId: string;
  soDocNo: string | null;
  soItemCode: string | null;
};

export type LoanerDocLine = {
  lineId: string;
  itemCode: string;
  description: string | null;
  qty: number;
  soItemId: string | null;
  soDocNo: string | null;
  soItemCode: string | null;
};

export type SoLineCandidate = {
  soItemId: string;
  soDocNo: string;
  itemCode: string;
  description: string | null;
  qty: number;
  debtorName: string | null;
};

export type LoanerDocKind = 'cn' | 'co';

const base = (kind: LoanerDocKind) => (kind === 'cn' ? '/consignment-notes' : '/consignment-orders');

/** The CN / CO lines on loan for this Sales Order. */
export const useSoLoaners = (docNo: string | null) => useQuery({
  queryKey: ['loaner', 'so', docNo],
  queryFn: () => authedFetch<{ links: LoanerLink[] }>(`/mfg-sales-orders/${encodeURIComponent(docNo ?? '')}/loaners`),
  enabled: Boolean(docNo),
  staleTime: 60_000,
  retry: false,
});

/** Every line of a CN / CO with the SO line it serves. */
export const useLoanerDocLines = (kind: LoanerDocKind, id: string | null) => useQuery({
  queryKey: ['loaner', kind, id],
  queryFn: () => authedFetch<{ lines: LoanerDocLine[] }>(`${base(kind)}/${encodeURIComponent(id ?? '')}/so-links`),
  enabled: Boolean(id),
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

export const useSoLineCandidates = (kind: LoanerDocKind, q: string, itemCode: string | null, enabled: boolean) => useQuery({
  queryKey: ['loaner', 'candidates', kind, q, itemCode],
  queryFn: () => authedFetch<{ candidates: SoLineCandidate[] }>(
    `${base(kind)}/so-line-candidates?${new URLSearchParams({ q, ...(itemCode ? { itemCode } : {}) }).toString()}`,
  ),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

/** Link (or unlink with null) one CN / CO line to the SO line it serves. */
export const useSetLoanerLink = (kind: LoanerDocKind, docId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ lineId, soItemId }: { lineId: string; soItemId: string | null }) => authedFetch<{ lines: LoanerDocLine[] }>(
      `${base(kind)}/${encodeURIComponent(docId)}/items/${lineId}/so-link`, { method: 'PUT', body: JSON.stringify({ soItemId }) },
    ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['loaner'] });
      void qc.invalidateQueries({ queryKey: ['document-flow'] });
    },
    onError: writeFailedAs('Sales Order link not saved'),
  });
};
