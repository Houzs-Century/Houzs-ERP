import { useState } from 'react';
import { parcelPill, type Parcel } from '../vendor/scm/lib/courier-parcels';
import { CANCEL_FORM, CANCEL_ONE_ONLY, REASON_MAX, canCancelParcel, useCancelParcel, type ReasonForm } from '../vendor/scm/lib/courier-cancel';
import { MARK_FORM, useMarkPickedUp } from '../vendor/scm/lib/courier-mark-picked-up';
import { LABELS_MAX, TOO_MANY_LABELS, canPrintLabel, labelWords, useShowResult, type LabelPrinting } from '../vendor/scm/lib/courier-labels';
import type { ParcelTicks } from '../vendor/scm/lib/courier-ticks';
import { Sheet } from './MobileSpxOrders';

const RED = 'var(--red, #b8331f)';
const LINK = { background: 'none', border: 0, padding: 0, minHeight: 32, color: 'var(--mut)', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit', textDecoration: 'underline' } as const;

function ReasonSheet({ form, parcel, busy, onClose, onSend }: { form: ReasonForm; parcel: Parcel; busy: boolean; onClose: () => void; onSend: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const stop = busy || reason.trim() === '';
  return (
    <Sheet title={form.title} onClose={() => { if (!busy) onClose(); }} footer={<>
      <button type="button" className="btn-ghost" style={{ flex: 1 }} disabled={busy} onClick={onClose}>{form.keep}</button>
      <button type="button" className="btn" style={{ flex: 1, ...(form.danger ? { background: '#b23a3a' } : {}), ...(stop ? { opacity: 0.5 } : {}) }} disabled={stop} onClick={() => onSend(reason)}>{busy ? form.busy : form.act}</button>
    </>}>
      <div style={{ fontSize: 13, lineHeight: 1.6 }}>
        <b>{parcel.doNumber}</b>, {parcelPill(parcel).text}
        <div>{[...parcel.soNumbers, parcel.customerName].join(', ')}</div>
        <div style={{ color: 'var(--mut)' }}>Tracking No. {parcel.trackingNo}</div>
      </div>
      <label className="fld"><span className="fld-l">{form.label}</span>
        <textarea className="fld-i" rows={3} maxLength={REASON_MAX} value={reason} disabled={busy} placeholder={form.placeholder} style={{ height: 'auto', padding: 10 }} onChange={(e) => setReason(e.target.value)} /></label>
      <div style={{ border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px', fontSize: 12.5, lineHeight: 1.5, color: 'var(--hz-dk-warning-text, #7a4f1f)' }}>
        <b>What happens:</b><ol style={{ margin: 0, paddingLeft: 18, listStyle: 'decimal' }}>{form.steps.map((s) => <li key={s}>{s}</li>)}</ol>
      </div>
    </Sheet>
  );
}

function CancelSheet({ parcel, onClose, onAnswered, onMaybeCancelled }: { parcel: Parcel; onClose: () => void; onAnswered: () => void; onMaybeCancelled: (doId: string) => void }) {
  const { cancel, cancelling } = useCancelParcel({ onAnswered, onMaybeCancelled });
  return <ReasonSheet form={CANCEL_FORM} parcel={parcel} busy={cancelling} onClose={onClose} onSend={(reason) => cancel({ parcel, reason })} />;
}

export function MobileMarkPickedUp({ parcel, onClose, onAnswered }: { parcel: Parcel; onClose: () => void; onAnswered: () => void }) {
  const { mark, marking } = useMarkPickedUp(onAnswered);
  return <ReasonSheet form={MARK_FORM} parcel={parcel} busy={marking} onClose={onClose} onSend={(reason) => mark({ parcel, reason })} />;
}

/** What the last press of Print labels gave. The twin of the desktop's box. */
export function MobileLabelResult({ printing }: { printing: LabelPrinting }) {
  const box = useShowResult(printing.labels);
  if (printing.labels === null) return null;
  const { title, hint, buttons, problems } = labelWords(printing.labels);
  return (
    <div ref={box} role="status" style={{ border: `1px solid ${problems.length > 0 ? 'var(--hz-dk-accent, #a16a2e)' : 'var(--teal)'}`, borderRadius: 12, background: 'var(--card)', padding: '11px 12px', marginBottom: 10, fontSize: 12.5, lineHeight: 1.5 }}>
      <b>{title}</b>
      {hint && <div>{hint}</div>}
      {problems.map((p) => <div key={p.doId} style={{ color: 'var(--hz-dk-warning-text, #7a4f1f)' }}><b>{p.name}</b>: {p.text}</div>)}
      <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 18 }}>
        {buttons.map((name, i) => <button key={name} type="button" style={{ ...LINK, color: 'var(--teal)' }} onClick={() => printing.printFile(i)}>{name}</button>)}
        <button type="button" style={LINK} onClick={printing.clear}>Close</button>
      </div>
    </div>
  );
}

/** The bar at the bottom of the phone while parcels are ticked. The twin of pages/scm-v2/ParcelActions.tsx. */
export function MobileParcelActionBar({ ticks, printing }: { ticks: ParcelTicks; printing: LabelPrinting }) {
  const [cancelling, setCancelling] = useState<Parcel | null>(null);
  const { selected } = ticks;
  const one = selected.length === 1 && canCancelParcel(selected[0]!) ? selected[0]! : null;
  const labels = selected.filter(canPrintLabel);
  const tooMany = labels.length > LABELS_MAX;
  const stop = printing.printing || labels.length === 0 || tooMany;
  return (
    <>
      {selected.length > 0 && (
        <footer style={{ borderTop: '1px solid var(--line)', background: 'var(--card)', padding: '8px 14px calc(12px + env(safe-area-inset-bottom))' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5, fontWeight: 700 }}>
            {selected.length} selected<button type="button" style={LINK} onClick={ticks.clear}>Clear</button>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn-ghost" style={{ flex: 1, color: RED, ...(one === null || printing.printing ? { opacity: 0.5 } : {}) }} disabled={one === null || printing.printing} onClick={() => setCancelling(one)}>Cancel SPX order</button>
            <button type="button" className="btn" style={{ flex: 1, ...(stop ? { opacity: 0.5 } : {}) }} disabled={stop} onClick={() => printing.print(labels.map((p) => p.doId))}>{printing.printing ? 'Getting labels...' : `Print labels (${labels.length})`}</button>
          </div>
          {tooMany && <div style={{ fontSize: 11.5, color: RED, marginTop: 6 }}>{TOO_MANY_LABELS}</div>}
          {one === null && <div style={{ fontSize: 11.5, color: 'var(--mut)', marginTop: 6 }}>{CANCEL_ONE_ONLY}</div>}
        </footer>
      )}
      {cancelling && <CancelSheet parcel={cancelling} onClose={() => setCancelling(null)} onMaybeCancelled={printing.forgetFilesWith} onAnswered={() => { setCancelling(null); ticks.clear(); }} />}
    </>
  );
}
