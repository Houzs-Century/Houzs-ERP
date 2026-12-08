import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';

/** Goods with a customer on a Consignment Note, held in the hidden ON LOAN warehouse (owner 2026-12-08). */
export type OnLoanRow = {
  noteId: string | null;
  noteNo: string | null;
  noteDate: string | null;
  debtorCode: string | null;
  debtorName: string | null;
  itemCode: string;
  variantKey: string;
  description: string | null;
  qtyOnLoan: number;
  since: string | null;
  soDocNos: string[];
  valueSen?: number;
};

/** Every unit on loan in this company, or one note's when `noteId` is given. */
export const useOnLoan = (noteId: string | null, enabled = true) => useQuery({
  queryKey: ['on-loan', noteId ?? 'all'],
  queryFn: () => authedFetch<{ enabled: boolean; rows: OnLoanRow[] }>(
    `/consignment-notes/on-loan${noteId ? `?noteId=${encodeURIComponent(noteId)}` : ''}`,
  ),
  enabled,
  staleTime: 30_000,
  retry: retryUnlessClientError,
});

/** Units on loan per Consignment Note id. */
export function onLoanByNote(rows: readonly OnLoanRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) if (r.noteId) m.set(r.noteId, (m.get(r.noteId) ?? 0) + r.qtyOnLoan);
  return m;
}
