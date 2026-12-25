
import { isDsBatch } from '../../vendor/scm/lib/dead-stock-queries';
import { LazySlot } from '../../components/LazySlot';
import { lazy, useCallback, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { RelationshipMapButton } from '../../vendor/scm/components/RelationshipMapButton';
import { History, Pencil, X, ClipboardList, Ban, RotateCcw, XCircle } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { adjustmentReasonLabel, fmtDateTime, fmtQty } from '@2990s/shared';
import { SkeletonDetailPage } from '../../vendor/scm/components/Skeleton';
import { useWarehouses } from '../../vendor/scm/lib/inventory-queries';
import { useStockAdjustmentDoc } from '../../vendor/scm/lib/stock-queries';
import { useStaffLookup } from '../../hooks/useStaffLookup';
import { useSetBreadcrumbs } from '../../hooks/useBreadcrumbs';
import { PageHeader } from '../../components/Layout';
import { EntityHistoryPanel } from './EntityHistoryPanel';
import { STOCK_ADJUSTMENT_AUDIT_LABELS } from './entity-audit-labels';
import { StatusPill } from '../../vendor/scm/components/StatusPill';
import { useAdjustmentCancelFlows } from './StockAdjustmentCancel';
import { warehouseLabel } from '../../vendor/scm/lib/warehouse-label';
import styles from './SalesOrderDetail.module.css';
import { variantKeyLabel } from '../../vendor/scm/lib/variant-key-label';

const DocDsNumbers = lazy(() => import('./ds/DocDsNumbers').then((m) => ({ default: m.DocDsNumbers })));

const ICON = { size: 16, strokeWidth: 1.75 } as const;

const CANCEL_BTN = { color: 'rgb(var(--hz-err))', borderColor: 'rgb(var(--hz-err) / 0.4)' } as const;

const qtyColor = (q: number) => (q < 0 ? 'var(--c-festive-b, #B8331F)' : 'var(--c-ink)');

export const StockAdjustmentDetail = () => {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const docQ = useStockAdjustmentDoc(id || null);
  const warehouses = useWarehouses();
  const { actorNameOf } = useStaffLookup();
  const [historyOpen, setHistoryOpen] = useState(false);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);

  const doc = docQ.data;
  useSetBreadcrumbs([
    { label: 'Inventory', to: '/scm/inventory' },
    { label: 'Stock Adjustments', to: '/scm/stock-adjustments' },
    { label: doc?.adjustment_no ?? '…' },
  ]);

  const warehouse = useMemo(
    () => (warehouses.data ?? []).find((w) => w.id === doc?.warehouse_id) ?? null,
    [warehouses.data, doc?.warehouse_id],
  );
  const flows = useAdjustmentCancelFlows(doc, warehouseLabel(warehouse) ?? 'the warehouse');

  if (docQ.isPending) return <SkeletonDetailPage />;
  if (docQ.error || !doc) {
    return (
      <div className="space-y-4">
        <p>{docQ.error instanceof Error ? docQ.error.message : 'Stock adjustment not found.'}</p>
        <Link to="/scm/stock-adjustments">Back to Stock Adjustments</Link>
      </div>
    );
  }

  const net = doc.lines.reduce((s, l) => s + l.qty, 0);
  const edited = doc.updated_at && doc.updated_at !== doc.created_at;
  const cancelled = doc.status === 'CANCELLED';

  return (
    <div className="space-y-4">
      <PageHeader back
        eyebrow="Inventory"
        title={doc.adjustment_no}
        description={`Created ${fmtDateTime(doc.created_at)}${edited ? ` · Edited ${fmtDateTime(doc.updated_at)}` : ''}${cancelled && doc.cancelled_at ? ` · Cancelled ${fmtDateTime(doc.cancelled_at)} by ${actorNameOf(doc.cancelled_by)}` : ''}`}
        actions={
          <div className={styles.actions}>
            <StatusPill docType="stockTransfer" status={doc.status ?? 'POSTED'} />
            <Button variant="ghost" size="md" onClick={() => setHistoryOpen(true)}>
              <History {...ICON} /> History
            </Button>
            <RelationshipMapButton type="sa" id={doc.id} />
            {/* A stock-take mirror adjustment (owner 2026-11-20) is read-only —
                its stock moved through the take, so there is no Edit; offer a
                jump to the take instead. */}
            {doc.source_stock_take_id ? (
              <Button variant="primary" size="md" onClick={() => navigate(`/scm/stock-takes/${doc.source_stock_take_id}`)}>
                <ClipboardList {...ICON} /> View stock take
              </Button>
            ) : cancelled ? (
              <Button variant="secondary" size="md" disabled={flows.pending} onClick={() => void flows.startReopen()}>
                <RotateCcw {...ICON} /> Reopen
              </Button>
            ) : (
              <>
                <Button variant="secondary" size="md" style={CANCEL_BTN} disabled={flows.pending} onClick={() => void flows.startCancel()}>
                  <XCircle {...ICON} /> Cancel
                </Button>
                <Button variant="primary" size="md" onClick={() => navigate(`/scm/stock-adjustments/${doc.id}/edit`)}>
                  <Pencil {...ICON} /> Edit
                </Button>
              </>
            )}
            <Button variant="ghost" size="md" onClick={() => navigate('/scm/stock-adjustments')}>
              <X {...ICON} /> Close
            </Button>
          </div>
        }
      />

      {/* From-stock-take marker (owner 2026-11-20): this adjustment mirrors a
          posted count and is read-only; the count is corrected on the take. */}
      {doc.source_stock_take_id && (
        <section className={styles.card} style={{ borderLeft: '3px solid var(--c-accent-bright, #d69e2e)' }}>
          <div className={styles.cardBody} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 'var(--fs-13)' }}>
            <ClipboardList size={16} strokeWidth={1.9} style={{ color: '#8a5a00', flexShrink: 0 }} />
            <span style={{ color: 'var(--fg-muted)' }}>
              Auto-created from a stock take — read-only. Correct the count on the stock take (undo it to unwind the variance).
            </span>
          </div>
        </section>
      )}

      {cancelled && (
        <section className={styles.card} style={{ borderLeft: '3px solid var(--c-danger, #c0392b)' }}>
          <div className={styles.cardBody} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 'var(--fs-13)' }}>
            <Ban size={16} strokeWidth={1.9} style={{ color: 'var(--c-danger, #c0392b)', flexShrink: 0, marginTop: 2 }} />
            <span>
              <strong>Cancelled</strong> - this adjustment no longer moves stock. Reopen it to move the same lines again.
              {doc.cancel_reason && <span style={{ display: 'block', color: 'var(--fg-muted)' }}>Reason: {doc.cancel_reason}</span>}
            </span>
          </div>
        </section>
      )}

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Adjustment</h2>
        </div>
        <div className={styles.cardBody}>
          <div className={styles.formGrid4}>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>Warehouse</span>
              <span>{warehouse ? `${warehouse.code}${warehouse.name && warehouse.name !== warehouse.code ? ` · ${warehouse.name}` : ''}` : '—'}</span>
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>Performed By</span>
              <span>{actorNameOf(doc.created_by)}</span>
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>Net Qty</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: qtyColor(net) }}>
                {net > 0 ? '+' : ''}{fmtQty(net)}
              </span>
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabel}>Notes</span>
              <span>{doc.notes || '—'}</span>
            </div>
          </div>
        </div>
      </section>

      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2 className={styles.cardTitle}>Items ({doc.lines.length})</h2>
        </div>
        <div className={styles.cardBody}>
          <table className={`${styles.table} ${styles.tableOwnWidths}`}>
            <thead>
              <tr>
                <th style={{ width: 40 }}>#</th>
                <th style={{ width: '16%' }}>SKU</th>
                <th>Product Name</th>
                <th>Description 2</th>
                <th style={{ width: 110 }}>Batch</th>
                <th style={{ width: 90, textAlign: 'right' }}>Qty</th>
                <th style={{ width: 150 }}>Reason</th>
                <th style={{ width: 200 }}>Note</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l, i) => (
                <tr key={l.id}>
                  <td>{i + 1}</td>
                  <td data-label="SKU" style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                    <Link to={`/scm/inventory/stock-card/${encodeURIComponent(l.item_code)}?warehouseId=${doc.warehouse_id}`}>{l.item_code}</Link>
                  </td>
                  <td data-label="Product Name">{l.product_name || '—'}</td>
                  <td data-label="Description 2" className={styles.muted}>{l.description2 || (l.variant_key ? variantKeyLabel(l.variant_key, '') : '—')}</td>
                  <td data-label="Batch">{l.batch_no || '—'}</td>
                  <td data-label="Qty" className={styles.tableRight} style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: qtyColor(l.qty) }}>
                    {l.qty > 0 ? '+' : ''}{fmtQty(l.qty)}
                  </td>
                  <td data-label="Reason">{l.reason_code ? adjustmentReasonLabel(l.reason_code) : '—'}</td>
                  <td data-label="Note">{l.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {doc.lines.some((l) => isDsBatch(l.batch_no)) && <LazySlot resetKey="ds-numbers" fallback={null}><DocDsNumbers docId={doc.id} /></LazySlot>}

      {historyOpen && (
        <EntityHistoryPanel
          entityType="INVENTORY_ADJUSTMENT"
          entityId={doc.id}
          recordLabel={doc.adjustment_no}
          entityName="Stock adjustment"
          labels={STOCK_ADJUSTMENT_AUDIT_LABELS}
          statusDocType="stockTransfer"
          onClose={closeHistory}
        />
      )}
    </div>
  );
};
