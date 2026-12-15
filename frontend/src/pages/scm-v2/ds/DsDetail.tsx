import { Link, useParams } from 'react-router-dom';
import { Button } from '@2990s/design-system';
import { PageHeader } from '../../../components/Layout';
import { variantKeyLabel } from '../../../vendor/scm/lib/variant-key-label';
import { useEntityAuditLog } from '../../../vendor/scm/lib/entity-audit-queries';
import { fmtSen, useDsTag, type DsHistoryRow } from '../../../vendor/scm/lib/dead-stock-queries';
import { useDsPrint } from '../../../vendor/scm/lib/ds-print';
import type { AuditLogEntry } from '../../../components/audit/audit-labels';
import { AllocateButton, ChangeRackButton, EditValueButton } from './DsActions';
import styles from '../SalesOrderDetail.module.css';

const DOC_PATH: Record<string, string> = {
  STOCK_TRANSFER: '/scm/stock-transfers/', ADJUSTMENT: '/scm/stock-adjustments/', DO: '/scm/delivery-orders/',
};

/** The page a document of a DS move opens, or null when it has none here. */
export const docLink = (type: string | null, id: string | null): string | null =>
  type && id && DOC_PATH[type] ? `${DOC_PATH[type]}${encodeURIComponent(id)}` : null;

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className={styles.field}><span className={styles.fieldLabel}>{label}</span><span>{children}</span></div>
);

/** One DS number (owner 2026-12-15): the page its sticker QR opens. */
export function DsDetailBody({ dsNo }: { dsNo: string }) {
  const q = useDsTag(dsNo);
  const audit = useEntityAuditLog('DS_NUMBER', q.data?.tag.id ?? null);
  const dsPrint = useDsPrint();
  if (q.isLoading) return <p>Loading...</p>;
  if (q.error || !q.data) return <p>{dsNo} was not found in this company.</p>;
  const t = q.data.tag;
  const changes = (audit.data ?? []) as AuditLogEntry[];
  return (
    <div className="space-y-4">
      <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        {t.status !== 'SHIPPED' && t.status !== 'VOID' && (
          <Button variant="primary" size="md" disabled={dsPrint.busy} onClick={() => void dsPrint.print([t])}>
            {t.printCount ? 'Reprint sticker' : 'Print sticker'}
          </Button>
        )}
        <ChangeRackButton tag={t} />
        <EditValueButton tag={t} />
        <AllocateButton tag={t} />
      </div>
      <section className={styles.card}>
        <div className={styles.cardBody}>
          <div className={styles.formGrid4}>
            <Field label="Status">{t.status}{t.statusNote ? ` - ${t.statusNote}` : ''}</Field>
            <Field label="Item">{t.itemCode}</Field>
            <Field label="Name">{t.productName ?? q.data.productMasterName ?? '-'}</Field>
            <Field label="Category">{t.category ?? '-'}</Field>
            <Field label="Variant">{variantKeyLabel(t.variantKey, '(no variant)')}</Field>
            <Field label="Warehouse">{t.warehouseCode ?? '-'}</Field>
            <Field label="Rack"><strong>{t.rackLabel ?? '-'}</strong></Field>
            <Field label="Value">{fmtSen(t.unitCostSen)}</Field>
            <Field label="Was batch">{t.sourceBatchNo ?? '-'}</Field>
            <Field label="Numbered by">
              {docLink(t.sourceDocType, t.sourceDocId) ? <Link to={docLink(t.sourceDocType, t.sourceDocId)!}>{t.sourceDocNo}</Link> : t.sourceDocNo}
            </Field>
            <Field label="Sales order">
              {t.soDocNo ? <Link to={`/scm/sales-orders/${encodeURIComponent(t.soDocNo)}`}>{t.soDocNo}</Link> : '-'}
              {t.matchedBy === 'hand' ? ' (by hand)' : ''}
            </Field>
            <Field label="Delivery order">{t.doNo && t.doId ? <Link to={`/scm/delivery-orders/${encodeURIComponent(t.doId)}`}>{t.doNo}</Link> : t.doNo ?? '-'}</Field>
            <Field label="Sticker">{t.printedAt ? `Printed ${t.printCount}x, last ${t.printedAt.slice(0, 10)}` : 'Not printed yet'}</Field>
          </div>
        </div>
      </section>
      <section className={styles.card}>
        <div className={styles.cardHeader}><h2 className={styles.cardTitle}>History</h2></div>
        <div className={styles.cardBody} style={{ overflowX: 'auto' }}>
          <table className={styles.table}>
            <thead><tr><th>Date</th><th>Move</th><th>Document</th><th>Warehouse</th><th style={{ textAlign: 'right' }}>Qty</th><th style={{ textAlign: 'right' }}>Unit cost</th></tr></thead>
            <tbody>
              {t.sourceBatchNo && (
                <tr><td>{t.createdAt.slice(0, 10)}</td><td>Numbered</td><td>was batch {t.sourceBatchNo}</td><td>-</td><td /><td /></tr>
              )}
              {q.data.history.map((h: DsHistoryRow, i) => (
                <tr key={`${h.at}-${i}`}>
                  <td>{h.at.slice(0, 10)}</td>
                  <td>{h.type}</td>
                  <td>{docLink(h.docType, h.docId) ? <Link to={docLink(h.docType, h.docId)!}>{h.docNo}</Link> : h.docNo ?? h.docType ?? '-'}</td>
                  <td>{h.warehouseCode ?? '-'}</td>
                  <td style={{ textAlign: 'right' }}>{h.qty}</td>
                  <td style={{ textAlign: 'right' }}>{fmtSen(h.unitCostSen)}</td>
                </tr>
              ))}
              {changes.map((e) => (
                <tr key={String(e.id)}>
                  <td>{e.created_at.slice(0, 10)}</td>
                  <td>{e.note ?? e.action}</td>
                  <td colSpan={2}>{e.field_changes.map((f) => `${f.field}: ${String(f.from_label ?? f.from ?? '-')} -> ${String(f.to_label ?? f.to ?? '-')}`).join('; ')}</td>
                  <td colSpan={2} style={{ textAlign: 'right' }}>{e.actor_name_snapshot ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function DsDetail() {
  const { dsNo = '' } = useParams<{ dsNo: string }>();
  return (
    <div className="space-y-4">
      <PageHeader back eyebrow="Dead & Extra Stock" title={dsNo} />
      <DsDetailBody dsNo={dsNo} />
    </div>
  );
}

export default DsDetail;
