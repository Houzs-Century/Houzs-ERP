import { Button } from '@2990s/design-system';
import { variantKeyLabel } from '../../../vendor/scm/lib/variant-key-label';
import { useDsTags } from '../../../vendor/scm/lib/dead-stock-queries';
import { useDsPrint } from '../../../vendor/scm/lib/ds-print';
import { DsLink } from './DsActions';
import styles from '../SalesOrderDetail.module.css';

/** The DS numbers a stock transfer or adjustment gave, with "Print DS stickers"
 *  (owner 2026-12-15). Renders nothing for a document that gave none. */
export function DocDsNumbers({ docId }: { docId: string | null }) {
  const q = useDsTags(docId);
  const dsPrint = useDsPrint();
  const tags = q.data ?? [];
  if (!docId || tags.length === 0) return null;
  const printable = tags.filter((t) => t.status !== 'VOID' && t.status !== 'SHIPPED');
  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <h2 className={styles.cardTitle}>DS numbers ({tags.length})</h2>
        <Button variant="primary" size="md" disabled={!printable.length || dsPrint.busy} onClick={() => void dsPrint.print(printable)}>
          Print DS stickers ({printable.length})
        </Button>
      </div>
      <div className={styles.cardBody} style={{ overflowX: 'auto' }}>
        <table className={styles.table}>
          <thead><tr><th>DS number</th><th>Item</th><th>Variant</th><th>Was batch</th><th>Warehouse</th><th>Rack</th><th>Status</th><th>Sticker</th></tr></thead>
          <tbody>
            {tags.map((t) => (
              <tr key={t.dsNo}>
                <td><DsLink dsNo={t.dsNo} /></td>
                <td style={{ fontFamily: 'var(--font-mono)' }}>{t.itemCode}</td>
                <td>{variantKeyLabel(t.variantKey, '(no variant)')}</td>
                <td>{t.sourceBatchNo ?? '-'}</td>
                <td>{t.warehouseCode ?? '-'}</td>
                <td>{t.rackLabel ?? '-'}</td>
                <td>{t.status}</td>
                <td>{t.printCount ? `Printed ${t.printCount}x` : 'Not printed'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
