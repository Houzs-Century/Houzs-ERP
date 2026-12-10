import { useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import type { InventoryReservation } from '../../vendor/scm/lib/inventory-queries';
import { lineStockSourceText, lineStockSources, stockGoesTo } from './mrp-stock-sources';
import styles from './Mrp.module.css';

function useLotsOf(itemCodes: readonly string[], enabled: boolean) {
  return useQueries({
    queries: itemCodes.map((itemCode) => ({
      queryKey: ['inventory', 'reservations', { itemCode }],
      queryFn: ({ signal }: { signal: AbortSignal }) => authedFetch<{ reservations: InventoryReservation[] }>(
        `/inventory/reservations?${new URLSearchParams({ itemCode }).toString()}`, { signal },
      ).then((r) => r.reservations),
      staleTime: 30_000,
      enabled,
    })),
  });
}

/** What the stock chip or Stock number is made of, read on hover, focus or tap from the MRP queue's lot split (/inventory/reservations). */
export function MrpStockSourceTip({ itemCodes, warehouseId, soDocNos, soDocNo, label, children }: {
  itemCodes: readonly string[];
  warehouseId: string | null;
  soDocNos: ReadonlySet<string> | null;
  soDocNo: string | null;
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const results = useLotsOf(itemCodes, open || pinned);
  const shown = open || pinned;
  const loading = results.some((r) => r.isLoading);
  const failed = results.find((r) => r.isError);
  const lots = results.flatMap((r) => r.data ?? []).filter((l) => !warehouseId || l.warehouse_id === warehouseId);
  let body: ReactNode;
  if (failed) body = <span>Could not read where this stock is: {failed.error instanceof Error ? failed.error.message : 'read failed'}</span>;
  else if (loading) body = <span>Reading stock lots…</span>;
  else if (soDocNo) {
    const sources = lineStockSources(lots, soDocNo);
    body = sources.length === 0
      ? <span>No lot is given to {soDocNo} in the current stock split.</span>
      : <ul>{sources.map((s) => <li key={lineStockSourceText(s)}>{lineStockSourceText(s)}</li>)}</ul>;
  } else {
    const rows = stockGoesTo(lots, soDocNos);
    body = rows.length === 0
      ? <span>No order here takes these units in the current stock split.</span>
      : <ul>{rows.map((r) => <li key={`${r.soDocNo}|${r.warehouse}`}>{r.soDocNo} · {r.qty} · {r.warehouse}</li>)}</ul>;
  }
  return (
    <span className={styles.stockTipWrap} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className={styles.stockTipButton}
        aria-label={label}
        aria-expanded={shown}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(event) => { event.stopPropagation(); setPinned((p) => !p); }}
      >
        {children}
      </button>
      {shown ? <span role="tooltip" className={styles.stockTip}>{body}</span> : null}
    </span>
  );
}
