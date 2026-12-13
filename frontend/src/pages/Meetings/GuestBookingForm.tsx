import { useState, type ReactElement } from "react";
import { GuestDayPicker } from "./GuestDayPicker";
import { GuestDetailsSection } from "./GuestDetailsSection";
import { GuestRoomRows } from "./GuestRoomRows";
import { GuestShell } from "./GuestShell";
import { GuestTimeFields } from "./GuestTimeFields";
import {
  EMPTY_BOOKING_FORM, buildBookingPayload, buildBookingSummary, buildPreviewGroups, countFilledSteps, departmentsFor, findClash, isOurCompany, missingFields,
  type Booking, type BookingForm, type Company, type LinkInfo, type PreviewGroup,
} from "./guest-booking";
import { CARD, FIELD, INPUT, STEP } from "./guest-booking-styles";
import { useBookRoom } from "./use-guest-booking-actions";
import { useDayAvailability } from "./use-day-availability";
import { useRoomTimeSelection } from "./use-room-time-selection";

type Props = { code: string; link: LinkInfo; companies: Company[]; nowMs: number; onBooked: (booking: Booking) => void };

export function GuestBookingForm({ code, link, companies, nowMs, onBooked }: Props): ReactElement {
  const [bookingForm, setBookingForm] = useState<BookingForm>(EMPTY_BOOKING_FORM);
  const [day, setDay] = useState<string | null>(null);
  const rooms = link.rooms ?? [];
  const { days, chosen, isLoadingDay, availability, reloadDay } = useDayAvailability(code, link, day, nowMs);
  const selection = useRoomTimeSelection(rooms, link.maxMinutes ?? link.length, availability);
  const { room, roomId, from, to, maxMin, setFrom, setTo } = selection;
  const { isSending, formError, clearFormError, submitBooking } = useBookRoom(code, onBooked, reloadDay);

  const departments = departmentsFor(companies, bookingForm);
  const clash = findClash({ room, from, to, rooms, people: bookingForm.people, availability });
  const missing = missingFields({ form: bookingForm, departments, room, from, to, maxMinutes: maxMin, availability, hasClash: clash !== null });
  const isReady = missing.length === 0;
  const summary = buildBookingSummary({ isReady, room, from, to, chosen, missing });

  const handlePickDay = (dayKey: string): void => { setDay(dayKey); setFrom(null); setTo(null); clearFormError(); };
  const handleBook = (): void => {
    if (!isReady || !room || from === null || to === null || !chosen) return;
    void submitBooking(buildBookingPayload({ form: bookingForm, roomId: room.id, day: chosen, from, to }), chosen);
  };

  return (
    <GuestShell isWide>
      <div>
        <h1 className="text-[28px] font-bold [text-wrap:balance]">Book a meeting room</h1>
        <p className="text-ink-secondary">{link.name}. Pick a day, a room and a time. You are confirmed straight away.</p>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <GuestDetailsSection bookingForm={bookingForm} onChange={setBookingForm} companies={companies} departments={departments} isOurCompany={isOurCompany(bookingForm)} audience={link.audience} />
          <section className={CARD}>
            <div className={STEP}>2 · Pick a room and time</div>
            <GuestDayPicker days={days} chosen={chosen} nowMs={nowMs} onPickDay={handlePickDay} />
            <GuestRoomRows rooms={rooms} room={room} roomId={roomId} from={from} to={to} people={bookingForm.people} isLoadingDay={isLoadingDay} availability={availability} onPickRoom={selection.pickRoom} onBarPointerDown={selection.handleBarPointerDown} onBarPointerMove={selection.handleBarPointerMove} onBarPointerEnd={selection.handleBarPointerEnd} />
            <GuestTimeFields room={room} from={from} to={to} maxMin={maxMin} clash={clash} availability={availability} onFromChange={setFrom} onToChange={setTo} onRoomChange={selection.setRoomId} />
          </section>
          <GuestMeetingSection bookingForm={bookingForm} onChange={setBookingForm} />
          {formError && <p className="rounded-xl bg-warning-bg px-3.5 py-2.5 text-warning-text">{formError}</p>}
          <div className="hidden flex-col gap-2 lg:flex">
            <button type="button" disabled={!isReady || isSending} onClick={handleBook} className="h-14 rounded-xl bg-primary text-[16px] font-bold text-white disabled:opacity-50">{isSending ? "Booking..." : "Book room"}</button>
            <p className="text-center text-[13px] text-ink-muted">{summary}</p>
          </div>
        </div>
        <GuestPreviewAside filledCount={countFilledSteps({ form: bookingForm, departments, room, from, to })} groups={buildPreviewGroups({ form: bookingForm, room, chosen, from, to })} />
      </div>
      <div className="fixed inset-x-0 bottom-0 z-10 flex items-center gap-3 border-t border-border bg-surface px-4 pb-[calc(10px+env(safe-area-inset-bottom,0px))] pt-2.5 lg:hidden">
        <div className="min-w-0 flex-1 text-[13px] text-ink-secondary"><b className="block truncate text-[14px] text-ink">{isReady ? room?.name : "Not ready yet"}</b><span className="block truncate">{summary}</span></div>
        <button type="button" disabled={!isReady || isSending} onClick={handleBook} className="h-12 shrink-0 rounded-xl bg-primary px-5 font-bold text-white disabled:opacity-50">{isSending ? "Booking..." : "Book"}</button>
      </div>
    </GuestShell>
  );
}

function GuestMeetingSection({ bookingForm, onChange }: { bookingForm: BookingForm; onChange: (next: BookingForm) => void }): ReactElement {
  return (
    <section className={CARD}>
      <div className={STEP}>3 · Meeting</div>
      <label className={FIELD}>Meeting title<input className={INPUT} placeholder="e.g. Delivery schedule review" value={bookingForm.title} onChange={(event) => onChange({ ...bookingForm, title: event.target.value })} /></label>
      <div className="flex items-center justify-between gap-3">
        <div><div className="text-ink">How many people</div><div className="text-[13px] text-ink-muted">Including you and any visitors</div></div>
        <div className="flex h-12 items-center rounded-xl border border-border">
          <button type="button" aria-label="Fewer people" className="h-full w-12 text-[20px]" onClick={() => onChange({ ...bookingForm, people: Math.max(1, bookingForm.people - 1) })}>−</button>
          <output className="min-w-[40px] text-center text-[18px] font-semibold tabular-nums">{bookingForm.people}</output>
          <button type="button" aria-label="More people" className="h-full w-12 text-[20px]" onClick={() => onChange({ ...bookingForm, people: Math.min(200, bookingForm.people + 1) })}>+</button>
        </div>
      </div>
    </section>
  );
}

function GuestPreviewAside({ filledCount, groups }: { filledCount: number; groups: PreviewGroup[] }): ReactElement {
  return (
    <aside className={`${CARD} sticky top-4 hidden lg:flex`} aria-label="Preview">
      <div><div className={STEP}>Preview</div><div className="text-[20px] font-bold">Your booking</div></div>
      <div className="flex flex-col gap-1.5">
        <div className="text-[13px] text-ink-muted">{filledCount} of 9 filled</div>
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-primary transition-[width]" style={{ width: `${(filledCount / 9) * 100}%` }} /></div>
      </div>
      {groups.map(([group, rows]) => (
        <div key={group} className="flex flex-col gap-1 border-t border-border/60 pt-3">
          <b>{group}</b>
          {rows.map(([k, v]) => <div key={k} className="grid grid-cols-[96px_minmax(0,1fr)] gap-2 text-[14px]"><span className="text-ink-muted">{k}</span><span className={v ? "break-words" : "text-ink-muted"}>{v || "Not filled yet"}</span></div>)}
        </div>
      ))}
    </aside>
  );
}
