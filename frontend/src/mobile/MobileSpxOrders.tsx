import { useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { fmtSen } from '@2990s/shared';
import { COURIER_EMPTY, otherSos, parcelWeight, shipTo, type Parcel } from '../vendor/scm/lib/courier-parcels';
import {
  BOOKING_TOO_LONG, bookingWords, correctOnDo, draftResult, ordersWord, useCreateForm, useRetryDrafts, useSlotChoice,
  type Booking, type ReadyTab, type SlotChoice,
} from '../vendor/scm/lib/courier-booking';
import { FEE_HINT, FEE_TOTAL } from '../vendor/scm/lib/spx-fees';
import {
  ADDRESS_TO_UPDATE, ONE_PLACE, SHARE_HINT, SIDES, addressLines, canShare, goodsIn, itemName, itemsText, measured, parcelChoices, parcelOf, parcelWords, plannedParcels, plansProblem, readyAddress, sharedWith, shipToReady, slotDay, slotDays, slotHours, slotKey,
  slotsOn, unlistedWhy, valueOf, warehousesOf, type AddressQuestion, type Measures, type PlanEdit, type ReadySo, type SoPlan,
} from '../vendor/scm/lib/spx-parcels';
import { UPDATE_ADDRESS } from '../vendor/scm/lib/postage-address-update';
import { MOVE_BACK, useMoveBack } from '../vendor/scm/lib/postage-convert';
import { MobileUpdateAddress } from './MobileUpdateAddress';

const RED = 'var(--red, #b8331f)';
const MUTED: CSSProperties = { fontSize: 12, color: 'var(--mut)' };
const LINK: CSSProperties = { background: 'none', border: 0, padding: 0, minHeight: 32, color: 'var(--teal)', fontWeight: 700, fontSize: 13, fontFamily: 'inherit' };
const CARD: CSSProperties = { border: '1px solid var(--line)', borderRadius: 12, background: 'var(--card)', padding: '11px 12px', marginBottom: 10 };
const HINT: CSSProperties = { ...CARD, marginBottom: 0, fontSize: 12.5, lineHeight: 1.5 };

const TONE = { green: { background: 'rgba(17,86,78,.1)', color: '#11564e' }, amber: { background: 'rgba(161,106,46,.1)', color: '#7a4f1f' }, red: { background: 'rgba(184,51,31,.1)', color: RED } };

export const Alert = ({ children }: { children: ReactNode }) => <div role="alert" style={{ ...HINT, color: RED }}>{children}</div>;

export const Sheet = ({ title, onClose, footer, children }: { title: string; onClose: () => void; footer: ReactNode; children: ReactNode }) => createPortal(
  <div className="hz-m">
    <div className="sheet-bd" role="dialog" aria-modal="true" aria-label={title}>
      <div className="sheet" style={{ height: '92%', maxHeight: '92%' }}>
        <div className="grab" />
        <div className="sheet-head">
          <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--ink)' }}>{title}</div>
          <button type="button" className="sheet-x" onClick={onClose} aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <div className="sheet-scroll" style={{ flex: 1 }}>{children}</div>
        <footer className="sheet-foot">{footer}</footer>
      </div>
    </div>
  </div>, document.body);

function MeasureFields({ name, value, onChange }: { name: string; value: Measures; onChange: (to: Partial<Measures>) => void }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr 1fr', gap: 8, marginTop: 8 }}>
      <label className="fld"><span className="fld-l">Weight (kg)</span>
        <input className="fld-i" inputMode="decimal" placeholder="0.00" value={value.kg} aria-label={`Weight of ${name} (kg)`} onChange={(e) => onChange({ kg: e.target.value })} /></label>
      {SIDES.map((side, i) => (
        <label key={side} className="fld"><span className="fld-l">{side.charAt(0)} (cm)</span>
          <input className="fld-i" inputMode="decimal" placeholder="-" value={value.size[i]} aria-label={`${side} of ${name} (cm)`}
            onChange={(e) => onChange({ size: [0, 1, 2].map((k) => (k === i ? e.target.value : value.size[k]!)) as [string, string, string] })} /></label>
      ))}
    </div>
  );
}

const NOTE = { filled: 'var(--teal)', typed: 'var(--mut)', missing: RED } as const;

function PlanCard({ plan, plans, edit }: { plan: SoPlan; plans: readonly SoPlan[]; edit: (e: PlanEdit) => void }) {
  const { so, parcels } = plan;
  return (
    <section aria-label={so.soNumber} style={{ ...CARD, marginBottom: 0 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--teal)' }}>{so.soNumber}</div>
      <div style={{ fontSize: 14, fontWeight: 700 }}>{so.customerName}</div>
      <div style={MUTED}>From {warehousesOf(so.lines).join(', ')}</div>
      {so.lines.map((l) => ({ l, with: sharedWith(plans, plan, l) })).map(({ l, with: other }) => (
        <label key={l.soItemId} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 13 }}>
          <span style={{ flex: 1, minWidth: 0 }}>{itemName(l)} x{l.qty}<div style={MUTED}>{l.warehouseName}</div>{other && <div style={{ ...MUTED, color: 'var(--teal)' }}>{other}</div>}</span>
          <span style={MUTED}>In parcel</span>
          <select className="fld-i" style={{ width: other ? 110 : 62 }} aria-label={`Parcel of ${itemName(l)}`} value={parcelOf(plans, l.soItemId)}
            onChange={(e) => edit({ t: 'move', soItemId: l.soItemId, to: Number(e.target.value) })}>
            {parcelChoices(plans, plan, l).map(({ to, label }) => <option key={to} value={to}>{label}</option>)}
          </select>
        </label>
      ))}
      {parcels.map((p, i) => {
        const { problem, note } = parcelWords(plans, p);
        return (
          <div key={p.key} style={{ borderTop: '1px solid var(--line)', marginTop: 10, paddingTop: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>Parcel {i + 1} of {parcels.length}</div>
            {p.lineIds.length === 0 && <div style={MUTED}>No items</div>}
            {goodsIn(plans, p).map((g, _, all) => <div key={g.so.soNumber} style={MUTED}>{all.length > 1 && `${g.so.soNumber}: `}{itemsText(g.lines)}</div>)}
            <MeasureFields name={`parcel ${i + 1} of ${so.soNumber}`} value={p} onChange={(to) => edit({ t: 'measure', key: p.key, to })} />
            {note && <div style={{ fontSize: 12, fontWeight: 600, color: NOTE[note.tone], marginTop: 6 }}>{note.text}</div>}
            {problem && <div style={{ fontSize: 12, fontWeight: 600, color: RED, marginTop: 6 }}>{problem}</div>}
            {p.lineIds.length === 0 && <button type="button" style={LINK} onClick={() => edit({ t: 'remove', key: p.key })}>Remove</button>}
          </div>
        );
      })}
      {parcels.length === 0 && <div style={{ ...MUTED, marginTop: 8 }}>No parcel of its own.</div>}
      <button type="button" style={{ ...LINK, marginTop: 6 }} onClick={() => edit({ t: 'add', soNumber: so.soNumber })}>+ Add parcel</button>
    </section>
  );
}

function SlotFields({ choice, locked }: { choice: SlotChoice; locked: boolean }) {
  const { slots, slot } = choice;
  if (choice.loading) return <div style={MUTED}>Asking SPX for pickup slots...</div>;
  if (slot === null) return <Alert><b>No pickup slot.</b> {choice.problem} <button type="button" style={LINK} onClick={choice.reload}>Ask again</button></Alert>;
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <label className="fld"><span className="fld-l">Pickup date</span>
          <select className="fld-i" disabled={locked} value={slotDay(slot)} onChange={(e) => choice.pickDay(e.target.value)}>{slotDays(slots).map((d) => <option key={d}>{d}</option>)}</select></label>
        <label className="fld"><span className="fld-l">Time slot (from SPX)</span>
          <select className="fld-i" disabled={locked} value={slotKey(slot)} onChange={(e) => choice.pick(e.target.value)}>{slotsOn(slots, slotDay(slot)).map((s) => <option key={slotKey(s)} value={slotKey(s)}>{slotHours(s)}</option>)}</select></label>
      </div>
      {choice.pickedIsGone && <div role="alert" style={{ fontSize: 12.5, fontWeight: 600, color: RED, marginTop: 6 }}>SPX no longer offers the slot you picked. The earliest one is picked now, please check it.</div>}
      <div style={{ ...MUTED, marginTop: 4 }}>Pre-filled with the earliest slot SPX offers.</div>
    </div>
  );
}

function OnePlaceSheet({ question, onPick, onNo, onClose }: { question: AddressQuestion; onPick: (soNumber: string) => void; onNo: () => void; onClose: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <Sheet title={ONE_PLACE.title} onClose={onClose} footer={<div style={{ display: 'grid', gap: 8, width: '100%' }}>
      <button type="button" className="btn-ghost" onClick={onNo}>{ONE_PLACE.no}</button>
      <button type="button" className="btn" style={picked === null ? { opacity: 0.5 } : undefined} disabled={picked === null} onClick={() => onPick(picked!)}>{ONE_PLACE.yes}</button>
    </div>}>
      <div role="alert" style={HINT}><b>Nothing was created yet.</b> {ONE_PLACE.why}</div>
      <div style={MUTED}>{question.items}</div>
      <div style={{ fontSize: 13, fontWeight: 700 }}>{ONE_PLACE.ask}</div>
      {question.addresses.map((a) => (
        <label key={a.soNumber} style={{ ...HINT, display: 'flex', gap: 10, alignItems: 'flex-start', ...(picked === a.soNumber ? { borderColor: 'var(--teal)' } : {}) }}>
          <input type="radio" name="parcel-address" style={{ marginTop: 3 }} aria-label={`Use the address of ${a.soNumber}`} checked={picked === a.soNumber} onChange={() => setPicked(a.soNumber)} />
          <span><b style={{ color: 'var(--teal)' }}>{a.soNumber}</b><br /><b>{a.customerName}</b>, {a.phone}{addressLines(a).map((l) => <span key={l} style={{ display: 'block' }}>{l}</span>)}</span>
        </label>
      ))}
      <div style={MUTED}>{ONE_PLACE.effect}</div>
    </Sheet>
  );
}

function CreateSheet({ sos, booking, onClose, onCreated }: { sos: readonly ReadySo[]; booking: Booking; onClose: () => void; onCreated: () => void }) {
  const { plans, step, choice, fee, creating, error, unsure, question, edit, next, back, submit, pickAddressOf, notOnePlace, close } = useCreateForm(sos, booking.book, onClose, onCreated);
  const problem = plansProblem(plans);
  const parcels = plannedParcels(plans);
  const { slot } = choice;
  if (question) return <OnePlaceSheet key={question.key} question={question} onPick={pickAddressOf} onNo={notOnePlace} onClose={() => void close()} />;
  if (step === 1) {
    return (
      <Sheet title="Create SPX Orders - parcels" onClose={() => void close()} footer={<button type="button" className="btn" style={{ flex: 1, ...(problem ? { opacity: 0.5 } : {}) }} disabled={problem !== null} onClick={next}>Next: pickup and fee</button>}>
        <div style={MUTED}>Step 1 of 2. One parcel = one postage DO = one SPX order. Weight over 0.1 and up to 30 kg. Size can be left empty. You can change every filled number.</div>
        {plans.map((p) => <PlanCard key={p.so.soNumber} plan={p} plans={plans} edit={edit} />)}
        {canShare(plans) && <div style={MUTED}>{SHARE_HINT}</div>}
        {problem && <div style={MUTED}>{problem}</div>}
      </Sheet>
    );
  }
  return (
    <Sheet title="Create SPX Orders - pickup and fee" onClose={() => void close()} footer={<>
      <button type="button" className="btn-ghost" style={{ flex: 1 }} disabled={creating || unsure} onClick={back}>Back</button>
      <button type="button" className="btn" style={{ flex: 2, ...(creating || slot === null ? { opacity: 0.5 } : {}) }} disabled={creating || slot === null} onClick={submit}>{creating ? 'Creating...' : `Create SPX Orders (${parcels.length})`}</button>
    </>}>
      <div style={MUTED}>Step 2 of 2. SPX is booked only when you press Create SPX Orders.</div>
      <SlotFields choice={choice} locked={creating} />
      {error && <Alert><b>{unsure ? 'We do not know yet whether the postage DOs were made.' : 'Nothing was created.'}</b> {error.message}</Alert>}
      {parcels.map(({ plan, place, sos: inIt, lines, shipTo: to }, i) => {
        const m = measured(plan);
        return (
          <div key={plan.key} style={HINT}>
            <b>{inIt.map((s) => s.soNumber).join(', ')}</b> <span style={MUTED}>{place}</span>
            <div>To {shipToReady(to)}, from {warehousesOf(lines).join(', ')}</div>
            <div>{'problem' in m ? '-' : `${(m.weightG / 1000).toFixed(2)} kg`}, value {fmtSen(valueOf(lines))}</div>
            <div style={fee.parcels[i]?.missing ? { color: RED } : undefined}>Est. fee: {fee.parcels[i]?.text}</div>
          </div>
        );
      })}
      <div style={{ fontSize: 13, fontWeight: 700 }}>{FEE_TOTAL} {fee.total}</div>
      {fee.note && <div role="status" style={{ ...MUTED, ...(fee.again ? { color: RED } : {}) }}>{fee.note} {fee.again && <button type="button" style={LINK} disabled={creating} onClick={fee.again}>Ask again</button>}</div>}
      <div style={{ ...HINT, color: 'var(--teal)' }}>
        <b>After you press Create SPX Orders:</b> the system makes a draft postage DO for each parcel, then books SPX. SPX accepts: the DO is Confirmed and the stock goes out. SPX refuses: the draft DO is kept and the reason is shown.
      </div>
      <div style={MUTED}>{FEE_HINT}</div>
    </Sheet>
  );
}

function RetrySheet({ parcels, booking, onClose }: { parcels: readonly Parcel[]; booking: Booking; onClose: () => void }) {
  const choice = useSlotChoice(true);
  const [measures, setMeasures] = useState<ReadonlyMap<string, Measures>>(() => new Map(parcels.filter((p) => p.weightG === null).map((p) => [p.doId, { kg: '', size: ['', '', ''] as const }])));
  const { send, sending, error } = useRetryDrafts(booking.book, onClose);
  const { slot } = choice;
  const stop = sending || slot === null || [...measures.values()].some((m) => 'problem' in measured(m));
  return (
    <Sheet title="Retry SPX orders" onClose={() => { if (!sending) onClose(); }} footer={
      <button type="button" className="btn" style={{ flex: 1, ...(stop ? { opacity: 0.5 } : {}) }} disabled={stop} onClick={() => send({ parcels, measures, slot: slot! })}>{sending ? 'Sending...' : `Book again (${parcels.length})`}</button>
    }>
      <div style={MUTED}>The same draft postage DOs are used. A DO never gets two SPX orders.</div>
      <SlotFields choice={choice} locked={sending} />
      {slot === null && !choice.loading && <button type="button" className="btn-ghost" onClick={() => { booking.tryAgainNow(parcels.map((p) => p.doId)); onClose(); }}>Finish orders SPX already has</button>}
      {error && <Alert><b>Not sent.</b> {error.message}</Alert>}
      {parcels.map((p) => {
        const typed = measures.get(p.doId);
        const m = typed && measured(typed);
        return (
          <div key={p.doId} style={HINT}>
            <b>{p.doNumber}</b> <span style={MUTED}>{otherSos(p, null).join(', ')}</span>
            <div>{p.customerName}, {shipTo(p)}{typed ? '' : `, ${parcelWeight(p).text}`}</div>
            {p.lastError && <div style={{ color: RED }}>{p.lastError.message}</div>}
            {typed && <MeasureFields name={p.doNumber} value={typed} onChange={(to) => setMeasures((was) => new Map(was).set(p.doId, { ...typed, ...to }))} />}
            {m && 'problem' in m && <div style={{ fontSize: 12, fontWeight: 600, color: RED, marginTop: 6 }}>{m.problem}</div>}
          </div>
        );
      })}
    </Sheet>
  );
}

/** What a booking did, parcel by parcel. The twin of the desktop's box. */
export function MobileBookingResult({ booking }: { booking: Booking }) {
  const { job, error, running, tooLong } = booking;
  if (job === null && error === null && !running) return null;
  if (error) return <div style={{ marginBottom: 10 }}><Alert><b>The booking result could not be loaded.</b> {error.message} <button type="button" style={LINK} onClick={booking.clear}>Close</button></Alert></div>;
  const { booked, failed, problems, notes, unfinished } = bookingWords(job);
  return (
    <div role="status" style={{ ...CARD, fontSize: 12.5, lineHeight: 1.5, borderColor: failed > 0 ? RED : 'var(--teal)' }}>
      <b>{running ? 'Booking SPX...' : `${ordersWord(booked)} created${failed > 0 ? `, ${failed} failed` : ''}.`}</b>
      {running && ` ${booked + failed} done so far. You can leave this page, the booking goes on.`}
      {tooLong && <div style={{ color: RED, fontWeight: 600 }}>{BOOKING_TOO_LONG}</div>}
      {problems.map((p) => <div key={p.doId} style={{ color: RED }}><b>{p.name}</b>: {p.text}</div>)}
      {notes.map((p) => <div key={p.doId}><b>{p.name}</b>: {p.text}</div>)}
      <div style={{ display: 'flex', gap: 18 }}>
        {unfinished.length > 0 && <button type="button" style={LINK} disabled={booking.busy} onClick={() => booking.tryAgainNow(unfinished)}>Try again now</button>}
        {!running && <button type="button" style={LINK} onClick={booking.clear}>Close</button>}
      </div>
    </div>
  );
}

/** "Address confirmed" on a phone: the twin of pages/scm-v2/SpxReadyTab.tsx. */
export function MobileSpxReady({ tab, search, booking, canBook, canMoveBack, onOpenSo, onOpenDo }: {
  tab: ReadyTab; search: string; booking: Booking; canBook: boolean; canMoveBack: boolean; onOpenSo: (docNo: string) => void; onOpenDo: (id: string) => void;
}) {
  const { moveBack, moving } = useMoveBack();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [creating, setCreating] = useState<readonly ReadySo[] | null>(null);
  const [retrying, setRetrying] = useState<readonly Parcel[] | null>(null);
  const [updating, setUpdating] = useState<string | null>(null);
  const { sos, drafts, all, loading, failures, addressUpdates } = tab;
  const selected = all.filter((s) => ticked.has(s.soNumber));
  const tick = (n: string, on: boolean) => setTicked((was) => new Set(on ? [...was, n] : [...was].filter((x) => x !== n)));
  return (
    <>
      {failures.map((f) => <div key={f.what} style={{ marginBottom: 10 }}><Alert><b>{f.what}</b> {f.reason} <button type="button" style={LINK} onClick={f.again}>Try again</button></Alert></div>)}
      {addressUpdates.map((u) => (
        <div key={u.soNumber} style={{ marginBottom: 10 }}><Alert>
          <b>{ADDRESS_TO_UPDATE}: {u.soNumber} {u.customerName}.</b> {unlistedWhy(u)}
          <div style={{ color: 'var(--ink)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{u.words}</div>
          {canMoveBack && <button type="button" style={LINK} aria-label={`${UPDATE_ADDRESS} of ${u.soNumber}, on no list`} onClick={() => setUpdating(u.soNumber)}>{UPDATE_ADDRESS}</button>}
        </Alert></div>
      ))}
      {loading && <div style={MUTED}>Loading SOs...</div>}
      {!loading && failures.length === 0 && sos.length === 0 && drafts.length === 0 && <div style={MUTED}>{search ? 'Nothing matches this search.' : COURIER_EMPTY.ready}</div>}
      {canBook && drafts.length > 1 && <button type="button" className="btn-ghost" style={{ marginBottom: 10 }} disabled={booking.busy} onClick={() => setRetrying(drafts.slice(0, 100))}>Retry all {drafts.length} drafts</button>}
      {drafts.map((p) => (
        <section key={p.doId} data-testid="m-draft" style={{ ...CARD, ...(p.needsAttention ? { boxShadow: `inset 3px 0 0 ${RED}` } : {}) }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" style={LINK} onClick={() => onOpenDo(p.doId)}>{p.doNumber}</button>
            <span style={{ fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '2px 8px', background: 'rgba(34,31,32,.08)', color: '#5b6055' }}>Draft postage DO</span>
          </div>
          <div style={{ fontSize: 14, fontWeight: 700 }}>{p.customerName}</div>
          <div style={MUTED}>{[p.soNumbers.join(', '), shipTo(p), parcelWeight(p).text].filter((t) => t !== '' && t !== '-').join(', ')}</div>
          <div style={{ fontSize: 12.5, margin: '4px 0', color: p.lastError ? RED : 'var(--mut)' }}>{draftResult(p, booking.busy)}</div>
          {canBook && correctOnDo(p) && <div style={MUTED}>{correctOnDo(p)}</div>}
          {canBook && <button type="button" style={LINK} aria-label={`Retry ${p.doNumber}`} disabled={booking.busy} onClick={() => setRetrying([p])}>Retry</button>}
        </section>
      ))}
      {sos.map((s) => (
        <section key={s.soNumber} data-testid="m-ready" style={CARD}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {canBook && <input type="checkbox" style={{ width: 22, height: 22 }} aria-label={`Select ${s.soNumber}`} disabled={s.problem !== null} checked={s.problem === null && ticked.has(s.soNumber)} onChange={(e) => tick(s.soNumber, e.target.checked)} />}
            <button type="button" style={LINK} onClick={() => onOpenSo(s.soNumber)}>{s.soNumber}</button>
            <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '2px 8px', ...TONE[readyAddress(s).tone] }}>{readyAddress(s).label}</span>
          </div>
          <div style={{ fontSize: 14, fontWeight: 700 }}>{s.customerName}</div>
          <div style={MUTED}>{[s.phone, shipToReady(s)].filter(Boolean).join(', ')}</div>
          <div style={{ fontSize: 12.5, marginTop: 4 }}>{itemsText(s.lines)}</div>
          <div style={{ fontSize: 12.5 }}>{fmtSen(valueOf(s.lines))}</div>
          {s.problem && <div style={{ fontSize: 12.5, color: RED, marginTop: 4 }}>{s.problem}</div>}
          {canMoveBack && s.addressStatus === 'TO_UPDATE' && <button type="button" style={{ ...LINK, marginRight: 18 }} aria-label={`${UPDATE_ADDRESS} of ${s.soNumber}`} onClick={() => setUpdating(s.soNumber)}>{UPDATE_ADDRESS}</button>}
          {canMoveBack && <button type="button" style={LINK} aria-label={`Move ${s.soNumber} back`} disabled={moving !== null || booking.busy} onClick={() => void moveBack(s.soNumber)}>{MOVE_BACK}</button>}
        </section>
      ))}
      {selected.length > 0 && (
        <div style={{ position: 'sticky', bottom: -28, zIndex: 5 }}>
          <button type="button" className="btn" style={{ width: '100%', border: 0, ...(booking.busy ? { opacity: 0.5 } : {}) }} disabled={booking.busy} onClick={() => setCreating(selected)}>Create SPX Orders ({selected.length})</button>
        </div>
      )}
      {creating && <CreateSheet sos={creating} booking={booking} onClose={() => setCreating(null)} onCreated={() => { setCreating(null); setTicked(new Set()); }} />}
      {updating && <MobileUpdateAddress soNumber={updating} onClose={() => setUpdating(null)} />}
      {retrying && <RetrySheet parcels={retrying} booking={booking} onClose={() => setRetrying(null)} />}
    </>
  );
}
