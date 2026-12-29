// The document a journal entry is filed under and the page it opens (owner 2026-12-29:
// 「点开看detail 要可以看到pi或pv reference， 然后可以点那个pi和pv打开看是什么」), as the
// backend's acc/journal-refs.ts names it. Lines that come with theirs carry it; a list that
// holds only the numbers asks here, once a figure is opened.

import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';

/** A document and what its page goes by (`id`): its row's id, an order's its number. */
export type JournalDocument = {
  kind: 'SI' | 'DI' | 'SO' | 'PI' | 'API' | 'PV' | 'NOTE' | 'SUPPLIER_NOTE' | 'RCT' | 'ODR' | 'ODB';
  id: string;
  number: string;
};
/** By entry number and by bill number; one that is nothing of the company's is not there. */
export type JournalRefs = {
  entries: Readonly<Record<string, { doc: string | null; document: JournalDocument | null } | undefined>>;
  bills: Readonly<Record<string, JournalDocument | undefined>>;
};
export const NO_REFS: JournalRefs = { entries: {}, bills: {} };

const JOURNAL_REFS_MAX = 300;

async function readRefs(asked: ReadonlyArray<readonly ['je' | 'bill', string]>): Promise<JournalRefs> {
  let refs = NO_REFS;
  for (let i = 0; i < asked.length; i += JOURNAL_REFS_MAX) {
    const batch = asked.slice(i, i + JOURNAL_REFS_MAX);
    const q = new URLSearchParams();
    for (const kind of ['je', 'bill'] as const) {
      const numbers = batch.filter(([k]) => k === kind).map(([, no]) => no);
      if (numbers.length > 0) q.set(kind, numbers.join(','));
    }
    const read = await authedFetch<JournalRefs>(`/accounting/gl/refs?${q.toString()}`);
    refs = { entries: { ...refs.entries, ...read.entries }, bills: { ...refs.bills, ...read.bills } };
  }
  return refs;
}

/** The documents of these entries and bills. Until they are read — and where they could not be, `failed` — the numbers
 *  print without a page to open. */
export function useJournalRefs(jeNos: readonly string[], billNos: readonly string[]): { refs: JournalRefs; failed: boolean } {
  const asked = [...new Set(jeNos)].sort().map((no) => ['je', no] as const);
  const bills = [...new Set(billNos)].sort().map((no) => ['bill', no] as const);
  const q = useQuery({
    queryKey: ['journal-refs', asked.map(([, no]) => no).join(), bills.map(([, no]) => no).join()],
    queryFn: () => readRefs([...asked, ...bills]),
    enabled: asked.length + bills.length > 0,
    staleTime: 5 * 60_000,
  });
  return { refs: q.data ?? NO_REFS, failed: q.isError };
}
