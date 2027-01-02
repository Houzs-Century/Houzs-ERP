
import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowDownLeft, ArrowUpRight, ChevronDown, ChevronRight, Search,
} from 'lucide-react';
import {
  useInventoryMovements,
  useInventoryLots,
  useInventoryProductBreakdown,
  useWarehouses,
  buildStockBreakdown,
  type InventoryMovement,
  type InventoryLot,
} from '../../vendor/scm/lib/inventory-queries';
import { signedQty, withRunningBalance } from '../../vendor/scm/lib/running-balance';
import { stockAdjustmentHref } from '../../vendor/scm/lib/stock-adjustment-link';
import { adjustmentReasonLabel, fmtSen, fmtDate, fmtDateTime, fmtQty } from '@2990s/shared';
import { DataTable, type Column } from '../../components/DataTable';
import { DateField } from '../../vendor/scm/components/DateField';
import {
  EMPTY_MOVEMENT_FILTER,
  filterMovements,
  isMovementFilterActive,
  type MovementFilter,
  type MovementType,
} from './stockMovementFilter';
import { PageHeader } from '../../components/Layout';
import { StatCard } from '../../components/StatCard';
import styles from './Inventory.module.css';
import chrome from './SalesOrderDetail.module.css';

const ICON = { size: 16, strokeWidth: 1.75 } as const;

const MOVEMENT_TYPE_OPTIONS: readonly MovementType[] = ['IN', 'OUT', 'ADJUSTMENT'];

const fmtRm = (sen: number | null | undefined): string => fmtSen(sen);

const stateOf = (q: { data: unknown; isLoading: boolean; refetch: () => unknown }) => ({
  pending: !q.data && q.isLoading,
  failed: !q.data && !q.isLoading,
  onRetry: () => void q.refetch(),
});
const NOT_LOADED = 'Failed to load';

const docHrefFor = (m: InventoryMovement): string | null => {
  switch (m.source_doc_type) {
    case 'GRN':              return m.source_doc_id ? `/scm/grns/${m.source_doc_id}` : null;
    case 'DO':               return m.source_doc_id ? `/mfg-delivery-orders/${m.source_doc_id}` : null;
    case 'DR':               return m.source_doc_id ? `/delivery-returns/${m.source_doc_id}` : null;
    case 'PURCHASE_RETURN':  return m.source_doc_id ? `/scm/purchase-returns/${m.source_doc_id}` : null;
    case 'STOCK_TRANSFER':   return m.source_doc_id ? `/scm/stock-transfers/${m.source_doc_id}` : null;
    case 'STOCK_TAKE':       return m.source_doc_id ? `/scm/stock-takes/${m.source_doc_id}` : null;
    case 'ADJUSTMENT':       return stockAdjustmentHref(m);
    case 'DS_VALUE':         return m.source_doc_no ? `/scm/ds/${encodeURIComponent(m.source_doc_no)}` : null;
    default:                 return null;
  }
};

export const StockCard = () => {
  const { itemCode = '' } = useParams<{ itemCode: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const warehouseId = searchParams.get('warehouseId') || undefined;
  const [includeClosed, setIncludeClosed] = useState(false);
  const [lotsOpen, setLotsOpen] = useState(true);

  const warehousesQ = useWarehouses();
  const breakdownQ = useInventoryProductBreakdown(itemCode || null);
  const movementsQ = useInventoryMovements({
    itemCode: itemCode || undefined,
    warehouseId,
  });
  const lotsQ = useInventoryLots(itemCode || null, {
    warehouseId,
    includeClosed,
  });

  const stock = stateOf(breakdownQ);
  const moves = stateOf(movementsQ);
  const lotsRead = stateOf(lotsQ);

  const warehouses = warehousesQ.data ?? [];
  const breakdownAll = (breakdownQ.data?.balances ?? []).filter((b) => b.item_code === itemCode);
  const breakdown = warehouseId
    ? breakdownAll.filter((b) => b.warehouse_id === warehouseId)
    : breakdownAll;

  const movementsDesc = useMemo(() => movementsQ.data ?? [], [movementsQ.data]);
  const balances = breakdownQ.data?.balances;
  const movementsWithBalance = useMemo(
    () => withRunningBalance(movementsDesc, balances, itemCode, warehouseId ?? null),
    [movementsDesc, balances, itemCode, warehouseId],
  );

  const lots: InventoryLot[] = lotsQ.data ?? [];

  type MovementRow = InventoryMovement & { runningBalance: number | null };
  // SHORT code-name only ("KL WAREHOUSE") — the ONE canonical warehouse label
  // (owner 2026-07-24). Not a code+name concat, not the long `name`.
  const whName = useMemo(() => {
    const byId = new Map(warehouses.map((w) => [w.id, w.code]));
    return (id: string) => byId.get(id) ?? '—';
  }, [warehouses]);
  const movementColumns = useMemo<Column<MovementRow>[]>(() => {
    return [
      {
        key: 'date',
        label: 'Date',
        width: '130px',
        getValue: (m) => m.created_at ?? '',
        render: (m) => <span className={styles.numCellZero}>{fmtDateTime(m.created_at)}</span>,
      },
      {
        key: 'type',
        label: 'Type',
        width: '110px',
        getValue: (m) => m.movement_type,
        render: (m) => (
          <span className={`${styles.movementPill} ${
            m.movement_type === 'IN' ? styles.movementIn
            : m.movement_type === 'OUT' ? styles.movementOut
            : styles.movementAdj
          }`}>
            {m.movement_type === 'IN' && (
              <ArrowDownLeft size={11} strokeWidth={2} style={{ marginRight: 4 }} />
            )}
            {m.movement_type === 'OUT' && (
              <ArrowUpRight size={11} strokeWidth={2} style={{ marginRight: 4 }} />
            )}
            {m.movement_type}
          </span>
        ),
      },
      {
        key: 'sourceDoc',
        label: 'Source Doc',
        width: '130px',
        getValue: (m) => m.source_doc_no ?? '',
        render: (m) => {
          const href = docHrefFor(m);
          return m.source_doc_no ? (
            href ? (
              <Link to={href} className={styles.docLink}>{m.source_doc_no}</Link>
            ) : (
              <span className={styles.docLink}>{m.source_doc_no}</span>
            )
          ) : (
            <span className={styles.numCellZero}>—</span>
          );
        },
      },
      {
        key: 'warehouse',
        label: 'Warehouse',
        width: '150px',
        getValue: (m) => whName(m.warehouse_id),
        render: (m) => whName(m.warehouse_id),
      },
      {
        key: 'qty',
        label: 'Qty',
        width: '90px',
        align: 'right',
        getValue: (m) => signedQty(m),
        render: (m) => {
          const qtySign = m.movement_type === 'IN'
            ? '+'
            : m.movement_type === 'OUT'
              ? '−'
              : m.qty > 0 ? '+' : m.qty < 0 ? '−' : '';
          const qtyClass = m.qty > 0 ? styles.numCellPos
            : m.qty < 0 ? styles.numCellNeg
            : styles.numCellZero;
          return (
            <span className={`${styles.numCell} ${qtyClass}`}>
              {qtySign}{fmtQty(Math.abs(m.qty))}
            </span>
          );
        },
      },
      {
        key: 'unitCost',
        label: 'Unit Cost',
        width: '110px',
        align: 'right',
        getValue: (m) => (m.unit_cost_sen ?? 0) / 100,
        render: (m) => (
          <span className={`${styles.numCell} ${styles.numCellZero}`}>
            {m.unit_cost_sen && m.unit_cost_sen > 0 ? fmtRm(m.unit_cost_sen) : '—'}
          </span>
        ),
      },
      {
        key: 'running',
        label: 'Running Balance',
        width: '130px',
        align: 'right',
        getValue: (m) => m.runningBalance,
        render: (m) => (
          <span className={styles.numCell} style={{ fontWeight: 700 }}>
            {m.runningBalance === null ? '—' : fmtQty(m.runningBalance)}
          </span>
        ),
      },
      {
        key: 'reason',
        label: 'Reason',
        width: '130px',
        getValue: (m) => (m.reason_code ? adjustmentReasonLabel(m.reason_code) : ''),
        render: (m) => (
          <span className={styles.numCellZero}>{m.reason_code ? adjustmentReasonLabel(m.reason_code) : '—'}</span>
        ),
      },
      {
        key: 'notes',
        label: 'Notes',
        width: '200px',
        getValue: (m) => m.notes ?? '',
        render: (m) => <span className={`${styles.numCellZero} ${styles.notesCell}`} title={m.notes ?? ''}>{m.notes ?? '—'}</span>,
      },
    ];
  }, [whName]);

  /* Compact structured filter over the loaded ledger (owner 2026-09-18):
     Type / Warehouse / Date range / Source doc. Client-side over the already
     -loaded per-SKU rows; the predicate lives in stockMovementFilter.ts so it
     is unit-tested apart from this component. The RUNNING balance column is
     left as the TRUE full-history balance — each surviving row keeps the
     balance it was computed with above — so filtering never rewrites it; a
     note under the toolbar says so when a filter is active. */
  const [movementFilter, setMovementFilter] = useState<MovementFilter>(EMPTY_MOVEMENT_FILTER);
  const filterActive = isMovementFilterActive(movementFilter);

  const movementWarehouses = useMemo(() => {
    const seen = new Map<string, string>();
    for (const m of movementsWithBalance) {
      if (!seen.has(m.warehouse_id)) seen.set(m.warehouse_id, whName(m.warehouse_id));
    }
    return [...seen.entries()]
      .map(([id, code]) => ({ id, code }))
      .sort((a, b) => a.code.localeCompare(b.code));
  }, [movementsWithBalance, whName]);

  const [movementSearch, setMovementSearch] = useState('');
  const visibleMovements = useMemo(() => {
    const filtered = filterMovements(movementsWithBalance, movementFilter);
    const term = movementSearch.trim().toLowerCase();
    if (!term) return filtered;
    return filtered.filter((m) =>
      `${fmtDateTime(m.created_at)} ${m.movement_type} ${m.source_doc_no ?? ''} ${whName(m.warehouse_id)} ${m.qty} ${m.reason_code ? adjustmentReasonLabel(m.reason_code) : ''} ${m.notes ?? ''}`
        .toLowerCase()
        .includes(term),
    );
  }, [movementsWithBalance, movementFilter, movementSearch, whName]);

  const toggleType = (t: MovementType) => setMovementFilter((f) => ({
    ...f,
    types: f.types.includes(t) ? f.types.filter((x) => x !== t) : [...f.types, t],
  }));
  const clearMovementFilter = () => {
    setMovementFilter(EMPTY_MOVEMENT_FILTER);
    setMovementSearch('');
  };
  const anyNarrowing = filterActive || movementSearch.trim() !== '';

  const productName =
    breakdownAll[0]?.product_name ?? movementsDesc.find((m) => m.product_name)?.product_name ?? null;
  const totalQty = breakdown.reduce((s, b) => s + (b.qty ?? 0), 0);
  const warehouseCount = breakdown.filter((b) => (b.qty ?? 0) !== 0).length;
  const lastMovementAt = movementsDesc[0]?.created_at ?? null;
  const bd = useMemo(() => buildStockBreakdown(lots), [lots]);
  const scopedTo = warehouseId ? warehouses.find((x) => x.id === warehouseId)?.code ?? null : null;
  const about = productName
    ?? (movementsQ.data?.length === 0 ? 'No movements yet for this SKU.' : moves.pending ? 'Loading…' : null);

  return (
    <div className="space-y-4">
      <PageHeader
        back="/scm/inventory"
        eyebrow="Stock Card"
        title={itemCode}
        titleSize="sm"
        description={[about, scopedTo && `scoped to ${scopedTo}`].filter(Boolean).join(' · ')}
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard {...stock} label="Current Qty" value={fmtQty(totalQty)} />
        <StatCard {...stock} label="Warehouses" value={warehouseCount} />
        <StatCard
          {...moves}
          label="Last Movement"
          value={lastMovementAt ? fmtDate(lastMovementAt) : '—'}
          subtitle={lastMovementAt ? fmtDateTime(lastMovementAt) : 'No activity yet'}
        />
        <StatCard
          {...lotsRead}
          label="Owned Value"
          value={fmtRm(bd.ownedValueSen)}
          subtitle={bd.consignmentQty > 0
            ? `Consignment (not owned) · ${fmtQty(bd.consignmentQty)} units`
            : 'FIFO, consignment excluded'}
        />
      </div>

      <div className={styles.warehouseChips}>
        <button
          type="button"
          className={styles.chip}
          data-active={!warehouseId}
          onClick={() => {
            const p = new URLSearchParams(searchParams);
            p.delete('warehouseId');
            setSearchParams(p, { replace: true });
          }}
        >
          All warehouses
        </button>
        {warehouses.map((w) => (
          <button
            key={w.id}
            type="button"
            className={styles.chip}
            data-active={warehouseId === w.id}
            onClick={() => {
              const p = new URLSearchParams(searchParams);
              p.set('warehouseId', w.id);
              setSearchParams(p, { replace: true });
            }}
          >
            {w.code}
          </button>
        ))}
      </div>

      {/* ── Per-Warehouse Balance (only in All mode) — shared DataTable,
          batch 2 of the SO-sample table unification (owner 2026-07-26). The
          section keeps its title line; the DataTable brings the SO card box,
          header theme, sort/filter/export for free. */}
      {!warehouseId && (
        <section>
          <header className={chrome.cardHeader}>
            <h2 className={chrome.cardTitle}>Per-Warehouse Balance</h2>
          </header>
          <DataTable<(typeof breakdownAll)[number]>
            tableId="stock-card-warehouse-balance"
            layoutFamily="stock-card-warehouse-balance"
            exportName="warehouse-balance"
            rows={breakdownQ.isLoading ? null : breakdownAll}
            loading={breakdownQ.isLoading}
            error={stock.failed ? NOT_LOADED : null}
            emptyLabel="No warehouse balances for this SKU."
            getRowKey={(b) => b.warehouse_id}
            columns={[
              {
                key: 'warehouse_code', label: 'Warehouse Code', width: '140px',
                getValue: (b) => b.warehouse_code ?? '',
                render: (b) => <span className={styles.codeChip}>{b.warehouse_code ?? '—'}</span>,
              },
              {
                key: 'warehouse_name', label: 'Warehouse Name',
                getValue: (b) => b.warehouse_name ?? '',
                render: (b) => b.warehouse_name ?? '—',
              },
              {
                key: 'qty', label: 'Qty On Hand', align: 'right', width: '120px',
                getValue: (b) => b.qty,
                render: (b) => (
                  <span className={`${styles.numCell} ${b.qty > 0 ? styles.numCellPos : b.qty < 0 ? styles.numCellNeg : styles.numCellZero}`}>
                    {fmtQty(b.qty)}
                  </span>
                ),
              },
              {
                key: 'value', label: 'Value', align: 'right', width: '130px',
                getValue: (b) => (b.value_sen ?? 0) / 100,
                render: (b) => (
                  <span className={`${styles.numCell} ${styles.numCellZero}`}>
                    {b.value_sen && b.value_sen > 0 ? fmtRm(b.value_sen) : '—'}
                  </span>
                ),
              },
            ] satisfies Column<(typeof breakdownAll)[number]>[]}
          />
        </section>
      )}

      <section className={chrome.card}>
        <header className={chrome.cardHeader}>
          <h2 className={chrome.cardTitle}>
            Movements{movementsQ.data && ` (${movementsQ.data.length}${warehouseId ? ' · filtered' : ''})`}
          </h2>
        </header>
        {movementsWithBalance.length > 0 && (
          <>
            <div className={styles.movementFilters}>
              <div className={styles.mvGroup}>
                <span className={styles.mvGroupLabel}>Type</span>
                <div className={styles.mvTypeChips}>
                  {MOVEMENT_TYPE_OPTIONS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={styles.chip}
                      data-active={movementFilter.types.includes(t)}
                      aria-pressed={movementFilter.types.includes(t)}
                      onClick={() => toggleType(t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.mvGroup}>
                <span className={styles.mvGroupLabel}>Warehouse</span>
                <select
                  className={styles.mvSelect}
                  aria-label="Filter by warehouse"
                  value={movementFilter.warehouseId ?? ''}
                  onChange={(e) => setMovementFilter((f) => ({
                    ...f,
                    warehouseId: e.target.value || null,
                  }))}
                >
                  <option value="">All warehouses</option>
                  {movementWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>{w.code}</option>
                  ))}
                </select>
              </div>

              <div className={styles.mvGroup}>
                <span className={styles.mvGroupLabel}>Date range</span>
                <div className={styles.mvDateRange}>
                  <DateField
                    aria-label="From date"
                    value={movementFilter.dateFrom}
                    max={movementFilter.dateTo || undefined}
                    onChange={(iso) => setMovementFilter((f) => ({ ...f, dateFrom: iso }))}
                  />
                  <span className={styles.mvDateSep}>–</span>
                  <DateField
                    aria-label="To date"
                    value={movementFilter.dateTo}
                    min={movementFilter.dateFrom || undefined}
                    onChange={(iso) => setMovementFilter((f) => ({ ...f, dateTo: iso }))}
                  />
                </div>
              </div>

              <div className={styles.mvGroup}>
                <span className={styles.mvGroupLabel}>Source doc</span>
                <div className={styles.mvSourceSearch}>
                  <Search {...ICON} className={styles.searchIcon} />
                  <input
                    type="search"
                    className={styles.searchInput}
                    placeholder="e.g. HC-DO-"
                    aria-label="Filter by source document"
                    value={movementFilter.sourceDoc}
                    onChange={(e) => setMovementFilter((f) => ({ ...f, sourceDoc: e.target.value }))}
                  />
                </div>
              </div>

              <div className={styles.mvMeta}>
                <span className={styles.mvCount}>
                  {anyNarrowing
                    ? `Showing ${visibleMovements.length} of ${movementsWithBalance.length}`
                    : `${movementsWithBalance.length} movements`}
                </span>
                {anyNarrowing && (
                  <button type="button" className={styles.mvClearBtn} onClick={clearMovementFilter}>
                    Clear filters
                  </button>
                )}
              </div>
            </div>
            {filterActive && (
              <p className={styles.mvRunningNote}>
                Running Balance is the stock on hand after each movement, not a total of the filtered rows.
              </p>
            )}
          </>
        )}
        <DataTable<MovementRow>
          tableId="stockcard-movements"
          layoutFamily="stockcard-movements"
          exportName="stock-card-movements"
          rows={movementsQ.isLoading ? null : visibleMovements}
          loading={movementsQ.isLoading}
          error={moves.failed ? NOT_LOADED : null}
          emptyLabel={anyNarrowing ? 'No movements match the filter.' : 'No movements for this SKU yet.'}
          getRowKey={(m) => m.id}
          columns={movementColumns}
          search={{
            value: movementSearch,
            onChange: setMovementSearch,
            placeholder: 'Search movements…',
          }}
        />
      </section>

      <section className={chrome.card}>
        <header
          className={chrome.cardHeader}
          style={{ cursor: 'pointer' }}
          onClick={() => setLotsOpen((v) => !v)}
        >
          <h2 className={chrome.cardTitle} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {lotsOpen ? <ChevronDown size={14} strokeWidth={1.75} /> : <ChevronRight size={14} strokeWidth={1.75} />}
            FIFO Lots{lotsQ.data && ` (${lotsQ.data.length}${includeClosed ? ' · incl closed' : ' · open only'})`}
          </h2>
          <label
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              fontSize: 'var(--fs-13)', fontFamily: 'var(--font-sans)',
              color: 'var(--c-ink)', cursor: 'pointer',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              type="checkbox"
              checked={includeClosed}
              onChange={(e) => setIncludeClosed(e.target.checked)}
            />
            Show closed lots
          </label>
        </header>
        {lotsOpen && (
          <DataTable<InventoryLot>
            tableId="stock-card-fifo-lots"
            layoutFamily="stock-card-fifo-lots"
            exportName="fifo-lots"
            rows={lotsQ.isLoading ? null : lots}
            loading={lotsQ.isLoading}
            error={lotsRead.failed ? NOT_LOADED : null}
            emptyLabel={includeClosed ? 'No lots ever recorded for this SKU.' : 'No open lots — switch on "Show closed lots" to see consumed ones.'}
            getRowKey={(l) => l.id}
            getRowClassName={(l) => (l.qty_remaining === 0 ? 'opacity-50' : undefined)}
            columns={[
              {
                key: 'received_at', label: 'Received At', width: '160px',
                getValue: (l) => l.received_at,
                render: (l) => <span className={styles.numCellZero}>{fmtDateTime(l.received_at)}</span>,
              },
              {
                key: 'source_doc', label: 'Source Doc', width: '150px',
                getValue: (l) => l.source_doc_no ?? '',
                render: (l) => l.source_doc_no
                  ? <span className={styles.docLink}>{l.source_doc_no}</span>
                  : <span className={styles.numCellZero}>—</span>,
              },
              {
                key: 'warehouse', label: 'Warehouse', width: '110px',
                getValue: (l) => l.warehouse_code ?? '',
                render: (l) => l.warehouse_code ?? '—',
              },
              {
                key: 'qty_received', label: 'Qty Received', align: 'right', width: '110px',
                getValue: (l) => l.qty_received,
                render: (l) => <span className={`${styles.numCell} ${styles.numCellZero}`}>{fmtQty(l.qty_received)}</span>,
              },
              {
                key: 'qty_remaining', label: 'Qty Remaining', align: 'right', width: '130px',
                getValue: (l) => l.qty_remaining,
                render: (l) => {
                  const closed = l.qty_remaining === 0;
                  return (
                    <span className={`${styles.numCell} ${closed ? styles.numCellZero : styles.numCellPos}`}>
                      {fmtQty(l.qty_remaining)}
                      {closed && (
                        <span style={{ marginLeft: 6, fontSize: 'var(--fs-11)', color: 'var(--fg-muted)', fontWeight: 500 }}>closed</span>
                      )}
                    </span>
                  );
                },
              },
              {
                key: 'unit_cost', label: 'Unit Cost', align: 'right', width: '110px',
                getValue: (l) => l.unit_cost_sen / 100,
                render: (l) => <span className={`${styles.numCell} ${styles.numCellZero}`}>{fmtRm(l.unit_cost_sen)}</span>,
              },
              {
                key: 'remaining_value', label: 'Remaining Value', align: 'right', width: '140px',
                getValue: (l) => (l.remaining_value_sen ?? l.qty_remaining * l.unit_cost_sen) / 100,
                render: (l) => {
                  const remainingValue = l.remaining_value_sen ?? l.qty_remaining * l.unit_cost_sen;
                  return (
                    <span className={styles.numCell} style={{ fontWeight: 700 }}>
                      {remainingValue > 0 ? fmtRm(remainingValue) : '—'}
                    </span>
                  );
                },
              },
            ] satisfies Column<InventoryLot>[]}
          />
        )}
      </section>
    </div>
  );
};
