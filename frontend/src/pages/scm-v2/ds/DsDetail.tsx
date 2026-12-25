import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '@2990s/design-system';
import { fmtDate } from '@2990s/shared';
import { PageHeader } from '../../../components/Layout';
import { variantRowsFor } from '../../../vendor/scm/lib/ds-variant-rows';
import { useEntityAuditLog } from '../../../vendor/scm/lib/entity-audit-queries';
import { conditionLabel, fmtSen, useDsTag, type DsHistoryRow } from '../../../vendor/scm/lib/dead-stock-queries';
import { useDsPrint } from '../../../vendor/scm/lib/ds-print';
import type { AuditLogEntry } from '../../../components/audit/audit-labels';
import { AllocateButton, ChangeRackButton, ConditionSelect, EditValueButton, ReturnToSupplierButton, WriteOffButton } from './DsActions';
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

/** One DS number (owner 2026-12-15): the page its sticker QR opens. `big`:
 *  the phone layout, large buttons and the order it is allocated to on top. */
export function DsDetailBody({ dsNo, big }: { dsNo: string; big: boolean }) {
  const [params] = useSearchParams();
  const seq = Number(params.get('seq')) || null;
  const q = useDsTag(dsNo, seq);
  const audit = useEntityAuditLog('DS_NUMBER', q.data?.tag.id ?? null);
  const dsPrint = useDsPrint();
  if (q.isLoading) return <p>Loading...</p>;
  if (q.error || !q.data) return <p>{dsNo} was not found in this company.</p>;
  const t = q.data.tag;
  const changes = (audit.data ?? []) as AuditLogEntry[];
  const size = big ? 'lg' : 'sm';
  const set = q.data.set.length > 1 ? q.data.set : null;
  return (
    <div className="space-y-4">
      {set && (
        <section className={styles.card}>
          <div className={styles.cardBody} style={{ display: 'grid', gap: 4, fontSize: big ? 'var(--fs-15)' : 'var(--fs-13)' }}>
            <strong>Sofa set of {set.length} under {t.dsNo}</strong>
            {set.map((m) => (
              <Link key={m.setSeq} to={`?seq=${m.setSeq}`} replace style={{ fontWeight: m.setSeq === t.setSeq ? 700 : 400 }}>
                {m.setSeq}/{m.setSize} · {m.itemCode} · {m.status}{m.rackLabel ? ` · Rack ${m.rackLabel}` : ''}
              </Link>
            ))}
          </div>
        </section>
      )}
      {big && (
        <section className={styles.card}>
          <div className={styles.cardBody} style={{ display: 'grid', gap: 6, fontSize: 'var(--fs-15)' }}>
            <div><strong>{t.status}</strong>{t.condition !== 'GOOD' ? ` · ${conditionLabel(t.condition)}` : ''} · {t.warehouseCode ?? '-'} · Rack <strong>{t.rackLabel && t.rackLabel !== '-' ? t.rackLabel : 'No rack'}</strong></div>
            <div>Sales order: {t.soDocNo ? <Link to={`/scm/sales-orders/${encodeURIComponent(t.soDocNo)}`}>{t.soDocNo}</Link> : 'not allocated'}</div>
            <div>Delivery order: {t.doNo && t.doId ? <Link to={`/scm/delivery-orders/${encodeURIComponent(t.doId)}`}>{t.doNo}</Link> : t.doNo ?? '-'}</div>
          </div>
        </section>
      )}
      <div style={big ? { display: 'grid', gridTemplateColumns: '1fr', gap: 'var(--space-2)' } : { display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
        {t.status !== 'SHIPPED' && t.status !== 'VOID' && (
          <Button variant="primary" size={big ? 'lg' : 'md'} disabled={dsPrint.busy} onClick={() => void dsPrint.print(set ?? [t])}>
            {t.printCount ? 'Reprint sticker' : 'Print sticker'}
          </Button>
        )}
        <ChangeRackButton tag={t} size={size} />
        <AllocateButton tag={t} size={size} />
        <EditValueButton tag={t} size={size} />
        <WriteOffButton tag={t} size={size} />
        <ReturnToSupplierButton tag={t} size={size} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-13)' }}>Condition <ConditionSelect tag={t} size={size} /></label>
      </div>
      <section className={styles.card}>
        <div className={styles.cardBody}>
          <div className={styles.formGrid4}>
            <Field label="Status">{t.status}{t.statusNote ? ` - ${t.statusNote}` : ''}</Field>
            <Field label="Condition">{conditionLabel(t.condition)}</Field>
            <Field label="Item">{t.itemCode}</Field>
            <Field label="Name">{t.productName ?? q.data.productMasterName ?? '-'}</Field>
            <Field label="Category">{t.category ?? '-'}</Field>
            {variantRowsFor(t.category, t.variantKey, t.itemCode).map(([label, value]) => <Field key={label} label={label}>{value}</Field>)}
            <Field label="Warehouse">{t.warehouseCode ?? '-'}</Field>
            <Field label="Rack"><strong>{t.rackLabel && t.rackLabel !== '-' ? t.rackLabel : 'No rack'}</strong></Field>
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
            <Field label="Sticker">{t.printedAt ? `Printed ${t.printCount}x, last ${fmtDate(t.printedAt)}` : 'Not printed yet'}</Field>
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
                <tr><td>{fmtDate(t.createdAt)}</td><td data-label="Move">Numbered</td><td data-label="Document">was batch {t.sourceBatchNo}</td><td data-label="Warehouse">-</td><td data-label="Qty" /><td data-label="Unit cost" /></tr>
              )}
              {q.data.history.map((h: DsHistoryRow, i) => (
                <tr key={`${h.at}-${i}`}>
                  <td>{fmtDate(h.at)}</td>
                  <td data-label="Move">{h.type}</td>
                  <td data-label="Document">{docLink(h.docType, h.docId) ? <Link to={docLink(h.docType, h.docId)!}>{h.docNo}</Link> : h.docNo ?? h.docType ?? '-'}</td>
                  <td data-label="Warehouse">{h.warehouseCode ?? '-'}</td>
                  <td data-label="Qty" style={{ textAlign: 'right' }}>{h.qty}</td>
                  <td data-label="Unit cost" style={{ textAlign: 'right' }}>{fmtSen(h.unitCostSen)}</td>
                </tr>
              ))}
              {changes.map((e) => (
                <tr key={String(e.id)}>
                  <td>{fmtDate(e.created_at)}</td>
                  <td data-label="Change" colSpan={3} style={{ whiteSpace: 'normal' }}>
                    <div>
                      <div>{e.note ?? e.action}</div>
                      {e.field_changes.length > 0 && <div className="text-xs text-ink-muted">{e.field_changes.map((f) => `${f.field}: ${String(f.from_label ?? f.from ?? '-')} -> ${String(f.to_label ?? f.to ?? '-')}`).join('; ')}</div>}
                    </div>
                  </td>
                  <td data-label="By" colSpan={2} style={{ textAlign: 'right' }}>{e.actor_name_snapshot ?? ''}</td>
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
      <DsDetailBody dsNo={dsNo} big={false} />
    </div>
  );
}

export default DsDetail;
