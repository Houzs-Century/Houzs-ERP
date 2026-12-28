import { useState } from 'react';
import { parcelPill, type Parcel } from '../../vendor/scm/lib/courier-parcels';
import { CANCEL_ONE_ONLY, CANCEL_STEPS, REASON_MAX, canCancelParcel, useCancelParcel } from '../../vendor/scm/lib/courier-cancel';
import type { ParcelTicks } from '../../vendor/scm/lib/courier-ticks';
import { Drawer } from './SpxOrderDrawers';
import { dangerBtn, secondaryBtn } from './fleet/ui';

function CancelSpxOrder({ parcel, onClose, onAnswered }: { parcel: Parcel; onClose: () => void; onAnswered: () => void }) {
  const [reason, setReason] = useState('');
  const { cancel, cancelling } = useCancelParcel(onAnswered);
  const facts = [
    ['Postage DO', <b key="do" className="font-mono">{parcel.doNumber}</b>],
    ['SO', [...parcel.soNumbers, parcel.customerName].join(', ')],
    ['Tracking No.', <span key="no" className="font-mono text-[#d23c1d]">{parcel.trackingNo}</span>],
    ['Status', parcelPill(parcel).text],
  ] as const;
  return (
    <Drawer title="Cancel SPX order" onClose={() => { if (!cancelling) onClose(); }} footer={<>
      <button type="button" className={secondaryBtn} disabled={cancelling} onClick={onClose}>Keep the order</button>
      <button type="button" className="h-9 rounded-md bg-err px-4 text-[13px] font-semibold text-white disabled:opacity-50" disabled={cancelling || reason.trim() === ''} onClick={() => cancel({ parcel, reason })}>{cancelling ? 'Asking SPX...' : 'Cancel SPX order'}</button>
    </>}>
      <dl className="grid grid-cols-[110px_1fr] gap-y-1.5 text-[13px] text-ink">
        {facts.map(([label, value]) => <div key={label} className="contents"><dt className="text-ink-muted">{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <label className="block text-[12px] font-semibold text-ink">Reason (required)
        <textarea value={reason} maxLength={REASON_MAX} rows={3} disabled={cancelling} onChange={(e) => setReason(e.target.value)} placeholder="Why is this order cancelled?"
          className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-2 text-[13px] font-normal text-ink outline-none focus:border-primary" />
      </label>
      <div className="rounded-md border border-warning-text/30 bg-warning-bg px-3 py-2 text-[12.5px] leading-relaxed text-warning-text">
        <b>What happens:</b><ol className="list-decimal pl-5">{CANCEL_STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
      </div>
    </Drawer>
  );
}

/** The bar under the list while parcels are ticked. */
export function ParcelActionBar({ ticks }: { ticks: ParcelTicks }) {
  const [cancelling, setCancelling] = useState<Parcel | null>(null);
  const { selected } = ticks;
  const one = selected.length === 1 && canCancelParcel(selected[0]!) ? selected[0]! : null;
  return (
    <>
      {selected.length > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto mt-3 flex w-fit items-center gap-4 rounded-lg border border-border bg-surface px-4 py-2.5 shadow-slab">
          <span className="text-[13px] font-semibold text-ink">{selected.length} selected</span>
          <button type="button" className={dangerBtn} disabled={one === null} title={one === null ? CANCEL_ONE_ONLY : undefined} onClick={() => setCancelling(one)}>Cancel SPX order</button>
          <button type="button" className="text-[12.5px] font-semibold text-ink-secondary underline" onClick={ticks.clear}>Clear</button>
        </div>
      )}
      {cancelling && <CancelSpxOrder parcel={cancelling} onClose={() => setCancelling(null)} onAnswered={() => { setCancelling(null); ticks.clear(); }} />}
    </>
  );
}
