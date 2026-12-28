import { useState } from 'react';
import { parcelPill, type Parcel } from '../vendor/scm/lib/courier-parcels';
import { CANCEL_ONE_ONLY, CANCEL_STEPS, REASON_MAX, canCancelParcel, useCancelParcel } from '../vendor/scm/lib/courier-cancel';
import type { ParcelTicks } from '../vendor/scm/lib/courier-ticks';
import { Sheet } from './MobileSpxOrders';

const RED = 'var(--red, #b8331f)';
const LINK = { background: 'none', border: 0, padding: 0, minHeight: 32, color: 'var(--mut)', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit', textDecoration: 'underline' } as const;

function CancelSheet({ parcel, onClose, onAnswered }: { parcel: Parcel; onClose: () => void; onAnswered: () => void }) {
  const [reason, setReason] = useState('');
  const { cancel, cancelling } = useCancelParcel(onAnswered);
  const stop = cancelling || reason.trim() === '';
  return (
    <Sheet title="Cancel SPX order" onClose={() => { if (!cancelling) onClose(); }} footer={<>
      <button type="button" className="btn-ghost" style={{ flex: 1 }} disabled={cancelling} onClick={onClose}>Keep the order</button>
      <button type="button" className="btn" style={{ flex: 1, background: RED, ...(stop ? { opacity: 0.5 } : {}) }} disabled={stop} onClick={() => cancel({ parcel, reason })}>{cancelling ? 'Asking SPX...' : 'Cancel SPX order'}</button>
    </>}>
      <div style={{ fontSize: 13, lineHeight: 1.6 }}>
        <b>{parcel.doNumber}</b>, {parcelPill(parcel).text}
        <div>{[...parcel.soNumbers, parcel.customerName].join(', ')}</div>
        <div style={{ color: 'var(--mut)' }}>Tracking No. {parcel.trackingNo}</div>
      </div>
      <label className="fld"><span className="fld-l">Reason (required)</span>
        <textarea className="fld-i" rows={3} maxLength={REASON_MAX} value={reason} disabled={cancelling} placeholder="Why is this order cancelled?" style={{ height: 'auto', padding: 10 }} onChange={(e) => setReason(e.target.value)} /></label>
      <div style={{ border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px', fontSize: 12.5, lineHeight: 1.5, color: '#7a4f1f' }}>
        <b>What happens:</b><ol style={{ margin: 0, paddingLeft: 18, listStyle: 'decimal' }}>{CANCEL_STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
      </div>
    </Sheet>
  );
}

/** The bar at the bottom of the phone while parcels are ticked. The twin of pages/scm-v2/ParcelActions.tsx. */
export function MobileParcelActionBar({ ticks }: { ticks: ParcelTicks }) {
  const [cancelling, setCancelling] = useState<Parcel | null>(null);
  const { selected } = ticks;
  const one = selected.length === 1 && canCancelParcel(selected[0]!) ? selected[0]! : null;
  return (
    <>
      {selected.length > 0 && (
        <footer style={{ borderTop: '1px solid var(--line)', background: 'var(--card)', padding: '8px 14px calc(12px + env(safe-area-inset-bottom))' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5, fontWeight: 700 }}>
            {selected.length} selected<button type="button" style={LINK} onClick={ticks.clear}>Clear</button>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-ghost" style={{ flex: 1, color: RED, ...(one === null ? { opacity: 0.5 } : {}) }} disabled={one === null} onClick={() => setCancelling(one)}>Cancel SPX order</button>
          </div>
          {one === null && <div style={{ fontSize: 11.5, color: 'var(--mut)', marginTop: 6 }}>{CANCEL_ONE_ONLY}</div>}
        </footer>
      )}
      {cancelling && <CancelSheet parcel={cancelling} onClose={() => setCancelling(null)} onAnswered={() => { setCancelling(null); ticks.clear(); }} />}
    </>
  );
}
