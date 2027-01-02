import { useCallback, useMemo, useRef, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { retryUnlessClientError } from '../../../lib/retryPolicy';
import {
  combineListMrpMeta, withListMrpRefresh, type ListMrpMeta, type ListMrpStatus,
} from '../../../lib/listMrpStatus';

export type ListMrpSource = { queryKeyPrefix: string; urlPrefix: string; chunkSize: number };

/** Where the Sales Order lists (computer and phone) read their stock figures. */
export const SO_LIST_MRP: ListMrpSource = {
  queryKeyPrefix: 'mfg-sales-orders-list-mrp-enrichment',
  urlPrefix: '/mfg-sales-orders/list-mrp-enrichment?docNos=',
  chunkSize: 100,
};

/** One request per chunk of documents. A head start and the list ask with this, so they share the request. */
export function listMrpChunkQueries<E>(source: ListMrpSource, ids: readonly string[], refresh: () => boolean) {
  const uniq = [...new Set(ids.filter(Boolean))].sort();
  const chunks: string[] = [];
  for (let i = 0; i < uniq.length; i += source.chunkSize) chunks.push(uniq.slice(i, i + source.chunkSize).join(','));
  return chunks.map((chunk) => ({
    queryKey: [source.queryKeyPrefix, chunk],
    queryFn: ({ signal }: { signal?: AbortSignal }) =>
      authedFetch<{ enrichment: Record<string, E>; mrp?: ListMrpMeta }>(
        withListMrpRefresh(`${source.urlPrefix}${encodeURIComponent(chunk)}`, refresh()),
        { signal },
      ),
    staleTime: 30_000,
    retry: retryUnlessClientError,
    retryDelay: 800,
  }));
}

export function useListMrpEnrichmentChunks<E>(opts: ListMrpSource & {
  ids: string[];
  enabled: boolean;
}): { byId: Map<string, E>; isFetching: boolean; mrp: ListMrpStatus } {
  const { ids, enabled, queryKeyPrefix, urlPrefix, chunkSize } = opts;
  const refreshRef = useRef(false);
  const queries = useMemo(
    () => listMrpChunkQueries<E>({ queryKeyPrefix, urlPrefix, chunkSize }, ids, () => refreshRef.current),
    [ids, queryKeyPrefix, urlPrefix, chunkSize],
  );
  const results = useQueries({ queries: queries.map((query) => ({ ...query, enabled })) });

  const sig = results.map((r) => r.dataUpdatedAt).join('|');
  const isFetching = results.some((r) => r.isFetching);
  const { byId, meta } = useMemo(() => {
    const map = new Map<string, E>();
    for (const r of results) {
      const e = r.data?.enrichment;
      if (e) for (const [k, v] of Object.entries(e)) map.set(k, v);
    }
    return { byId: map, meta: combineListMrpMeta(results.map((r) => r.data?.mrp)) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `results` is read through its `sig` (per-chunk dataUpdatedAt); depending on the array itself would rebuild every render.
  }, [sig]);

  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(() => {
    if (refreshRef.current) return;
    refreshRef.current = true;
    setRefreshing(true);
    void qc.refetchQueries({ queryKey: [queryKeyPrefix], type: 'active' }).finally(() => {
      refreshRef.current = false;
      setRefreshing(false);
    });
  }, [qc, queryKeyPrefix]);

  const mrp = useMemo(() => ({ meta, refresh, refreshing }), [meta, refresh, refreshing]);
  return { byId, isFetching, mrp };
}
