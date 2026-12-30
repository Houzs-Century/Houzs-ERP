import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ResizableDrawer } from '../../components/ResizableDrawer';
import { cn } from '../../lib/utils';
import { fmtSen } from '@2990s/shared';
import { otherSos, parcelWeight, shipTo, type Parcel } from '../../vendor/scm/lib/courier-parcels';
import { useCreateForm, useRetryDrafts, useSlotChoice, type Booking, type SlotChoice } from '../../vendor/scm/lib/courier-booking';
import { FEE_HINT, FEE_TOTAL } from '../../vendor/scm/lib/spx-fees';
import {
  ONE_PLACE, SHARE_HINT, SIDES, addressLines, canShare, goodsIn, itemName, itemsText, measured, parcelChoices, parcelOf, parcelWords, plannedParcels, plansProblem, shipToReady, slotDay, slotDays, slotHours, slotKey,
  slotsOn, valueOf, warehousesOf, type AddressQuestion, type Measures, type PlanEdit, type ReadySo, type SoPlan,
} from '../../vendor/scm/lib/spx-parcels';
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

const NOTE = { filled: 'text-primary', typed: 'text-ink-muted', missing: 'text-err' } as const;

function SoCard({ plan, plans, edit }: { plan: SoPlan; plans: readonly SoPlan[]; edit: (e: PlanEdit) => void }) {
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
          <select aria-label={`Parcel of ${itemName(l)}`} className={cn(INPUT, 'border-border')} value={parcelOf(plans, l.soItemId)}
            onChange={(e) => edit({ t: 'move', soItemId: l.soItemId, to: Number(e.target.value) })}>
            {parcelChoices(plans, plan, l).map(({ to, label }) => <option key={to} value={to}>{label}</option>)}
          </select>
        </label>
      ))}
      {parcels.map((p, i) => {
        const { problem, badWeight, note } = parcelWords(plans, p);
        const name = `parcel ${i + 1} of ${so.soNumber}`;
        return (
          <div key={p.key} className="mt-2 flex flex-wrap items-end gap-3 border-t border-border-subtle pt-3">
            <div className="min-w-[150px] flex-1 self-center text-[13px]"><b className="text-ink">Parcel {i + 1} of {parcels.length}</b>{p.lineIds.length === 0 && <div className="text-[12px] text-ink-secondary">No items</div>}
              {goodsIn(plans, p).map((g, _, all) => <div key={g.so.soNumber} className="text-[12px] text-ink-secondary">{all.length > 1 && `${g.so.soNumber}: `}{itemsText(g.lines)}</div>)}</div>
            <MeasureInputs name={name} value={p} badWeight={badWeight} onChange={(to) => edit({ t: 'measure', key: p.key, to })} />
            <div className="w-[150px] self-center text-[12px] font-semibold text-err">
              {problem}
              {p.lineIds.length === 0 && <button type="button" className={cn(secondaryBtn, 'mt-1 block')} onClick={() => edit({ t: 'remove', key: p.key })}>Remove</button>}
            </div>
            {note && <div className={cn('basis-full text-right text-[11.5px] font-semibold', NOTE[note.tone])}>{note.text}</div>}
          </div>
        );
      })}
      {parcels.length === 0 && <p className="mt-2 text-[12px] text-ink-muted">No parcel of its own.</p>}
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

function OnePlace({ question, onPick, onNo, onClose }: { question: AddressQuestion; onPick: (soNumber: string) => void; onNo: () => void; onClose: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <Drawer title={ONE_PLACE.title} onClose={onClose} footer={<>
      <button type="button" className={secondaryBtn} onClick={onNo}>{ONE_PLACE.no}</button>
      <button type="button" className={primaryBtn} disabled={picked === null} onClick={() => onPick(picked!)}>{ONE_PLACE.yes}</button>
    </>}>
      <div role="alert" className="rounded-md border border-warning-text/30 bg-warning-bg px-3 py-2 text-[12.5px] leading-relaxed text-warning-text"><b>Nothing was created yet.</b> {ONE_PLACE.why}</div>
      <p className="text-[12.5px] text-ink-secondary">{question.items}</p>
      <fieldset className="space-y-2">
        <legend className={cn(LABEL, 'mb-2')}>{ONE_PLACE.ask}</legend>
        {question.addresses.map((a) => (
          <label key={a.soNumber} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-[13px] text-ink', picked === a.soNumber ? 'border-primary bg-primary-soft' : 'border-border')}>
            <input type="radio" name="parcel-address" className="mt-1" aria-label={`Use the address of ${a.soNumber}`} checked={picked === a.soNumber} onChange={() => setPicked(a.soNumber)} />
            <span><span className="font-mono font-semibold">{a.soNumber}</span><br /><b>{a.customerName}</b>, {a.phone}{addressLines(a).map((l) => <span key={l} className="block">{l}</span>)}</span>
          </label>
        ))}
      </fieldset>
      <div className="rounded-md border border-primary/30 bg-primary-soft px-3 py-2 text-[12.5px] leading-relaxed text-primary-ink">{ONE_PLACE.effect}</div>
    </Drawer>
  );
}

/** Create SPX Orders in two steps: check the parcels, then pick the pickup slot and book. */
export function CreateSpxOrders({ sos, booking, onClose, onCreated }: { sos: readonly ReadySo[]; booking: Booking; onClose: () => void; onCreated: () => void }) {
  const { plans, step, choice, fee, creating, error, unsure, question, edit, next, back, submit, pickAddressOf, notOnePlace, close } = useCreateForm(sos, booking.book, onClose, onCreated);
  const problem = plansProblem(plans);
  const parcels = plannedParcels(plans);
  if (question) return <OnePlace key={question.key} question={question} onPick={pickAddressOf} onNo={notOnePlace} onClose={() => void close()} />;
  if (step === 1) {
    return (
      <Drawer title="Create SPX Orders - parcels" onClose={() => void close()} footer={<>
        <span className="mr-auto text-[12px] text-ink-secondary">{problem}</span>
        <button type="button" className={secondaryBtn} onClick={() => void close()}>Cancel</button>
        <button type="button" className={primaryBtn} disabled={problem !== null} onClick={next}>Next: pickup and fee</button>
      </>}>
        <div className={LABEL}>Step 1 of 2 - check the parcels. One parcel = one postage DO = one SPX order.</div>
        {plans.map((p) => <SoCard key={p.so.soNumber} plan={p} plans={plans} edit={edit} />)}
        <p className="text-[12px] text-ink-muted">Weight over 0.1 and up to 30 kg, each side at most 125 cm, size can be left empty. You can change every filled number. All items of one parcel must be in the same warehouse.{canShare(plans) && ` ${SHARE_HINT}`}</p>
      </Drawer>
    );
  }
  const { slot } = choice;
  return (
    <Drawer title="Create SPX Orders - pickup and fee" onClose={() => void close()} footer={<>
      <button type="button" className={secondaryBtn} disabled={creating || unsure} onClick={back}>Back</button>
      <button type="button" className={primaryBtn} disabled={creating || slot === null} onClick={submit}>{creating ? 'Creating...' : `Create SPX Orders (${parcels.length})`}</button>
    </>}>
      <div className={LABEL}>Step 2 of 2 - pickup slot and estimated fee. SPX is booked only when you press Create SPX Orders.</div>
      <SlotFields choice={choice} locked={creating} />
      {error && <RedBox><b>{unsure ? 'We do not know yet whether the postage DOs were made.' : 'Nothing was created.'}</b> {error.message}</RedBox>}
      <Table head={['Parcel', 'Ship to', 'From', 'Weight', 'Value', 'Est. fee']}>
        {parcels.map(({ plan, place, sos: inIt, lines, shipTo: to }, i) => {
          const m = measured(plan);
          return (
            <tr key={plan.key}>
              <td className={TD}>{inIt.map((s) => <div key={s.soNumber} className="font-mono font-semibold">{s.soNumber}</div>)}<div className="text-[11.5px] text-ink-muted">{place}</div></td>
              <td className={TD}>{shipToReady(to)}</td><td className={TD}>{warehousesOf(lines).join(', ')}</td>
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
