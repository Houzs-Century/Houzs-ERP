import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { cn } from "./kit";
import {
  DAY, DAY_NAMES, countLabel, GRID_FROM, GRID_TO, HOUR, MIN, MONTH_NAMES, WEEK_DAY_NAMES, addDays, atHour, dragRangeToSlot, fmtDay, fmtDayHeading, fmtMinutes, fmtRange, fmtTime,
  floorLabel, hourLabel, layoutDay, minutesOfDay, monthGrid, ms, peopleOf, personName, snapMinutes, startOfDay, startOfWeek,
  type Meeting, type Person, type Room,
} from "../../lib/meetings";
import { TimeGridEvent, TimeGridOverflowChip } from "./TimeGridEvent";
import { HOUR_HEIGHT_PX, timeToGridTop, useTimeGridDrag } from "./use-time-grid-drag";

export type RoomColumn = { id: number | null; name: string; color: string; openHours?: { days: number[]; fromHour: number; toHour: number } };

const CLOSED_STRIPES = "repeating-linear-gradient(135deg, rgb(var(--hz-border)) 0, rgb(var(--hz-border)) 1px, transparent 1px, transparent 8px)";

function closedHourBands(openHours: RoomColumn["openHours"], day: number): [number, number][] {
  if (!openHours) return [];
  if (!openHours.days.includes(new Date(day).getDay())) return [[GRID_FROM, GRID_TO]];
  return ([[GRID_FROM, openHours.fromHour], [openHours.toHour, GRID_TO]] satisfies [number, number][]).filter(([fromHour, toHour]) => toHour > fromHour);
}

type CalProps = {
  meetings: Meeting[];
  rooms: Room[];
  people: Map<string, Person>;
  colorOf: (m: Meeting) => string;
  now: number;
  onOpen: (m: Meeting, x: number, y: number) => void;
};

export function MiniMonth({ anchor, onPick, week }: { anchor: number; onPick: (dayStart: number) => void; week: boolean }) {
  const [month, setMonth] = useState(() => new Date(new Date(anchor).getFullYear(), new Date(anchor).getMonth(), 1).getTime());
  useEffect(() => setMonth(new Date(new Date(anchor).getFullYear(), new Date(anchor).getMonth(), 1).getTime()), [anchor]);
  const first = startOfWeek(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const today = startOfDay(Date.now());
  const weekStart = startOfWeek(anchor);
  const shownMonth = new Date(month);
  const step = (monthDelta: number) => { const shifted = new Date(month); shifted.setMonth(shifted.getMonth() + monthDelta); setMonth(shifted.getTime()); };
  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1">
        <span className="text-[13px] font-medium text-ink">{MONTH_NAMES[shownMonth.getMonth()]} {shownMonth.getFullYear()}</span>
        <span className="flex">
          <button type="button" aria-label="Previous month" className="tap inline-flex items-center justify-center rounded-full p-1 text-ink-secondary hover:bg-surface-2" onClick={() => step(-1)}><ChevronLeft size={16} /></button>
          <button type="button" aria-label="Next month" className="tap inline-flex items-center justify-center rounded-full p-1 text-ink-secondary hover:bg-surface-2" onClick={() => step(1)}><ChevronRight size={16} /></button>
        </span>
      </div>
      <div className="grid grid-cols-7 justify-items-center gap-0.5 text-[11px]">
        {WEEK_DAY_NAMES.map((dayName) => dayName[0]).map((dayInitial, i) => <span key={i} className="flex h-7 w-7 items-center justify-center text-ink-muted">{dayInitial}</span>)}
        {cells.map((cellDay) => {
          const inWeek = week && cellDay >= weekStart && cellDay < weekStart + 7 * DAY;
          return (
            <button key={cellDay} type="button" aria-label={fmtDay(cellDay)} onClick={() => onPick(cellDay)}
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded-full",
                cellDay === today ? "bg-primary-soft font-semibold text-primary-ink ring-1 ring-inset ring-primary" : inWeek ? "bg-primary-soft text-ink" : "hover:bg-surface-2",
                new Date(cellDay).getMonth() !== shownMonth.getMonth() && cellDay !== today && "text-ink-muted",
              )}>
              {new Date(cellDay).getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function TimeGrid(props: CalProps & {
  days: number[];
  roomColumns?: RoomColumn[];
  me: string;
  canChange: (meeting: Meeting) => boolean;
  onCreate: (start: number, end: number, roomId?: number | null) => void;
  onMove: (meeting: Meeting, start: number, end: number, roomId?: number | null) => void;
}) {
  const { meetings, rooms, now } = props;
  const roomColumns = props.roomColumns?.length ? props.roomColumns : undefined;
  const days = roomColumns ? roomColumns.map(() => props.days[0]) : props.days;
  const columnRoomIds = roomColumns?.map((roomColumn) => roomColumn.id);
  const scroller = useRef<HTMLDivElement>(null);
  const { drag, hoverSlot, quickBookSlot, columnRefs, clearHover, trackHover, startCreateDrag, startMeetingDrag } = useTimeGridDrag({ days, meetings, columnRoomIds, now, canChange: props.canChange, onCreate: props.onCreate, onMove: props.onMove, onOpen: props.onOpen });
  const today = startOfDay(now);
  const earliestMeetingMinute = meetings.reduce((earliest, meeting) => (days.includes(startOfDay(ms(meeting.start))) ? Math.min(earliest, minutesOfDay(ms(meeting.start))) : earliest), Infinity);
  useEffect(() => {
    const targetHour = Math.min(Math.floor(earliestMeetingMinute / 60), days.includes(today) ? new Date().getHours() - 1 : Infinity);
    const scrollHour = Math.max(GRID_FROM, Number.isFinite(targetHour) ? targetHour : 8);
    if (scroller.current) scroller.current.scrollTop = (scrollHour - GRID_FROM) * HOUR_HEIGHT_PX;
  }, [days[0], days.length, earliestMeetingMinute]);
  const isNowOnGrid = new Date(now).getHours() >= GRID_FROM && new Date(now).getHours() < GRID_TO;
  const template = `60px repeat(${days.length}, minmax(0, 1fr))`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid border-b border-border pr-2" style={{ gridTemplateColumns: template }}>
        <div className="self-center text-center text-[10px] text-ink-muted">GMT+8</div>
        {roomColumns ? roomColumns.map((roomColumn) => (
          <div key={roomColumn.id ?? "online"} className="flex min-w-0 items-center gap-2 border-l border-border/60 px-3 py-3 text-[13px] font-medium text-ink">
            <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: roomColumn.color }} />
            <span className="min-w-0 break-words">{roomColumn.name}</span>
          </div>
        )) : days.map((day) => (
          <div key={day} className="flex items-center justify-center gap-1.5 py-3 text-[13px]">
            <span className={day === today ? "text-primary" : "text-ink-muted"}>{DAY_NAMES[new Date(day).getDay()]}</span>
            <span className={cn("rounded-md px-1.5 py-0.5 font-semibold tabular-nums", day === today ? "bg-primary text-white" : day < today ? "text-ink-muted" : "text-ink")}>{new Date(day).getDate()}</span>
          </div>
        ))}
      </div>
      <div ref={scroller} className="relative max-h-[70dvh] flex-1 overflow-auto lg:max-h-none">
        <div className="relative grid" style={{ gridTemplateColumns: template, height: (GRID_TO - GRID_FROM) * HOUR_HEIGHT_PX, backgroundImage: `repeating-linear-gradient(to bottom, rgb(var(--hz-border) / 0.6) 0, rgb(var(--hz-border) / 0.6) 1px, transparent 1px, transparent ${HOUR_HEIGHT_PX}px)` }}>
          <div className="bg-surface pr-3 text-right text-[12px] text-ink-muted">
            {Array.from({ length: GRID_TO - GRID_FROM }, (_, hourOffset) => GRID_FROM + hourOffset).map((hourOfDay) => (
              <div key={hourOfDay} style={{ height: HOUR_HEIGHT_PX, transform: "translateY(-8px)" }}>{hourOfDay === GRID_FROM ? "" : hourLabel(hourOfDay)}</div>
            ))}
          </div>
          {days.map((day, dayIndex) => {
            const dayMeetings = meetings.filter((meeting) => startOfDay(ms(meeting.start)) === day && (!columnRoomIds || (meeting.roomId ?? null) === columnRoomIds[dayIndex]) && !(drag?.type === "move" && drag.id === meeting.id)).map((meeting) => ({ m: meeting, start: ms(meeting.start), end: ms(meeting.end) }));
            const laidOut = layoutDay(dayMeetings);
            const weekday = new Date(day).getDay();
            return (
              <div key={columnRoomIds ? `${columnRoomIds[dayIndex] ?? "online"}` : day} ref={(column) => { columnRefs.current[dayIndex] = column; }} onPointerDown={(event) => startCreateDrag(event, dayIndex)}
                onPointerMove={(event) => trackHover(event, dayIndex)} onPointerLeave={clearHover}
                className={cn("relative border-l border-border/60", day < today ? "cursor-default bg-surface-dim/70" : "cursor-pointer", day >= today && (weekday === 0 || weekday === 6) && "bg-surface-2/40")} style={{ touchAction: "pan-y" }}>
                {closedHourBands(roomColumns?.[dayIndex].openHours, day).map(([fromHour, toHour]) => (
                  <div key={fromHour} aria-hidden="true" className="pointer-events-none absolute inset-x-0 bg-surface-2/60" style={{ top: (fromHour - GRID_FROM) * HOUR_HEIGHT_PX, height: (toHour - fromHour) * HOUR_HEIGHT_PX, backgroundImage: CLOSED_STRIPES }} />
                ))}
                {day === today && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 bg-surface-dim/70" style={{ height: Math.max(0, timeToGridTop(now)) }} />}
                {hoverSlot?.dayIndex === dayIndex && !drag && (() => {
                  const slot = quickBookSlot(dayIndex, hoverSlot.minute);
                  const isFullHour = slot.end - slot.start >= HOUR;
                  return (
                    <div aria-hidden="true" className={cn("pointer-events-none absolute left-1 right-1 rounded-md border border-dashed border-primary/60 bg-primary-soft/70 overflow-hidden px-2 text-[12px] leading-4 text-primary-ink", isFullHour ? "py-1" : "py-0.5")}
                      style={{ top: timeToGridTop(slot.start) + 2, height: ((slot.end - slot.start) / HOUR) * HOUR_HEIGHT_PX - 4 }}>
                      <b className="block truncate font-semibold">+ {fmtTime(slot.start)}</b>
                      {isFullHour && <span className="block truncate">Quick book</span>}
                    </div>
                  );
                })()}
                {laidOut.map(({ item, lane, lanes: laneTotal, cluster }) => {
                  const meeting = item.m;
                  if (laneTotal > 4 && lane > 3) return null;
                  if (laneTotal > 4 && lane === 3) {
                    const hiddenCount = laidOut.filter((placed) => placed.cluster === cluster && placed.lane >= 3).length;
                    return <TimeGridOverflowChip key={meeting.id} meeting={meeting} start={item.start} extraCount={hiddenCount} onOpen={props.onOpen} />;
                  }
                  return (
                    <TimeGridEvent key={meeting.id} meeting={meeting} start={item.start} end={item.end} lane={lane} laneCount={Math.min(laneTotal, 4)}
                      room={roomColumns ? undefined : rooms.find((room) => room.id === meeting.roomId)} people={props.people} color={props.colorOf(meeting)}
                      isResizable={!meeting.guest && meeting.status !== "ended" && props.canChange(meeting)} onGrab={startMeetingDrag} onOpen={props.onOpen} />
                  );
                })}
                {drag?.type === "new" && drag.dayIndex === dayIndex && (
                  <div className="pointer-events-none absolute left-1 right-1 rounded-md bg-primary px-1.5 py-0.5 text-[11px] text-white opacity-85"
                    style={{ top: ((Math.min(drag.startMinute, drag.endMinute) - GRID_FROM * 60) / 60) * HOUR_HEIGHT_PX, height: (Math.abs(drag.endMinute - drag.startMinute) / 60) * HOUR_HEIGHT_PX }}>
                    <b className="block">(No title)</b>{fmtRange(atHour(day, 0) + Math.min(drag.startMinute, drag.endMinute) * MIN, atHour(day, 0) + Math.max(drag.startMinute, drag.endMinute) * MIN)}
                  </div>
                )}
                {drag?.type === "move" && (columnRoomIds ? drag.columnIndex === dayIndex : startOfDay(drag.start) === day) && (
                  <div className="pointer-events-none absolute left-1 right-1 rounded-md bg-primary px-1.5 py-0.5 text-[11px] text-white opacity-85" style={{ top: timeToGridTop(drag.start), height: ((drag.end - drag.start) / HOUR) * HOUR_HEIGHT_PX }}>
                    <b className="block truncate">{meetings.find((meeting) => meeting.id === drag.id)?.title}</b>{fmtRange(drag.start, drag.end)}
                  </div>
                )}
                {day === today && isNowOnGrid && (
                  <div className="pointer-events-none absolute -left-px right-0 z-[3] h-0.5 bg-[#ea4335]" style={{ top: timeToGridTop(now) }}>
                    {dayIndex === days.indexOf(today) && <span aria-hidden="true" className="absolute left-0 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#ea4335]" />}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <p className="m-0 hidden border-t border-border bg-surface-2 px-4 py-3 text-[13px] text-ink-muted md:block">Click the grid to quick book an hour, or drag to block out time. Drag a meeting to move it, or its bottom edge to resize.</p>
    </div>
  );
}

export function buildRoomColumns(rooms: Room[], meetings: Meeting[], days: number[]): RoomColumn[] {
  const shownMeetings = meetings.filter((meeting) => days.includes(startOfDay(ms(meeting.start))));
  const hasOnlineMeetings = shownMeetings.some((meeting) => !meeting.roomId);
  return [
    ...rooms.filter((room) => room.active || shownMeetings.some((meeting) => meeting.roomId === room.id))
      .map((room) => ({ id: room.id, name: room.name, color: room.color, openHours: { days: room.open_days, fromHour: room.open_from, toHour: room.open_to } })),
    ...(hasOnlineMeetings ? [{ id: null, name: "Online", color: "rgb(var(--hz-ink-muted))" }] : []),
  ];
}

const durationLabel = (durationMs: number) => fmtMinutes(Math.max(1, Math.round(durationMs / MIN)), "compact");
const minuteOfShownDay = (timestamp: number, day: number) => (startOfDay(timestamp) > day ? 24 * 60 : minutesOfDay(timestamp));
const dayPercent = (timestamp: number, day: number, fromHour: number, rangeMinutes: number) => ((minuteOfShownDay(timestamp, day) - fromHour * 60) / rangeMinutes) * 100;

type ListRowProps = Pick<CalProps, "rooms" | "people" | "colorOf" | "now" | "onOpen"> & { meeting: Meeting; me?: string; isNext?: boolean };

function ListRow({ meeting, rooms, people, colorOf, now, onOpen, me = "", isNext = false }: ListRowProps) {
  const meetingRoom = rooms.find((room) => room.id === meeting.roomId);
  const startTime = ms(meeting.start);
  const endTime = ms(meeting.end);
  const isOrganiser = meeting.organizer === me || meeting.bookedBy === me;
  const isLive = meeting.status === "live";
  const isEnded = meeting.status === "ended";
  const attendeeCount = peopleOf(meeting).length;
  const detailLine = [
    isOrganiser ? "You organise" : meeting.guest ? `${meeting.guest.name} · Guest` : personName(meeting.organizer, people),
    !isOrganiser && peopleOf(meeting).includes(me) && "Invited",
    attendeeCount > 1 && countLabel(attendeeCount, "person").replace("persons", "people"),
    isEnded && "Ended",
  ].filter(Boolean).join(" · ");
  const timing = isLive ? `Now, ${durationLabel(endTime - now)} left` : isNext ? `Next, in ${durationLabel(startTime - now)}` : null;
  const roomPlate = (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-border px-2 py-0.5 font-docno text-[12px] text-ink-secondary">
      {meetingRoom && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: meetingRoom.color }} />}
      {meetingRoom?.name ?? "Online"}
    </span>
  );
  return (
    <button type="button" onClick={(event) => onOpen(meeting, event.clientX, event.clientY)}
      className={cn("grid min-h-11 w-full grid-cols-[3px_minmax(0,1fr)] gap-x-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-2 md:grid-cols-[72px_3px_minmax(0,1fr)_auto]", isLive && "bg-surface-2")}>
      <span className="hidden text-[13px] leading-snug tabular-nums md:block">
        <span className="block">{fmtTime(startTime)}</span><span className="block text-ink-secondary">{fmtTime(endTime)}</span>
      </span>
      <span className={cn("rounded-full", isEnded && "opacity-60")} style={{ background: colorOf(meeting) }} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[13px] tabular-nums text-ink-secondary md:hidden">{fmtRange(startTime, endTime)}</span>
        <span className={cn("leading-snug", isEnded ? "font-normal text-ink-secondary" : "font-medium text-ink")}>{meeting.title}</span>
        <span className="text-[13px] text-ink-secondary">{detailLine}</span>
        {timing && <span className={cn("inline-flex items-center gap-1.5 text-[12px]", isLive ? "text-err" : "text-ink-secondary")}>{isLive && <span className="h-1.5 w-1.5 rounded-full bg-err" />}{timing}</span>}
        <span className="mt-1 md:hidden">{roomPlate}</span>
      </span>
      <span className="hidden self-start md:block">{roomPlate}</span>
    </button>
  );
}

function MonthAgenda({ day, dayMeetings, ...rowProps }: Omit<ListRowProps, "meeting"> & { day: number; dayMeetings: Meeting[] }) {
  return (
    <div className="px-4 pt-4">
      <h3 className="pb-1 text-[13px] font-semibold text-ink">{fmtDayHeading(day, rowProps.now)}</h3>
      {dayMeetings.length === 0 ? <p className="py-3 text-ink-muted">No meetings</p> : dayMeetings.map((meeting) => <ListRow key={meeting.id} meeting={meeting} {...rowProps} />)}
    </div>
  );
}

function CompactMonth(props: CalProps & { anchor: number; cells: number[]; me?: string }) {
  const [pick, setPick] = useState<{ anchor: number; day: number } | null>(null);
  const anchorMonth = new Date(props.anchor).getMonth();
  const today = startOfDay(props.now);
  const selectedDay = pick && pick.anchor === props.anchor ? pick.day : startOfDay(props.anchor);
  const meetingsOn = (day: number) => props.meetings.filter((meeting) => startOfDay(ms(meeting.start)) === day).sort((x, y) => ms(x.start) - ms(y.start));
  return (
    <div className="min-h-0 flex-1 overflow-auto pb-24">
      <div className="grid grid-cols-7 border-b border-border">{WEEK_DAY_NAMES.map((dayName) => <div key={dayName} className="py-1.5 text-center text-[11px] font-medium text-ink-muted">{dayName.toUpperCase()}</div>)}</div>
      <div className="grid grid-cols-7">
        {props.cells.map((cellDay) => (
          <button key={cellDay} type="button" aria-label={fmtDay(cellDay)} aria-pressed={cellDay === selectedDay} onClick={() => setPick({ anchor: props.anchor, day: cellDay })}
            className="flex min-h-11 flex-col items-center justify-center gap-0.5">
            <span className={cn("flex h-7 w-7 items-center justify-center rounded-full text-[13px]",
              cellDay === selectedDay ? "bg-primary font-semibold text-white" : cellDay === today ? "font-semibold text-primary" : new Date(cellDay).getMonth() !== anchorMonth ? "text-ink-muted" : "text-ink")}>{new Date(cellDay).getDate()}</span>
            <span className="flex h-1 gap-0.5">{meetingsOn(cellDay).slice(0, 3).map((meeting) => <span key={meeting.id} className="h-1 w-1 rounded-full" style={{ background: props.colorOf(meeting) }} />)}</span>
          </button>
        ))}
      </div>
      <MonthAgenda day={selectedDay} dayMeetings={meetingsOn(selectedDay)} rooms={props.rooms} people={props.people} colorOf={props.colorOf} now={props.now} onOpen={props.onOpen} me={props.me} />
    </div>
  );
}

export function MonthView(props: CalProps & { anchor: number; onDay: (d: number) => void; onCreate: (d: number) => void; compact: boolean; me?: string }) {
  const anchorDate = new Date(props.anchor);
  const { first, cellCount } = monthGrid(props.anchor);
  const cells = Array.from({ length: cellCount }, (_, i) => addDays(first, i));
  const today = startOfDay(props.now);
  if (props.compact) return <CompactMonth {...props} cells={cells} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-7 border-b border-border">{WEEK_DAY_NAMES.map((dayName) => <div key={dayName} className="py-1.5 text-center text-[11px] font-medium text-ink-muted">{dayName.toUpperCase()}</div>)}</div>
      <div className="grid flex-1 auto-rows-[minmax(96px,1fr)] grid-cols-7 overflow-auto">
        {cells.map((cellDay) => {
          const evs = props.meetings.filter((meeting) => startOfDay(ms(meeting.start)) === cellDay).sort((x, y) => ms(x.start) - ms(y.start));
          const other = new Date(cellDay).getMonth() !== anchorDate.getMonth();
          return (
            <div key={cellDay} className={cn("flex min-w-0 flex-col gap-0.5 border-l border-t border-border/60 p-0.5", cellDay < today ? "cursor-default bg-surface-dim/70" : "cursor-pointer")} onClick={(event) => { if (event.target === event.currentTarget && cellDay >= today) props.onCreate(cellDay); }}>
              <button type="button" aria-label={fmtDay(cellDay)} onClick={() => props.onDay(cellDay)}
                className={cn("mx-auto h-6 w-6 rounded-full text-[12px] font-medium", cellDay === today ? "bg-primary text-white" : other || cellDay < today ? "text-ink-muted" : "text-ink")}>{new Date(cellDay).getDate()}</button>
              {evs.slice(0, 3).map((meeting) => (
                <button key={meeting.id} type="button" onClick={(event) => props.onOpen(meeting, event.clientX, event.clientY)}
                  className={cn("truncate rounded px-1.5 text-left text-[11px] leading-[18px] text-ink hover:bg-surface-2", meeting.status === "ended" && "opacity-55")}>
                  <span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: props.colorOf(meeting) }} />{fmtTime(ms(meeting.start))} {meeting.title}
                </button>
              ))}
              {evs.length > 3 && <button type="button" className="px-1.5 text-left text-[11px] font-semibold text-ink" onClick={() => props.onDay(cellDay)}>{evs.length - 3} more</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function roomHourRange(activeRooms: Room[], shownMeetings: Meeting[], day: number): { fromHour: number; toHour: number } {
  let fromHour = activeRooms.length ? Math.floor(Math.min(...activeRooms.map((room) => room.open_from))) : GRID_FROM;
  let toHour = activeRooms.length ? Math.ceil(Math.max(...activeRooms.map((room) => room.open_to))) : GRID_TO;
  for (const meeting of shownMeetings) {
    fromHour = Math.min(fromHour, Math.floor(minuteOfShownDay(ms(meeting.start), day) / 60));
    toHour = Math.max(toHour, Math.ceil(minuteOfShownDay(ms(meeting.end), day) / 60));
  }
  return { fromHour, toHour: Math.max(toHour, fromHour + 1) };
}

function roomStatus(bookings: Meeting[], day: number, now: number): { label: string; tone: string } {
  if (startOfDay(now) !== day) return { label: countLabel(bookings.length, "booking"), tone: "bg-surface-2 text-ink-secondary" };
  const inUse = bookings.find((meeting) => ms(meeting.start) <= now && ms(meeting.end) > now);
  if (inUse) return { label: `In use until ${fmtTime(ms(inUse.end))}`, tone: "bg-err-bg text-err" };
  const next = bookings.find((meeting) => ms(meeting.start) > now);
  return { label: next ? `Free until ${fmtTime(ms(next.start))}` : "Free rest of day", tone: "bg-synced-bg text-synced" };
}

function RoomCard({ room, bookings, day, fromHour, toHour, now, colorOf, onOpen }: Pick<CalProps, "now" | "colorOf" | "onOpen"> & { room: Room; bookings: Meeting[]; day: number; fromHour: number; toHour: number }) {
  const rangeMinutes = (toHour - fromHour) * 60;
  const percentOf = (timestamp: number) => dayPercent(timestamp, day, fromHour, rangeMinutes);
  const status = roomStatus(bookings, day, now);
  const nowPercent = percentOf(now);
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border p-3">
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: room.color }} />
        <span className="min-w-0 flex-1 truncate font-semibold text-ink">{room.name}</span>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", status.tone)}>{status.label}</span>
      </div>
      <div className="text-[12px] text-ink-secondary">{[floorLabel(room.floor), `${room.seats} seats`, room.equipment.join(", ")].filter(Boolean).join(" · ")}</div>
      <div className="relative h-6 overflow-hidden rounded bg-surface-2">
        {bookings.map((meeting) => (
          <button key={meeting.id} type="button" aria-label={`${meeting.title}, ${fmtRange(ms(meeting.start), ms(meeting.end))}`} onClick={(event) => onOpen(meeting, event.clientX, event.clientY)}
            className={cn("absolute inset-y-0 min-w-6 rounded", meeting.status === "ended" && "opacity-55")}
            style={{ left: `${percentOf(ms(meeting.start))}%`, width: `${percentOf(ms(meeting.end)) - percentOf(ms(meeting.start))}%`, background: colorOf(meeting) }} />
        ))}
        {startOfDay(now) === day && nowPercent >= 0 && nowPercent <= 100 && <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#ea4335]" style={{ left: `${nowPercent}%` }} />}
      </div>
      <div className="flex justify-between text-[11px] text-ink-muted">
        <span>{hourLabel(fromHour)}</span><span>{hourLabel(Math.round((fromHour + toHour) / 2))}</span><span>{hourLabel(toHour)}</span>
      </div>
    </div>
  );
}

export function RoomsTimeline(props: CalProps & { day: number; onCreate: (s: number, e: number, roomId: number) => void; compact: boolean }) {
  const [drag, setDrag] = useState<{ rid: number; a: number; b: number } | null>(null);
  const activeRooms = props.rooms.filter((room) => room.active);
  const bookingsOf = (room: Room) => props.meetings.filter((meeting) => meeting.roomId === room.id && startOfDay(ms(meeting.start)) === props.day).sort((x, y) => ms(x.start) - ms(y.start));
  const { fromHour, toHour } = roomHourRange(activeRooms, activeRooms.flatMap(bookingsOf), props.day);
  const hours = toHour - fromHour;
  const rangeMinutes = hours * 60;
  const noRoomsMessage = <p className="px-4 py-10 text-center text-ink-muted">No rooms yet. Someone with Manage meeting rooms adds them under Rooms.</p>;
  if (props.compact) {
    return (
      <div className="flex flex-col gap-3 p-3 pb-24">
        {activeRooms.map((room) => <RoomCard key={room.id} room={room} bookings={bookingsOf(room)} day={props.day} fromHour={fromHour} toHour={toHour} now={props.now} colorOf={props.colorOf} onOpen={props.onOpen} />)}
        {activeRooms.length === 0 && noRoomsMessage}
      </div>
    );
  }
  const xToMin = (el: HTMLElement, x: number) => { const rect = el.getBoundingClientRect(); return snapMinutes(fromHour * 60 + ((x - rect.left) / rect.width) * rangeMinutes); };
  const begin = (event: RPointerEvent<HTMLDivElement>, room: Room) => {
    if (event.target !== event.currentTarget) return;
    if (atHour(props.day, 0) + (xToMin(event.currentTarget, event.clientX) + 30) * MIN <= props.now) return;
    event.preventDefault();
    const el = event.currentTarget;
    const cur = { rid: room.id, a: xToMin(el, event.clientX), b: xToMin(el, event.clientX) + 30 };
    setDrag({ ...cur });
    const mv = (ev: PointerEvent) => { cur.b = Math.max(cur.a + 15, xToMin(el, ev.clientX)); setDrag({ ...cur }); };
    const up = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      const slot = dragRangeToSlot(props.day, cur.a, cur.b);
      props.onCreate(slot.start, slot.end, cur.rid);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };
  const pct = (t: number) => dayPercent(t, props.day, fromHour, rangeMinutes);
  const pastPercent = props.day > startOfDay(props.now) ? 0 : Math.min(100, Math.max(0, pct(props.now)));
  return (
    <div className="flex-1 overflow-auto">
      <div className="min-w-[760px]">
        <div className="grid grid-cols-[110px_1fr] bg-surface-2 text-[11px] text-ink-muted sm:grid-cols-[190px_1fr]">
          <div className="px-3.5 py-2 font-semibold">ROOM</div>
          <div className="grid" style={{ gridTemplateColumns: `repeat(${hours}, 1fr)` }}>
            {Array.from({ length: hours }, (_, i) => fromHour + i).map((h) => <span key={h} className="border-l border-border/60 px-1 py-2">{hourLabel(h)}</span>)}
          </div>
        </div>
        {activeRooms.map((room) => (
          <div key={room.id} className="grid grid-cols-[110px_1fr] sm:grid-cols-[190px_1fr]">
            <div className="border-t border-border/60 px-3.5 py-3">
              <div className="flex items-center gap-2 font-semibold text-ink"><span className="h-2.5 w-2.5 rounded-full" style={{ background: room.color }} />{room.name}</div>
              <div className="mt-0.5 text-[12px] text-ink-muted">{[floorLabel(room.floor), `${room.seats} seats`].filter(Boolean).join(" · ")}</div>
            </div>
            <div className="relative h-[84px] border-t border-border/60" onPointerDown={(event) => begin(event, room)}
              style={{ backgroundImage: `repeating-linear-gradient(to right, rgb(var(--hz-border) / 0.6) 0, rgb(var(--hz-border) / 0.6) 1px, transparent 1px, transparent ${100 / hours}%)` }}>
              {pastPercent > 0 && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 bg-surface-dim/70" style={{ width: `${pastPercent}%` }} />}
              {bookingsOf(room).map((m) => {
                const org = props.people.get(m.organizer);
                return (
                  <button key={m.id} type="button" onClick={(event) => props.onOpen(m, event.clientX, event.clientY)}
                    className={cn("absolute bottom-2.5 top-2.5 overflow-hidden rounded-md px-2 py-1 text-left text-[11px] leading-[15px] text-white", m.status === "ended" && "opacity-55")}
                    style={{ left: `${pct(ms(m.start))}%`, width: `calc(${pct(ms(m.end)) - pct(ms(m.start))}% - 3px)`, background: props.colorOf(m) }}>
                    <b className="block truncate">{m.title}</b>{fmtRange(ms(m.start), ms(m.end))}
                    <span className="block truncate">{m.guest ? "Guest booking" : [org?.company, org?.department].filter(Boolean).join(" · ")}</span>
                  </button>
                );
              })}
              {drag?.rid === room.id && (
                <div className="pointer-events-none absolute bottom-2.5 top-2.5 rounded-md bg-primary px-2 py-1 text-[11px] text-white opacity-85"
                  style={{ left: `${((drag.a - fromHour * 60) / rangeMinutes) * 100}%`, width: `${((drag.b - drag.a) / rangeMinutes) * 100}%` }}><b>(No title)</b></div>
              )}
              {startOfDay(props.now) === props.day && <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#ea4335]" style={{ left: `${pct(props.now)}%` }} />}
            </div>
          </div>
        ))}
        {activeRooms.length === 0 && noRoomsMessage}
      </div>
    </div>
  );
}

export function ListView(props: CalProps & { query: string; me: string }) {
  const items = [...props.meetings].filter((meeting) => props.query || ms(meeting.end) >= startOfDay(props.now)).sort((a, b) => ms(a.start) - ms(b.start));
  const today = startOfDay(props.now);
  const nextMeetingId = props.query ? undefined : items.find((meeting) => startOfDay(ms(meeting.start)) === today && ms(meeting.start) > props.now)?.id;
  const dayGroups: { day: number; dayMeetings: Meeting[] }[] = [];
  for (const meeting of items) {
    const day = startOfDay(ms(meeting.start));
    const lastGroup = dayGroups.at(-1);
    if (lastGroup?.day === day) lastGroup.dayMeetings.push(meeting);
    else dayGroups.push({ day, dayMeetings: [meeting] });
  }
  const railLabel = (day: number) => (day === today ? "Today" : day === addDays(today, 1) ? "Tmrw" : DAY_NAMES[new Date(day).getDay()]);
  return (
    <div className="flex-1 overflow-auto px-3 pb-24 pt-2 sm:px-6">
      <div className="max-w-[1100px]">
      {props.query && <p className="px-2 text-ink-secondary">{items.length} result{items.length === 1 ? "" : "s"} for "{props.query}"</p>}
      {items.length === 0 && <p className="px-2 py-8 text-ink-muted">{props.query ? "Try another word, or check the spelling." : "Nothing booked from today on. Earlier meetings are in Day, Week and Month."}</p>}
      {dayGroups.map(({ day, dayMeetings }, groupIndex) => (
        <section key={day} aria-label={fmtDayHeading(day, props.now)}
          className={cn("grid grid-cols-[36px_minmax(0,1fr)] gap-2 py-3 md:grid-cols-[56px_minmax(0,1fr)] md:gap-4 md:py-4", groupIndex > 0 && "border-t border-border")}>
          <div className="sticky top-2 self-start pt-2 text-center md:text-left">
            <div className={cn("text-[22px] font-medium leading-none tabular-nums md:text-[28px]", day === today ? "text-primary" : "text-ink")}>{new Date(day).getDate()}</div>
            <div className="mt-1 text-[12px] text-ink-secondary md:text-[13px]">{railLabel(day)}</div>
          </div>
          <div className="min-w-0">
            {dayMeetings.map((meeting) => (
              <ListRow key={meeting.id} meeting={meeting} rooms={props.rooms} people={props.people} colorOf={props.colorOf} now={props.now} onOpen={props.onOpen} me={props.me} isNext={meeting.id === nextMeetingId} />
            ))}
          </div>
        </section>
      ))}
      </div>
    </div>
  );
}
