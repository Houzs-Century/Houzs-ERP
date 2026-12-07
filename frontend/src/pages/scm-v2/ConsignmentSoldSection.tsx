import { useNavigate } from 'react-router-dom';
import { fmtDateOrDash } from '@2990s/shared';
import { DataTable } from '../../components/DataTable';
import { DATA_TABLE_LAYOUT_FAMILIES } from '../../components/dataTableLayoutFamilies';
import { TonedPill } from '../../vendor/scm/components/StatusPill';
import {
  CONSIGNMENT_SOLD_STATUS_LABEL, useConvertSoldToPi, usePcDocSold, type ConsignmentSoldLine, type ConsignmentSoldRow,
} from '../../vendor/scm/lib/consignment-sold-queries';
import { customColumn, qtyColumn, textColumn } from './consignment-line-columns';
import styles from './SalesOrderDetail.module.css';

const TONE = { TO_BILL: 'pending', INVOICED: 'success', RETURNED: 'neutral' } as const;

const linkCell = (text: string | null, go: (() => void) | null) => (text
  ? <span role={go ? 'link' : undefined} onClick={go ?? undefined} style={{ fontWeight: 700, color: 'var(--hz-c-primary)', cursor: go ? 'pointer' : undefined, whiteSpace: 'nowrap' }}>{text}</span>
  : <span className="text-ink-muted">—</span>);

/** "Sold / still with us" per line, and the SO / DO / customer each unit went to, for one PC Order or PC Receive. */
export function ConsignmentSoldSection({ kind, id }: { kind: 'order' | 'receive'; id: string }) {
  const navigate = useNavigate();
  const q = usePcDocSold(kind, id);
  const lines = q.data?.lines ?? [];
  const soldTo = q.data?.soldTo ?? [];
  const totalSold = lines.reduce((a, l) => a + l.sold, 0);
  const toBill = soldTo.filter((r) => r.status === 'TO_BILL');
  const convert = useConvertSoldToPi();
  const onConvert = () => {
    convert.mutate(toBill.map((r) => r.key), { onSuccess: (res) => navigate(`/scm/purchase-invoices/${res.id}`) });
  };

  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <h2 className={styles.cardTitle}>Sold / Still With Us ({totalSold} sold)</h2>
      </header>
      {q.error ? (
        <p className={styles.emptyRow}>Could not load: {q.error instanceof Error ? q.error.message : 'Something went wrong.'}</p>
      ) : (
        <>
          <DataTable<ConsignmentSoldLine>
            tableId={`consignment-sold-lines-${kind}-${id}`}
            layoutFamily={DATA_TABLE_LAYOUT_FAMILIES.consignmentSoldLines} persistSort={false} persistFilters={false}
            rows={lines}
            loading={q.isLoading}
            getRowKey={(l) => l.receiveItemId ?? l.pcOrderItemId ?? l.itemCode}
            emptyLabel="No lines"
            columns={[
              textColumn<ConsignmentSoldLine>('item', 'Item', (l) => l.itemCode, { width: '220px' }),
              qtyColumn<ConsignmentSoldLine>('received', 'Received', (l) => l.received),
              qtyColumn<ConsignmentSoldLine>('sold', 'Sold', (l) => l.sold),
              qtyColumn<ConsignmentSoldLine>('returned', 'Returned to supplier', (l) => l.returnedToSupplier),
              qtyColumn<ConsignmentSoldLine>('with_us', 'Still with us', (l) => l.withUs),
            ]}
          />
          <header className={styles.cardHeader} style={{ marginTop: 'var(--space-4)' }}>
            <h2 className={styles.cardTitle}>Sold To ({soldTo.length})</h2>
            {toBill.length > 0 && (
              <button type="button" className="btn-primary" disabled={convert.isPending} onClick={onConvert} data-testid="convert-sold-to-pi">
                {convert.isPending ? 'Creating...' : `Convert to Purchase Invoice (${toBill.reduce((a, r) => a + r.qtySold, 0)} to bill)`}
              </button>
            )}
          </header>
          <DataTable<ConsignmentSoldRow>
            tableId={`consignment-sold-to-${kind}-${id}`}
            layoutFamily={DATA_TABLE_LAYOUT_FAMILIES.consignmentSoldTo} persistSort={false} persistFilters={false}
            rows={soldTo}
            loading={q.isLoading}
            getRowKey={(r) => r.key}
            emptyLabel="Nothing sold yet"
            columns={[
              textColumn<ConsignmentSoldRow>('item', 'Item', (r) => r.itemCode, { width: '180px' }),
              ...(kind === 'order' ? [customColumn<ConsignmentSoldRow>('receive', 'PC Receive', (r) => linkCell(r.receiveNumber, r.receiveId ? () => navigate(`/scm/purchase-consignment-receives/${r.receiveId}`) : null), { width: '150px', value: (r) => r.receiveNumber ?? '' })] : []),
              qtyColumn<ConsignmentSoldRow>('qty', 'Qty sold', (r) => r.qtySold),
              customColumn<ConsignmentSoldRow>('so', 'Sales Order', (r) => linkCell(r.soDocNo, r.soDocNo ? () => navigate(`/scm/sales-orders/${encodeURIComponent(r.soDocNo!)}`) : null), { width: '150px', value: (r) => r.soDocNo ?? '' }),
              customColumn<ConsignmentSoldRow>('do', 'Delivery Order', (r) => linkCell(r.doNumber, () => navigate(`/scm/delivery-orders/${r.deliveryOrderId}`)), { width: '150px', value: (r) => r.doNumber ?? '' }),
              textColumn<ConsignmentSoldRow>('customer', 'Customer', (r) => r.customerName, { width: '200px' }),
              customColumn<ConsignmentSoldRow>('shipped', 'Shipped', (r) => fmtDateOrDash(r.shippedAt), { width: '110px', value: (r) => r.shippedAt ?? '' }),
              customColumn<ConsignmentSoldRow>('status', 'Status', (r) => <TonedPill label={CONSIGNMENT_SOLD_STATUS_LABEL[r.status]} tone={TONE[r.status]} />, { width: '140px', value: (r) => r.status }),
              textColumn<ConsignmentSoldRow>('invoice', 'Supplier invoice', (r) => r.supplierInvoiceNo, { width: '140px' }),
            ]}
          />
        </>
      )}
    </section>
  );
}
