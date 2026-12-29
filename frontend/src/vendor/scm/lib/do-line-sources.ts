import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { companyHeaderFor } from '../../../lib/activeCompany';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import type { CoverageState } from '../../../components/coverage-state';
import type { SourceChain } from '../../../lib/sourceChain';

export type DoLineSources = {
  source_pos: string[];
  source_adj: boolean;
  racks: string[];
  rack_suggested: boolean;
  source_chains: SourceChain[];
  source_state: 'locked' | 'worked_out' | null;
};

/** A delivery order without the Source PO and Rack only the MRP run can tell; the answer then says `sources_pending`. */
export const doDetailPath = (id: string): string => `/delivery-orders-mfg/${encodeURIComponent(id)}?sources=later`;

type SourcesAnswer = { sources: Array<{ id: string } & DoLineSources> };

const readSources = (id: string, companyCode: string | null, signal: AbortSignal | null): Promise<SourcesAnswer> =>
  authedFetch<SourcesAnswer>(`/delivery-orders-mfg/${encodeURIComponent(id)}/sources`, { signal, headers: companyHeaderFor(companyCode) });

/**
 * The lines for the paper, with the Source PO and Rack as they are now. The
 * warehouse picks from these two columns, so a read that fails, or an order
 * whose lines changed, throws instead of printing them blank.
 */
export async function doLinesForPrint<T extends { id?: string }>(id: string, companyCode: string | null, lines: T[]): Promise<T[]> {
  const byId = new Map((await readSources(id, companyCode, null)).sources.map((s) => [s.id, s]));
  return lines.map((l) => {
    const found = l.id ? byId.get(l.id) : undefined;
    if (!found) throw new Error('This delivery order has changed. Refresh the page and print again.');
    return { ...l, ...found };
  });
}

type DetailRead = { data: unknown; dataUpdatedAt: number; isFetching: boolean };

/**
 * The lines of an open delivery order with their Source PO and Rack. Every read
 * of the order asks for them again, and until they arrive `state` is not
 * `ready`, so an earlier answer is never shown. The PO raised for the SO line is
 * held back too: it may be named only once the goods are known to have no source.
 */
export function useDoLinesWithSources<T extends { id?: string }>(
  id: string | null,
  companyCode: string | null,
  detail: DetailRead,
  lines: T[],
): { lines: T[]; state: CoverageState; retry: () => void } {
  const pending = (detail.data as { sources_pending?: boolean } | undefined)?.sources_pending === true;
  const q = useQuery({
    queryKey: ['mfg-delivery-order-sources', id, companyCode ?? '', detail.dataUpdatedAt],
    queryFn: ({ signal }) => readSources(id ?? '', companyCode, signal),
    enabled: Boolean(id) && pending && !detail.isFetching,
    staleTime: Infinity,
    gcTime: 0,
    retry: retryUnlessClientError,
    retryDelay: 800,
  });
  const { data, refetch } = q;
  const state: CoverageState = !pending ? 'ready'
    : detail.isFetching || q.isFetching ? 'loading'
      : q.isError ? 'unavailable'
        : data ? 'ready' : 'loading';
  const merged = useMemo(() => {
    if (!pending) return lines;
    if (state !== 'ready' || !data) return lines.map((l) => ({ ...l, so_po_numbers: [] }));
    const byId = new Map(data.sources.map((s) => [s.id, s]));
    return lines.map((l) => ({ ...l, ...(l.id ? byId.get(l.id) : undefined) }));
  }, [pending, state, data, lines]);
  return { lines: merged, state, retry: () => void refetch() };
}
