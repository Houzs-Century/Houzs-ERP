import type { PointerEvent as RPointerEvent, ReactElement } from "react";
import { ROOM_ROW_GRID } from "./guest-booking-styles";
import { buildTimeTicks, percentAcross, type DayAvailability, type LinkRoom } from "./guest-booking";
import { floorLabel, fmtMinutes, minutesToClock } from "../../lib/meetings";

type Props = {
  rooms: LinkRoom[];
  room: LinkRoom | null;
  roomId: number | null;
  from: number | null;
  to: number | null;
  people: number;
  isLoadingDay: boolean;
  availability: DayAvailability;
  onPickRoom: (roomId: number) => void;
  onBarPointerDown: (roomId: number, event: RPointerEvent<HTMLDivElement>) => void;
  onBarPointerMove: (event: RPointerEvent<HTMLDivElement>) => void;
  onBarPointerEnd: () => void;
};

export function GuestRoomRows({ rooms, room, roomId, from, to, people, isLoadingDay, availability, onPickRoom, onBarPointerDown, onBarPointerMove, onBarPointerEnd }: Props): ReactElement {
  const { open, close, earliest, windowOf, busyOf, closedOf, roomOpensAt } = availability;
  const ticks = buildTimeTicks(open, close);
  const pct = (minute: number) => percentAcross(minute, open, close);
  if (isLoadingDay) return <p className="text-ink-muted">Loading the rooms...</p>;
  if (rooms.length === 0) return <p className="text-ink-secondary">No rooms are open through this link.</p>;
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border p-1.5">
      <div className={ROOM_ROW_GRID}>
        <span />
        <div className="relative font-mono text-[11px] text-ink-muted" aria-hidden="true">
          <span className="invisible">0</span>
          {ticks.map((t, index) => <span key={t} className={`absolute top-0 whitespace-nowrap ${index === 0 ? "" : index === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: pct(t) }}>{minutesToClock(t)}</span>)}
        </div>
      </div>
      {rooms.map((r) => {
        const busy = busyOf(r.id);
        const closed = closedOf(r.id);
        const small = !!r.seats && r.seats < people;
        const [w0, w1] = windowOf(r.id);
        const freeMin = closed ? 0 : Math.max(0, w1 - w0 - busy.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, w1) - Math.max(a, w0)), 0));
        const on = roomId === r.id;
        return (
          <div key={r.id} role="button" tabIndex={0} aria-pressed={on} aria-label={`${r.name}${r.seats ? `, ${r.seats} seats` : ""}${closed ? ", closed" : `, ${fmtMinutes(freeMin, "long")} free`}`} onClick={() => onPickRoom(r.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPickRoom(r.id); } }}
            className={`${ROOM_ROW_GRID} group cursor-pointer rounded-lg py-1.5 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-primary sm:items-center ${on ? "bg-primary-soft/60 ring-1 ring-inset ring-primary" : "hover:bg-primary-soft/60"} ${small || closed ? "opacity-60 hover:opacity-80" : ""}`}>
            <div className="flex min-w-0 items-baseline justify-between gap-2 sm:block">
              <div className="truncate text-[14px] font-semibold">{r.name}</div>
              <div className="shrink-0 text-[12px] tabular-nums text-ink-secondary sm:truncate">
                {[r.seats ? `${r.seats} seats` : "", closed ? "closed" : freeMin > 0 ? `${fmtMinutes(freeMin, "long")} free` : "full"].filter(Boolean).join(" · ")}
                {small && <b className="text-warning-text"> · too small</b>}
              </div>
            </div>
            <div className="relative h-8 cursor-crosshair touch-none select-none overflow-hidden rounded-lg bg-synced/30 group-hover:outline group-hover:outline-2 group-hover:outline-offset-1 group-hover:outline-primary" onPointerDown={(event) => onBarPointerDown(r.id, event)} onPointerMove={onBarPointerMove} onPointerUp={onBarPointerEnd} onPointerCancel={onBarPointerEnd}>
              {w0 > open && <div className="absolute inset-y-0 left-0 bg-surface-2" style={{ width: pct(Math.min(close, w0)) }} title={w0 === earliest && earliest > roomOpensAt(r.id) ? "Already past" : "Closed"} />}
              {w1 < close && <div className="absolute inset-y-0 right-0 bg-surface-2" style={{ left: pct(Math.max(open, w1)) }} title="Closed" />}
              {closed && <div className="absolute inset-0 bg-surface-2" />}
              {busy.map(([a, b]) => (
                <div key={`${a}-${b}`} className="absolute inset-y-0 bg-surface-2" style={{ left: pct(Math.max(open, a)), width: `calc(${pct(Math.min(close, b))} - ${pct(Math.max(open, a))})` }} title="Booked" />
              ))}
              {on && from !== null && to !== null && (
                <div role="img" aria-label={`Your time ${minutesToClock(from)} - ${minutesToClock(to)}`} className="absolute inset-y-[3px] rounded-md bg-primary" style={{ left: pct(from), width: `calc(${pct(to)} - ${pct(from)})` }} />
              )}
            </div>
          </div>
        );
      })}
      {room && (
        <p className="mx-2 mt-1 border-t border-border pt-2 text-[12px] text-ink-secondary">
          <b className="text-ink">{room.name}</b>
          {[room.seats ? `${room.seats} seats` : "", [floorLabel(room.floor), room.location].filter(Boolean).join(", "), room.equipment.join(", "), closedOf(room.id) || `open ${minutesToClock(roomOpensAt(room.id))} - ${minutesToClock(windowOf(room.id)[1])}`].filter(Boolean).map((detail) => ` · ${detail}`).join("")}
        </p>
      )}
    </div>
  );
}
