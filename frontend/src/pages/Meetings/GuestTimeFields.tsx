import type { ReactElement } from "react";
import { FIELD, INPUT } from "./guest-booking-styles";
import { listEndMinutes, listStartMinutes, type Clash, type DayAvailability, type LinkRoom } from "./guest-booking";
import { fmtMinutes, minutesToClock } from "../../lib/meetings";

type Props = {
  room: LinkRoom | null;
  from: number | null;
  to: number | null;
  maxMin: number;
  clash: Clash | null;
  availability: DayAvailability;
  onFromChange: (minute: number | null) => void;
  onToChange: (minute: number | null) => void;
  onRoomChange: (roomId: number | null) => void;
};

export function GuestTimeFields({ room, from, to, maxMin, clash, availability, onFromChange, onToChange, onRoomChange }: Props): ReactElement {
  const { open, close, earliest, windowOf, busyOf } = availability;
  const [lo, hi] = room ? windowOf(room.id) : [Math.max(open, earliest), close];
  const fromOptions = listStartMinutes(lo, hi);
  const toOptions = listEndMinutes(from, hi, maxMin);
  const pickedRoomBusy = room ? busyOf(room.id) : [];
  const isStartBooked = (minute: number) => pickedRoomBusy.some(([a, b]) => minute >= a && minute < b);
  const isEndBooked = (minute: number) => from !== null && pickedRoomBusy.some(([a, b]) => a < minute && from < b);
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <label className={FIELD}>From
          <select className={INPUT} value={from ?? ""} onChange={(event) => { const chosenMinute = event.target.value === "" ? null : Number(event.target.value); onFromChange(chosenMinute); if (chosenMinute !== null && (to === null || to <= chosenMinute || to - chosenMinute > maxMin)) onToChange(Math.min(close, chosenMinute + Math.min(60, maxMin), ...pickedRoomBusy.map(([bookedStart]) => bookedStart).filter((bookedStart) => bookedStart > chosenMinute))); }}>
            <option value="">Start</option>
            {fromOptions.map((m) => <option key={m} value={m} disabled={isStartBooked(m)}>{minutesToClock(m)}{isStartBooked(m) ? " (booked)" : ""}</option>)}
          </select>
        </label>
        <label className={FIELD}>To
          <select className={INPUT} value={to ?? ""} disabled={from === null} onChange={(event) => onToChange(event.target.value === "" ? null : Number(event.target.value))}>
            <option value="">End</option>
            {toOptions.map((m) => <option key={m} value={m} disabled={isEndBooked(m)}>{minutesToClock(m)} ({isEndBooked(m) ? "booked" : fmtMinutes(m - (from ?? 0), "long")})</option>)}
          </select>
        </label>
      </div>
      {clash && room && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-warning-bg px-3.5 py-2.5 text-[14px] text-warning-text">
          <span>{room.name} is booked {minutesToClock(clash.hit[0])} - {minutesToClock(clash.hit[1])}.{clash.next !== null ? ` Free from ${minutesToClock(clash.next)}.` : ""}{clash.other ? ` ${clash.other.name} is free at your time.` : ""}</span>
          <span className="flex flex-wrap gap-1.5">
            {clash.next !== null && <button type="button" className="rounded-full bg-primary px-3 py-1.5 text-[13px] font-semibold text-white" onClick={() => { const len = (to ?? 0) - (from ?? 0); onFromChange(clash.next); onToChange((clash.next ?? 0) + len); }}>Move to {minutesToClock(clash.next)}</button>}
            {clash.other && <button type="button" className="rounded-full bg-primary px-3 py-1.5 text-[13px] font-semibold text-white" onClick={() => onRoomChange(clash.other?.id ?? null)}>Use {clash.other.name}</button>}
          </span>
        </div>
      )}
      <p className="text-[13px] text-ink-muted">Drag along a room's bar to choose the time, or use From and To. Green is free. Grey can't be booked.</p>
    </>
  );
}
