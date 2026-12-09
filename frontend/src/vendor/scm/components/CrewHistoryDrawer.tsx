import { X } from 'lucide-react';
import type { PlanningOrder } from '../lib/delivery-planning-queries';
import { CREW_SEAT_LABEL, settledLockMessage, useCrewHistory } from '../lib/crew-history-queries';
import styles from '../../../pages/scm-v2/Suppliers.module.css';

const ICON = { size: 16, strokeWidth: 1.75 } as const;
const MUTED = 'var(--c-muted, var(--hz-c-ink-muted))';

function when(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  return d.toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Who changed this board row's driver / helper / lorry, and when (newest first). */
export function CrewHistoryDrawer({ order, onClose }: { order: PlanningOrder; onClose: () => void }) {
  const q = useCrewHistory(order);
  const entries = q.data?.entries ?? [];

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.drawer} onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className={styles.drawerHeader}>
          <h2 className={styles.drawerTitle}>Crew history</h2>
          <button type="button" onClick={onClose} className={styles.codeChip}><X {...ICON} /></button>
        </div>
        <div className={styles.drawerBody}>
          <div style={{ marginBottom: 'var(--space-3)', fontSize: 'var(--fs-12)', lineHeight: 1.6 }}>
            <div><strong>{order.ref ?? order.so_doc_no}</strong></div>
            <div style={{ color: MUTED }}>{order.debtor_name ?? 'No customer name'}</div>
            {q.data?.settledPeriod ? (
              <div style={{ color: 'var(--hz-c-danger, #b42318)', marginTop: 'var(--space-1)' }}>Locked. {settledLockMessage(q.data.settledPeriod)}</div>
            ) : null}
            {q.data?.onTheRoad ? (
              <div style={{ color: 'var(--hz-c-danger, #b42318)', marginTop: 'var(--space-1)' }}>The driver has already set off today.</div>
            ) : null}
          </div>
          {q.isLoading ? <div style={{ color: MUTED }}>Loading…</div> : null}
          {q.isError ? (
            <div style={{ color: 'var(--hz-c-danger, #b42318)' }}>
              Could not load the history: {q.error instanceof Error ? q.error.message : 'something went wrong'}
            </div>
          ) : null}
          {q.isSuccess && !entries.length ? (
            <div style={{ color: MUTED }}>No crew changes recorded yet. Changes are recorded from 9 Dec 2026 onward.</div>
          ) : null}
          {entries.length ? (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-12)' }}>
              <thead>
                <tr style={{ textAlign: 'left', color: MUTED }}>
                  <th style={{ padding: '4px 6px' }}>When</th>
                  <th style={{ padding: '4px 6px' }}>Seat</th>
                  <th style={{ padding: '4px 6px' }}>From</th>
                  <th style={{ padding: '4px 6px' }}>To</th>
                  <th style={{ padding: '4px 6px' }}>By</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id} style={{ borderTop: '1px solid var(--hz-c-border, #e5e7eb)' }}>
                    <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>{when(e.at)}</td>
                    <td style={{ padding: '4px 6px' }}>{CREW_SEAT_LABEL[e.seat] ?? e.seat}</td>
                    <td style={{ padding: '4px 6px', color: e.from ? undefined : MUTED }}>{e.from ?? '—'}</td>
                    <td style={{ padding: '4px 6px', color: e.to ? undefined : MUTED }}>{e.to ?? '—'}</td>
                    <td style={{ padding: '4px 6px', color: e.by ? undefined : MUTED }}>{e.by ?? 'System'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      </div>
    </div>
  );
}
