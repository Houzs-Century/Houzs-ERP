import { useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import type { InventoryReservation } from '../../vendor/scm/lib/inventory-queries';
import { lineStockSourceText, lineStockSources, stockGoesTo } from './mrp-stock-sources';
import styles from './Mrp.module.css';

type TipTarget = { itemCodes: readonly string[]; warehouseId: string | null; soDocNos: ReadonlySet<string> | null; soDocNo: string | null };

function StockTipBody({ itemCodes, warehouseId, soDocNos, soDocNo }: TipTarget) {
  const results = useQueries({
    queries: itemCodes.map((itemCode) => ({
      queryKey: ['inventory', 'reservations', { itemCode }],
      queryFn: ({ signal }: { signal: AbortSignal }) => authedFetch<{ reservations: InventoryReservation[] }>(
        `/inventory/reservations?${new URLSearchParams({ itemCode }).toString()}`, { signal },
      ).then((r) => r.reservations),
      staleTime: 30_000,
    })),
  });
  const failed = results.find((r) => r.isError);
  if (failed) return <span>Could not read where this stock is: {failed.error instanceof Error ? failed.error.message : 'read failed'}</span>;
  if (results.some((r) => r.isLoading)) return <span>Reading stock lots…</span>;
  const lots = results.flatMap((r) => r.data ?? []).filter((l) => !warehouseId || l.warehouse_id === warehouseId);
  if (soDocNo) {
    const sources = lineStockSources(lots, soDocNo);
    return sources.length === 0
      ? <span>No lot is given to {soDocNo} in the current stock split.</span>
      : <ul>{sources.map((s) => <li key={lineStockSourceText(s)}>{lineStockSourceText(s)}</li>)}</ul>;
  }
  const rows = stockGoesTo(lots, soDocNos);
  return rows.length === 0
    ? <span>No order here takes these units in the current stock split.</span>
    : <ul>{rows.map((r) => <li key={`${r.soDocNo}|${r.warehouse}`}>{r.soDocNo} · {r.qty} · {r.warehouse}</li>)}</ul>;
}

/** What the stock chip or Stock number is made of, read on hover, focus or tap from the MRP queue's lot split (/inventory/reservations). */
export function MrpStockSourceTip({ itemCodes, warehouseId, soDocNos, soDocNo, label, children }: TipTarget & { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const shown = open || pinned;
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
      {shown ? (
        <span role="tooltip" className={styles.stockTip}>
          <StockTipBody itemCodes={itemCodes} warehouseId={warehouseId} soDocNos={soDocNos} soDocNo={soDocNo} />
        </span>
      ) : null}
    </span>
  );
}
