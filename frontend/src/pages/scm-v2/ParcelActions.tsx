import { useState } from 'react';
import { parcelPill, type Parcel } from '../../vendor/scm/lib/courier-parcels';
import { CANCEL_FORM, CANCEL_ONE_ONLY, REASON_MAX, canCancelParcel, useCancelParcel, type ReasonForm } from '../../vendor/scm/lib/courier-cancel';
import { MARK_FORM, useMarkPickedUp } from '../../vendor/scm/lib/courier-mark-picked-up';
import { LABELS_MAX, TOO_MANY_LABELS, canPrintLabel, labelWords, useShowResult, type LabelPrinting } from '../../vendor/scm/lib/courier-labels';
import type { ParcelTicks } from '../../vendor/scm/lib/courier-ticks';
import { Drawer } from './SpxOrderDrawers';
import { cn } from '../../lib/utils';
import { dangerBtn, primaryBtn, secondaryBtn } from './fleet/ui';

function ReasonDrawer({ form, parcel, busy, onClose, onSend }: { form: ReasonForm; parcel: Parcel; busy: boolean; onClose: () => void; onSend: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const facts = [
    ['Postage DO', <b key="do" className="font-mono">{parcel.doNumber}</b>],
    ['SO', [...parcel.soNumbers, parcel.customerName].join(', ')],
    ['Tracking No.', <span key="no" className="font-mono text-[#d23c1d]">{parcel.trackingNo}</span>],
    ['Status', parcelPill(parcel).text],
  ] as const;
  return (
    <Drawer title={form.title} onClose={() => { if (!busy) onClose(); }} footer={<>
      <button type="button" className={secondaryBtn} disabled={busy} onClick={onClose}>{form.keep}</button>
      <button type="button" className={form.danger ? 'h-9 rounded-md bg-err px-4 text-[13px] font-semibold text-white disabled:opacity-50' : primaryBtn} disabled={busy || reason.trim() === ''} onClick={() => onSend(reason)}>{busy ? form.busy : form.act}</button>
    </>}>
      <dl className="grid grid-cols-[110px_1fr] gap-y-1.5 text-[13px] text-ink">
        {facts.map(([label, value]) => <div key={label} className="contents"><dt className="text-ink-muted">{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <label className="block text-[12px] font-semibold text-ink">{form.label}
        <textarea value={reason} maxLength={REASON_MAX} rows={3} disabled={busy} onChange={(e) => setReason(e.target.value)} placeholder={form.placeholder}
          className="mt-1 block w-full rounded-md border border-border bg-surface px-3 py-2 text-[13px] font-normal text-ink outline-none focus:border-primary" />
      </label>
      <div className="rounded-md border border-warning-text/30 bg-warning-bg px-3 py-2 text-[12.5px] leading-relaxed text-warning-text">
        <b>What happens:</b><ol className="list-decimal pl-5">{form.steps.map((s) => <li key={s}>{s}</li>)}</ol>
      </div>
    </Drawer>
  );
}

function CancelSpxOrder({ parcel, onClose, onAnswered, onMaybeCancelled }: { parcel: Parcel; onClose: () => void; onAnswered: () => void; onMaybeCancelled: (doId: string) => void }) {
  const { cancel, cancelling } = useCancelParcel({ onAnswered, onMaybeCancelled });
  return <ReasonDrawer form={CANCEL_FORM} parcel={parcel} busy={cancelling} onClose={onClose} onSend={(reason) => cancel({ parcel, reason })} />;
}

export function MarkPickedUp({ parcel, onClose, onAnswered }: { parcel: Parcel; onClose: () => void; onAnswered: () => void }) {
  const { mark, marking } = useMarkPickedUp(onAnswered);
  return <ReasonDrawer form={MARK_FORM} parcel={parcel} busy={marking} onClose={onClose} onSend={(reason) => mark({ parcel, reason })} />;
}

/** What the last press of Print labels gave. It stays above the list until staff close it. */
export function LabelResultBox({ printing }: { printing: LabelPrinting }) {
  const box = useShowResult(printing.labels);
  if (printing.labels === null) return null;
  const { title, hint, buttons, problems } = labelWords(printing.labels);
  return (
    <div ref={box} role="status" className={cn('rounded-md border px-3 py-2 text-[12.5px] leading-relaxed', problems.length > 0 ? 'border-warning-text/30 bg-warning-bg text-warning-text' : 'border-synced/30 bg-synced/10 text-synced')}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1"><b>{title}</b>{hint && <div>{hint}</div>}</div>
        {buttons.map((name, i) => <button key={name} type="button" className={secondaryBtn} onClick={() => printing.printFile(i)}>{name}</button>)}
        <button type="button" className={secondaryBtn} onClick={printing.clear}>Close</button>
      </div>
      {problems.length > 0 && <ul className="mt-1 list-disc pl-5">{problems.map((p) => <li key={p.doId}><b className="font-mono">{p.name}</b>: {p.text}</li>)}</ul>}
    </div>
  );
}

/** The bar under the list while parcels are ticked. */
export function ParcelActionBar({ ticks, printing }: { ticks: ParcelTicks; printing: LabelPrinting }) {
  const [cancelling, setCancelling] = useState<Parcel | null>(null);
  const { selected } = ticks;
  const one = selected.length === 1 && canCancelParcel(selected[0]!) ? selected[0]! : null;
  const labels = selected.filter(canPrintLabel);
  const tooMany = labels.length > LABELS_MAX;
  return (
    <>
      {selected.length > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto mt-3 flex w-fit items-center gap-4 rounded-lg border border-border bg-surface px-4 py-2.5 shadow-slab">
          <span className="text-[13px] font-semibold text-ink">{selected.length} selected</span>
          <button type="button" className={dangerBtn} disabled={one === null || printing.printing} title={one === null ? CANCEL_ONE_ONLY : undefined} onClick={() => setCancelling(one)}>Cancel SPX order</button>
          <button type="button" className={primaryBtn} disabled={printing.printing || labels.length === 0 || tooMany} title={tooMany ? TOO_MANY_LABELS : undefined} onClick={() => printing.print(labels.map((p) => p.doId))}>{printing.printing ? 'Getting labels...' : `Print labels (${labels.length})`}</button>
          <button type="button" className="text-[12.5px] font-semibold text-ink-secondary underline" onClick={ticks.clear}>Clear</button>
        </div>
      )}
      {cancelling && <CancelSpxOrder parcel={cancelling} onClose={() => setCancelling(null)} onMaybeCancelled={printing.forgetFilesWith} onAnswered={() => { setCancelling(null); ticks.clear(); }} />}
    </>
  );
}
