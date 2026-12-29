import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ResizableDrawer } from '../../components/ResizableDrawer';
import { cn } from '../../lib/utils';
import { fmtSen } from '@2990s/shared';
import { otherSos, parcelWeight, shipTo, type Parcel } from '../../vendor/scm/lib/courier-parcels';
import { useCreateDrafts, useRetryDrafts, useSlotChoice, type Booking, type SlotChoice } from '../../vendor/scm/lib/courier-booking';
import { FEE_HINT, FEE_TOTAL, useFeeEstimates } from '../../vendor/scm/lib/spx-fees';
import {
  SIDES, editPlans, itemName, itemsText, linesOf, measured, parcelProblem, plannedParcels, plansFor, plansProblem, shipToReady, slotDay, slotDays, slotHours, slotKey,
  slotsOn, valueOf, warehousesOf, type Measures, type PlanEdit, type ReadySo, type SoPlan,
} from '../../vendor/scm/lib/spx-parcels';
import { serviceConfirm } from '../../vendor/scm/lib/dialog-service';
import { primaryBtn, secondaryBtn } from './fleet/ui';

const LABEL = 'text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted';
const INPUT = 'h-9 rounded-md border bg-surface px-2.5 text-[13px] text-ink outline-none focus:border-primary';
const TH = 'border-b border-border px-3 py-2 text-left text-[11.5px] font-semibold text-ink';
const TD = 'border-b border-border-subtle px-3 py-2 align-top text-[12.5px] text-ink';

export const Drawer = ({ title, onClose, footer, children }: { title: string; onClose: () => void; footer: ReactNode; children: ReactNode }) => createPortal(
  <ResizableDrawer onClose={onClose} title={title} ariaLabel={title} storageKey="spx-orders-width" defaultWidth={720} minWidth={560} footer={<div className="flex items-center justify-end gap-2">{footer}</div>}>
    <div className="space-y-3 p-4">{children}</div>
  </ResizableDrawer>, document.body);

export const RedBox = ({ children }: { children: ReactNode }) => (
  <div role="alert" className="rounded-md border border-err/30 bg-err/5 px-3 py-2 text-[12.5px] leading-relaxed text-err">{children}</div>
);

function MeasureInputs({ name, value, onChange, badWeight }: { name: string; value: Measures; onChange: (to: Partial<Measures>) => void; badWeight: boolean }) {
  return (
    <>
      <label className="block">
        <span className={LABEL}>Weight (kg)</span>
        <input inputMode="decimal" value={value.kg} placeholder="0.00" aria-label={`Weight of ${name} (kg)`} onChange={(e) => onChange({ kg: e.target.value })} className={cn(INPUT, 'mt-1 block w-24', badWeight ? 'border-err' : 'border-border')} />
      </label>
      <div>
        <span className={LABEL}>Size (cm), optional</span>
        <div className="mt-1 flex items-center gap-1 text-[12px] text-ink-muted">
          {SIDES.map((side, i) => (
            <span key={side} className="flex items-center gap-1">
              {i > 0 && 'x'}
              <input inputMode="decimal" value={value.size[i]} placeholder={side.charAt(0)} aria-label={`${side} of ${name} (cm)`} className={cn(INPUT, 'w-14 border-border text-center')}
                onChange={(e) => onChange({ size: [0, 1, 2].map((k) => (k === i ? e.target.value : value.size[k]!)) as [string, string, string] })} />
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

function SoCard({ plan, edit }: { plan: SoPlan; edit: (e: PlanEdit) => void }) {
  const { so, parcels } = plan;
  return (
    <section aria-label={so.soNumber} className="rounded-lg border border-border bg-surface p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-mono text-[13px] font-semibold text-ink">{so.soNumber}</span><b className="text-[14px] text-ink">{so.customerName}</b>
        <span className="ml-auto flex flex-wrap gap-1">{warehousesOf(so.lines).map((w) => <span key={w} className="rounded-full bg-surface-dim px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-secondary">From {w}</span>)}</span>
      </div>
      {so.lines.map((l) => (
        <label key={l.soItemId} className="flex items-center gap-2 py-1 text-[13px] text-ink">
          <span className="min-w-0 flex-1">{itemName(l)} x{l.qty} <span className="text-ink-muted">- {l.warehouseName}</span></span>
          <span className="text-[12px] text-ink-secondary">In parcel</span>
          <select aria-label={`Parcel of ${itemName(l)}`} className={cn(INPUT, 'border-border')} value={parcels.find((p) => p.lineIds.includes(l.soItemId))?.key}
            onChange={(e) => edit({ t: 'move', soNumber: so.soNumber, soItemId: l.soItemId, to: Number(e.target.value) })}>
            {parcels.map((p, i) => <option key={p.key} value={p.key}>{i + 1}</option>)}
          </select>
        </label>
      ))}
      {parcels.map((p, i) => {
        const problem = parcelProblem(so, p);
        const name = `parcel ${i + 1} of ${so.soNumber}`;
        return (
          <div key={p.key} className="mt-2 flex flex-wrap items-end gap-3 border-t border-border-subtle pt-3">
            <div className="min-w-[150px] flex-1 self-center text-[13px]"><b className="text-ink">Parcel {i + 1} of {parcels.length}</b><div className="text-[12px] text-ink-secondary">{itemsText(linesOf(so, p)) || 'No items'}</div></div>
            <MeasureInputs name={name} value={p} badWeight={problem?.startsWith('Weight') === true} onChange={(to) => edit({ t: 'measure', soNumber: so.soNumber, key: p.key, to })} />
            <div className="w-[150px] self-center text-[12px] font-semibold text-err">
              {problem}
              {p.lineIds.length === 0 && <button type="button" className={cn(secondaryBtn, 'mt-1 block')} onClick={() => edit({ t: 'remove', soNumber: so.soNumber, key: p.key })}>Remove</button>}
            </div>
          </div>
        );
      })}
      <button type="button" className="mt-3 text-[12.5px] font-semibold text-primary underline" onClick={() => edit({ t: 'add', soNumber: so.soNumber })}>+ Add parcel</button>
    </section>
  );
}

function SlotFields({ choice, locked }: { choice: SlotChoice; locked: boolean }) {
  const { slots, slot } = choice;
  if (choice.loading) return <p className="text-[12.5px] text-ink-muted">Asking SPX for pickup slots...</p>;
  if (slot === null) return <RedBox><b>No pickup slot.</b> {choice.problem} <button type="button" className="font-semibold underline" onClick={choice.reload}>Ask again</button></RedBox>;
  return (
    <div>
      <div className="flex flex-wrap gap-3">
        <label><span className={LABEL}>Pickup date</span>
          <select className={cn(INPUT, 'mt-1 block border-border')} disabled={locked} value={slotDay(slot)} onChange={(e) => choice.pickDay(e.target.value)}>{slotDays(slots).map((d) => <option key={d}>{d}</option>)}</select></label>
        <label><span className={LABEL}>Pickup time slot (from SPX)</span>
          <select className={cn(INPUT, 'mt-1 block border-border')} disabled={locked} value={slotKey(slot)} onChange={(e) => choice.pick(e.target.value)}>{slotsOn(slots, slotDay(slot)).map((s) => <option key={slotKey(s)} value={slotKey(s)}>{slotHours(s)}</option>)}</select></label>
      </div>
      {choice.pickedIsGone && <p role="alert" className="mt-1.5 text-[12.5px] font-semibold text-err">SPX no longer offers the slot you picked. The earliest one is picked now, please check it.</p>}
      <p className="mt-1.5 text-[12px] text-ink-muted">Pre-filled with the earliest slot SPX offers. The person creating the order picks the slot.</p>
    </div>
  );
}

const Table = ({ head, children }: { head: string[]; children: ReactNode }) => (
  <div className="overflow-x-auto rounded-lg border border-border"><table className="w-full border-separate border-spacing-0"><thead><tr>{head.map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
);

/** Create SPX Orders in two steps: check the parcels, then pick the pickup slot and book. */
export function CreateSpxOrders({ sos, booking, onClose, onCreated }: { sos: readonly ReadySo[]; booking: Booking; onClose: () => void; onCreated: () => void }) {
  const [plans, setPlans] = useState(() => plansFor(sos));
  const [step, setStep] = useState<1 | 2>(1);
  const choice = useSlotChoice(step === 2);
  const fee = useFeeEstimates(plans, step === 2);
  const { create, creating, error, unsure } = useCreateDrafts(booking.book, onCreated);
  const problem = plansProblem(plans);
  const parcels = plannedParcels(plans);
  const close = async () => {
    if (creating) return;
    const typed = parcels.some(({ plan }) => plan.kg !== '');
    if (typed && !await serviceConfirm({ title: 'Close without creating?', body: 'The weights you keyed in will be lost.', confirmLabel: 'Close' })) return;
    onClose();
  };
  if (step === 1) {
    return (
      <Drawer title="Create SPX Orders - parcels" onClose={() => void close()} footer={<>
        <span className="mr-auto text-[12px] text-ink-secondary">{problem}</span>
        <button type="button" className={secondaryBtn} onClick={() => void close()}>Cancel</button>
        <button type="button" className={primaryBtn} disabled={problem !== null} onClick={() => setStep(2)}>Next: pickup and fee</button>
      </>}>
        <div className={LABEL}>Step 1 of 2 - check the parcels. One parcel = one postage DO = one SPX order.</div>
        {plans.map((p) => <SoCard key={p.so.soNumber} plan={p} edit={(e) => setPlans((was) => editPlans(was, e))} />)}
        <p className="text-[12px] text-ink-muted">Weight over 0.1 and up to 30 kg, each side at most 125 cm, size can be left empty. All items of one parcel must be in the same warehouse.</p>
      </Drawer>
    );
  }
  const { slot } = choice;
  return (
    <Drawer title="Create SPX Orders - pickup and fee" onClose={() => void close()} footer={<>
      <button type="button" className={secondaryBtn} disabled={creating || unsure} onClick={() => setStep(1)}>Back</button>
      <button type="button" className={primaryBtn} disabled={creating || slot === null} onClick={() => create({ plans, slot: slot! })}>{creating ? 'Creating...' : `Create SPX Orders (${parcels.length})`}</button>
    </>}>
      <div className={LABEL}>Step 2 of 2 - pickup slot and estimated fee. SPX is booked only when you press Create SPX Orders.</div>
      <SlotFields choice={choice} locked={creating} />
      {error && <RedBox><b>{unsure ? 'We do not know yet whether the postage DOs were made.' : 'Nothing was created.'}</b> {error.message}</RedBox>}
      <Table head={['Parcel', 'Ship to', 'From', 'Weight', 'Value', 'Est. fee']}>
        {parcels.map(({ so, plan, place }, i) => {
          const lines = linesOf(so, plan);
          const m = measured(plan);
          return (
            <tr key={`${so.soNumber}-${plan.key}`}>
              <td className={TD}><span className="font-mono font-semibold">{so.soNumber}</span><div className="text-[11.5px] text-ink-muted">{place}</div></td>
              <td className={TD}>{shipToReady(so)}</td><td className={TD}>{warehousesOf(lines).join(', ')}</td>
              <td className={TD}>{'problem' in m ? '-' : `${(m.weightG / 1000).toFixed(2)} kg`}</td><td className={TD}>{fmtSen(valueOf(lines))}</td>
              <td className={TD}><span className={fee.parcels[i]?.missing ? 'text-err' : undefined}>{fee.parcels[i]?.text}</span></td>
            </tr>
          );
        })}
      </Table>
      <p className="flex flex-wrap justify-between gap-2 text-[13px] font-semibold text-ink">
        <span>{parcels.length} parcel{parcels.length === 1 ? '' : 's'}, {plans.length} SO{plans.length === 1 ? '' : 's'}</span><span>{FEE_TOTAL} {fee.total}</span>
      </p>
      {fee.note && <p role="status" className={cn('text-[12.5px]', fee.again ? 'text-err' : 'text-ink-muted')}>{fee.note} {fee.again && <button type="button" className="font-semibold underline" disabled={creating} onClick={fee.again}>Ask again</button>}</p>}
      <div className="rounded-md border border-primary/30 bg-primary-soft px-3 py-2 text-[12.5px] leading-relaxed text-primary-ink">
        <b>After you press Create SPX Orders:</b><br />The system makes a draft postage DO for each parcel, then books the SPX order.<br />
        SPX accepts: the DO is Confirmed, the stock goes out, and the tracking number is saved on the DO.<br />SPX refuses: the draft postage DO is kept and the reason is shown on the row.
      </div>
      <p className="text-[12px] text-ink-muted">{FEE_HINT}</p>
    </Drawer>
  );
}

/** Books draft postage DOs again, with a pickup slot, and with the weight when it was never saved. */
export function RetrySpxOrders({ parcels, booking, onClose }: { parcels: readonly Parcel[]; booking: Booking; onClose: () => void }) {
  const choice = useSlotChoice(true);
  const [measures, setMeasures] = useState<ReadonlyMap<string, Measures>>(() => new Map(parcels.filter((p) => p.weightG === null).map((p) => [p.doId, { kg: '', size: ['', '', ''] as const }])));
  const { send, sending, error } = useRetryDrafts(booking.book, onClose);
  const wrong = [...measures.values()].some((m) => 'problem' in measured(m));
  const { slot } = choice;
  return (
    <Drawer title="Retry SPX orders" onClose={() => { if (!sending) onClose(); }} footer={<>
      <button type="button" className={secondaryBtn} disabled={sending} onClick={onClose}>Cancel</button>
      <button type="button" className={primaryBtn} disabled={sending || slot === null || wrong} onClick={() => send({ parcels, measures, slot: slot! })}>{sending ? 'Sending...' : `Book again (${parcels.length})`}</button>
    </>}>
      <div className={LABEL}>The same draft postage DOs are used. A DO never gets two SPX orders.</div>
      <SlotFields choice={choice} locked={sending} />
      {slot === null && !choice.loading && (
        <button type="button" className={secondaryBtn} onClick={() => { booking.tryAgainNow(parcels.map((p) => p.doId)); onClose(); }}>Finish orders SPX already has</button>
      )}
      {error && <RedBox><b>Not sent.</b> {error.message}</RedBox>}
      <Table head={['Parcel', 'Ship to', 'Weight', 'Last result']}>
        {parcels.map((p) => {
          const typed = measures.get(p.doId);
          const m = typed && measured(typed);
          return (
            <tr key={p.doId}>
              <td className={TD}><span className="font-mono font-semibold">{p.doNumber}</span><div className="text-[11.5px] text-ink-muted">{otherSos(p, null).join(', ')}</div></td>
              <td className={TD}>{p.customerName}<div className="text-[11.5px] text-ink-muted">{shipTo(p)}</div></td>
              <td className={TD}>{typed && m ? <><MeasureInputs name={p.doNumber} value={typed} badWeight={'problem' in m} onChange={(to) => setMeasures((was) => new Map(was).set(p.doId, { ...typed, ...to }))} />{'problem' in m && <div className="mt-1 text-[11.5px] font-semibold text-err">{m.problem}</div>}</> : parcelWeight(p).text}</td>
              <td className={TD}><span className="text-err">{p.lastError?.message ?? '-'}</span></td>
            </tr>
          );
        })}
      </Table>
    </Drawer>
  );
}
