import { useState } from "react";
import { X } from "lucide-react";
import { RemovableChip, cn } from "./kit";
import {
  DAY_NAMES, ROOM_COLORS, STATUS_TONE, addDays, daysLabel, floorLabel, fmtDay, fmtDayLong, fmtMinutes, fmtTime, guestLinkUrl, isoDay, ms, occupancy, personName, startOfDay, startOfWeek,
  type Closure, type GuestLink, type Meeting, type Notice, type Person, type Room,
} from "../../lib/meetings";
import { BTN, CONTROL, LABEL, PRI, Veil, chip, copyText } from "./MeetingsDialogs";
import { DateField } from "./kit";

const EQUIPMENT = ["TV", "Video call", "Whiteboard", "Projector", "Speakerphone"];
const CARD = "overflow-hidden rounded-2xl border border-border bg-surface";

export function MyMeetings({ meetings, notices, rooms, people, me, now, onOpen, error }: {
  meetings: Meeting[] | null; notices: Notice[]; rooms: Room[]; people: Map<string, Person>; me: string; now: number; onOpen: (m: Meeting) => void; error: string | null;
}) {
  let last: number | null = null;
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className={CARD} aria-label="Upcoming">
        {error && <p className="p-5 text-err">{error}</p>}
        {meetings && meetings.length === 0 && <p className="p-5 text-ink-muted">Nothing booked with you yet.</p>}
        {!meetings && !error && <p className="p-5 text-ink-muted">Loading...</p>}
        {meetings?.map((meeting) => {
          const day = startOfDay(ms(meeting.start));
          const head = day !== last;
          last = day;
          const room = rooms.find((x) => x.id === meeting.roomId);
          const mine = meeting.organizer === me || meeting.bookedBy === me;
          const statusLabel = { live: "Live", ended: "Ended", scheduled: mine ? "Organiser" : "Invited" } satisfies Record<Meeting["status"], string>;
          return (
            <div key={meeting.id}>
              {head && <div className="bg-surface-2 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{day === startOfDay(now) ? "Today · " : ""}{fmtDayLong(day)}</div>}
              <button type="button" onClick={() => onOpen(meeting)} className={cn("grid w-full grid-cols-[70px_minmax(0,1fr)_auto] items-center gap-3 border-t border-border/60 px-4 py-3 text-left", meeting.status === "ended" && "opacity-60")}>
                <span className="tabular-nums"><b className="block text-[15px]">{fmtTime(ms(meeting.start))}</b><span className="text-[12px] text-ink-muted">{fmtTime(ms(meeting.end))}</span></span>
                <span className="min-w-0"><b>{meeting.title}</b><br /><span className="text-[13px] text-ink-secondary">{room ? room.name : "No room"} · {mine ? "You organise" : `By ${personName(meeting.organizer, people)}`}{meeting.video.url ? " · video" : ""}</span></span>
                <span className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", meeting.status === "scheduled" && !mine ? "bg-surface-2 text-ink" : STATUS_TONE[meeting.status])}>
                  {statusLabel[meeting.status]}
                </span>
              </button>
            </div>
          );
        })}
      </section>
      <section className={CARD} aria-label="Notifications">
        <div className="px-4 py-3.5 font-bold">Notifications</div>
        {notices.length === 0 && <p className="px-4 pb-4 text-ink-muted">No notifications yet.</p>}
        {notices.map((notice) => (
          <div key={notice.id} className={cn("border-t border-border/60 px-4 py-2.5 text-[13px] leading-5", !notice.read && "bg-primary-soft/40")}>
            {notice.text}<div className="mt-0.5 text-[12px] text-ink-muted">{fmtDay(ms(notice.at))} {fmtTime(ms(notice.at))}</div>
          </div>
        ))}
      </section>
    </div>
  );
}

export function RoomsPage({ rooms, meetings, now, canManage, onEdit, onAdd, onBook }: {
  rooms: Room[]; meetings: Meeting[]; now: number; canManage: boolean; onEdit: (r: Room) => void; onAdd: () => void; onBook: (r: Room) => void;
}) {
  const locationNames = [...new Set(rooms.map((room) => room.location || "No location"))];
  const today = startOfDay(now);
  const weekStart = startOfWeek(now);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <p className="min-w-[240px] flex-1 text-ink-secondary">
          {canManage ? "Shared by every company. To set a room's seats, location, equipment or opening hours, press Edit on its card." : "Shared by every company. Only people with Manage meeting rooms can add or change rooms."}
        </p>
        {canManage && <button type="button" className={PRI} onClick={onAdd}>+ Add room</button>}
      </div>
      {rooms.length === 0 && <p className="rounded-2xl border border-dashed border-border p-8 text-center text-ink-muted">No rooms yet.{canManage ? " Press Add room to set up the first one." : ""}</p>}
      {locationNames.map((locationName) => (
        <div key={locationName}>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{locationName} · {rooms.filter((room) => (room.location || "No location") === locationName).length} rooms</div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,290px),1fr))] gap-3.5">
            {rooms.filter((room) => (room.location || "No location") === locationName).map((room) => {
              const roomOccupancy = occupancy(room, meetings, weekStart);
              const todays = meetings.filter((meeting) => meeting.roomId === room.id && startOfDay(ms(meeting.start)) === today);
              const liveMeeting = todays.find((meeting) => meeting.status === "live");
              const next = todays.filter((meeting) => ms(meeting.start) > now).sort((a, b) => ms(a.start) - ms(b.start)).at(0);
              const percentOfDay = (timestamp: number) => Math.max(0, Math.min(100, ((new Date(timestamp).getHours() * 60 + new Date(timestamp).getMinutes() - room.open_from * 60) / ((room.open_to - room.open_from) * 60)) * 100));
              return (
                <article key={room.id} className={cn(CARD, "flex flex-col", !room.active && "opacity-60")}>
                  <div className="h-1.5" style={{ background: room.color }} />
                  <div className="flex flex-col gap-2.5 p-4">
                    <div className="flex items-start">
                      <div className="flex-1"><div className="text-[18px] font-bold">{room.name}</div><div className="text-[13px] text-ink-secondary">{floorLabel(room.floor) || "No floor set"}</div></div>
                      <div className="text-right"><div className="text-[22px] font-bold leading-none">{room.seats}</div><div className="text-[11px] text-ink-muted">seats</div></div>
                    </div>
                    {room.closures.filter((closure) => closure.to >= isoDay(now)).map((closure, i) => <span key={i} className="self-start rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-semibold text-warning-text">Closed {closure.from === closure.to ? closure.from : `${closure.from} to ${closure.to}`}{closure.reason ? ` · ${closure.reason}` : ""}</span>)}
                    <div className="flex flex-wrap gap-1.5">{room.equipment.length ? room.equipment.map((equipmentName) => <span key={equipmentName} className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-semibold">{equipmentName}</span>) : <span className="text-[12px] text-ink-muted">No equipment</span>}</div>
                    <div className="text-[13px]">
                      {!room.active ? <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-semibold">Closed for booking</span>
                        : liveMeeting ? <><span className="rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-semibold text-primary-ink">In use</span> until {fmtTime(ms(liveMeeting.end))}</>
                        : <><span className="rounded-full bg-synced-bg px-2 py-0.5 text-[11px] font-semibold text-synced">Free now</span>{next ? ` next ${fmtTime(ms(next.start))}` : " rest of today"}</>}
                    </div>
                    <div>
                      <div className="relative h-4 overflow-hidden rounded bg-surface-2">{todays.map((meeting) => <div key={meeting.id} title={meeting.title} className="absolute inset-y-0 opacity-85" style={{ left: `${percentOfDay(ms(meeting.start))}%`, width: `${Math.max(1, percentOfDay(ms(meeting.end)) - percentOfDay(ms(meeting.start)))}%`, background: room.color }} />)}</div>
                      <div className="mt-0.5 flex justify-between text-[11px] text-ink-muted"><span>Today {room.open_from}:00</span><span>{room.open_to}:00</span></div>
                    </div>
                    <div className="flex flex-wrap justify-between gap-1 text-[12px] text-ink-secondary">
                      <span>{daysLabel(room.open_days)}, {room.open_from}:00 - {room.open_to}:00</span>
                      <span>This week <b className="text-ink">{roomOccupancy.percent}%</b> used{roomOccupancy.afterHours ? ` · ${roomOccupancy.afterHours} h after hours` : ""}</span>
                    </div>
                    <div className="flex gap-2">
                      {canManage && <button type="button" className={cn(BTN, "h-8")} onClick={() => onEdit(room)}>Edit</button>}
                      {room.active && <button type="button" className={cn(PRI, "h-8")} onClick={() => onBook(room)}>Book this room</button>}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      ))}
      <p className="text-[12px] text-ink-muted">Used = hours booked inside the room's usual hours, divided by those hours this week. Rooms can still be booked outside usual hours (overtime meetings); that time is shown separately as after hours.</p>
    </div>
  );
}

export type RoomForm = {
  id: number | null; name: string; location: string; address: string; floor: string; seats: number; equipment: string[]; days: number[]; openFrom: number; openTo: number;
  color: string; bufferMin: number; maxHours: number; advanceDays: number; active: boolean; closures: Closure[];
};
export const roomForm = (room: Room | null, count: number): RoomForm =>
  room
    ? { id: room.id, name: room.name, location: room.location, address: room.address ?? "", floor: room.floor, seats: room.seats, equipment: room.equipment, days: room.open_days, openFrom: room.open_from, openTo: room.open_to, color: room.color, bufferMin: room.buffer_min, maxHours: room.max_hours, advanceDays: room.advance_days, active: room.active, closures: room.closures }
    : { id: null, name: "", location: "Head office", address: "", floor: "", seats: 6, equipment: [], days: [1, 2, 3, 4, 5], openFrom: 9, openTo: 18, color: ROOM_COLORS[count % ROOM_COLORS.length], bufferMin: 0, maxHours: 0, advanceDays: 0, active: true, closures: [] };

export function RoomDialog({ initial, locations, futureBookings, saving, error, onClose, onSave }: {
  initial: RoomForm; locations: string[]; futureBookings: number; saving: boolean; error: string | null; onClose: () => void; onSave: (r: RoomForm) => void;
}) {
  const [roomDraft, setRoomDraft] = useState(initial);
  const [closureDraft, setClosureDraft] = useState({ from: "", to: "", reason: "" });
  const toggle = <T,>(items: T[], item: T) => (items.includes(item) ? items.filter((a) => a !== item) : [...items, item]);
  return (
    <Veil onClose={onClose} label="Room">
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (roomDraft.name.trim()) onSave({ ...roomDraft, seats: Math.max(1, Number(roomDraft.seats) || 1) }); }}>
        <h3 className="text-[18px] font-bold">{roomDraft.id ? `Edit ${initial.name}` : "Add a room"}</h3>
        <label className={LABEL}>Room name<input required className={CONTROL} value={roomDraft.name} placeholder="Boardroom" onChange={(event) => setRoomDraft({ ...roomDraft, name: event.target.value })} /></label>
        <div className="grid grid-cols-[1.5fr_1fr] gap-2.5">
          <label className={LABEL}>Location<input className={CONTROL} list="meeting-locations" value={roomDraft.location} onChange={(event) => setRoomDraft({ ...roomDraft, location: event.target.value })} /><datalist id="meeting-locations">{locations.map((l) => <option key={l} value={l} />)}</datalist></label>
          <label className={LABEL}>Floor / area<input className={CONTROL} value={roomDraft.floor} placeholder="Level 2" onChange={(event) => setRoomDraft({ ...roomDraft, floor: event.target.value })} /></label>
        </div>
        <label className={LABEL}>Address for visitors<input className={CONTROL} value={roomDraft.address} placeholder="Street, postcode, city" onChange={(event) => setRoomDraft({ ...roomDraft, address: event.target.value })} /><span className="text-[12px] font-normal text-ink-muted">Shown with a Google Maps link in the emails outside guests get.</span></label>
        <div className="grid grid-cols-3 gap-2.5">
          <label className={LABEL}>How many people<input type="number" min={1} max={500} className={CONTROL} value={roomDraft.seats} onChange={(event) => setRoomDraft({ ...roomDraft, seats: Number(event.target.value) })} /></label>
          <label className={LABEL}>Opens<select className={CONTROL} value={roomDraft.openFrom} onChange={(event) => setRoomDraft({ ...roomDraft, openFrom: Number(event.target.value) })}>{[6, 7, 8, 9, 10].map((hour) => <option key={hour} value={hour}>{hour}:00</option>)}</select></label>
          <label className={LABEL}>Closes<select className={CONTROL} value={roomDraft.openTo} onChange={(event) => setRoomDraft({ ...roomDraft, openTo: Number(event.target.value) })}>{[16, 17, 18, 19, 20, 21, 22, 23, 24].map((hour) => <option key={hour} value={hour}>{hour}:00</option>)}</select></label>
        </div>
        <div className={LABEL}>Open days<div className="flex flex-wrap gap-1.5">{DAY_NAMES.map((dayName, i) => <button key={dayName} type="button" className={chip(roomDraft.days.includes(i))} onClick={() => setRoomDraft({ ...roomDraft, days: toggle(roomDraft.days, i) })}>{dayName}</button>)}</div></div>
        <div className={LABEL}>Equipment<div className="flex flex-wrap gap-1.5">{EQUIPMENT.map((equipmentName) => <button key={equipmentName} type="button" className={chip(roomDraft.equipment.includes(equipmentName))} onClick={() => setRoomDraft({ ...roomDraft, equipment: toggle(roomDraft.equipment, equipmentName) })}>{equipmentName}</button>)}</div></div>
        <div className={LABEL}>Colour in the calendar<div className="flex flex-wrap gap-2">{ROOM_COLORS.map((color) => <button key={color} type="button" aria-label={`Colour ${color}`} onClick={() => setRoomDraft({ ...roomDraft, color: color })} className="tap h-7 w-7 rounded-full" style={{ background: color, boxShadow: roomDraft.color === color ? `0 0 0 2px rgb(var(--hz-surface)), 0 0 0 4px ${color}` : undefined }} />)}</div></div>
        <div className="grid grid-cols-3 gap-2.5">
          <label className={LABEL}>Gap between meetings<select className={CONTROL} value={roomDraft.bufferMin} onChange={(event) => setRoomDraft({ ...roomDraft, bufferMin: Number(event.target.value) })}>{[[0, "None"], [10, "10 min"], [15, "15 min"], [30, "30 min"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className={LABEL}>Longest booking<select className={CONTROL} value={roomDraft.maxHours} onChange={(event) => setRoomDraft({ ...roomDraft, maxHours: Number(event.target.value) })}>{[[0, "No limit"], [1, "1 hour"], [2, "2 hours"], [3, "3 hours"], [4, "4 hours"], [8, "8 hours"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className={LABEL}>Book ahead up to<select className={CONTROL} value={roomDraft.advanceDays} onChange={(event) => setRoomDraft({ ...roomDraft, advanceDays: Number(event.target.value) })}>{[[0, "No limit"], [30, "30 days"], [60, "60 days"], [90, "90 days"], [180, "6 months"], [365, "1 year"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        </div>
        <div className={LABEL}>Closed dates (repairs, events, holidays)
          {roomDraft.closures.map((closure, i) => (
            <div key={i} className="flex items-center gap-2 font-normal normal-case tracking-normal text-ink">
              <span className="rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-semibold text-warning-text">{closure.from === closure.to ? closure.from : `${closure.from} to ${closure.to}`}</span>{closure.reason}
              <button type="button" aria-label="Remove closed dates" className="tap inline-flex items-center justify-center rounded-full p-1 hover:bg-surface-2" onClick={() => setRoomDraft({ ...roomDraft, closures: roomDraft.closures.filter((_, j) => j !== i) })}><X size={14} /></button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2 font-normal normal-case tracking-normal">
            <DateField aria-label="Closed from" value={closureDraft.from} onChange={(v) => setClosureDraft({ ...closureDraft, from: v })} />
            <span className="text-ink">to</span>
            <DateField aria-label="Closed to" value={closureDraft.to} onChange={(v) => setClosureDraft({ ...closureDraft, to: v })} />
            <input aria-label="Reason" className={cn(CONTROL, "w-auto flex-1")} placeholder="Reason" value={closureDraft.reason} onChange={(event) => setClosureDraft({ ...closureDraft, reason: event.target.value })} />
            <button type="button" className={cn(BTN, "h-8")} disabled={!closureDraft.from} onClick={() => { setRoomDraft({ ...roomDraft, closures: [...roomDraft.closures, { from: closureDraft.from, to: closureDraft.to && closureDraft.to >= closureDraft.from ? closureDraft.to : closureDraft.from, reason: closureDraft.reason }] }); setClosureDraft({ from: "", to: "", reason: "" }); }}>Add</button>
          </div>
        </div>
        <label className="flex items-center gap-2.5"><input type="checkbox" className="accent-[rgb(var(--hz-primary))]" checked={roomDraft.active} onChange={(event) => setRoomDraft({ ...roomDraft, active: event.target.checked })} />Open for booking</label>
        {!roomDraft.active && futureBookings > 0 && <div className="rounded-lg bg-warning-bg px-3 py-2 text-[13px] text-warning-text">{futureBookings} meeting{futureBookings === 1 ? " is" : "s are"} still booked in this room. They stay booked; tell the organisers to move them, or add closed dates instead so only those days are blocked.</div>}
        {error && <div className="text-err">{error}</div>}
        <div className="flex justify-end gap-2"><button type="button" className={BTN} onClick={onClose}>Cancel</button><button className={PRI} disabled={saving}>{saving ? "Saving..." : "Save room"}</button></div>
      </form>
    </Veil>
  );
}

export function LinksPage({ links, error, hasMore, isLoadingMore, onRetry, onLoadMore, rooms, people, origin, onCreate, onToggle, flash }: {
  links: GuestLink[] | null; error: string | null; hasMore: boolean; isLoadingMore: boolean; onRetry: () => void; onLoadMore: () => void; rooms: Room[]; people: Map<string, Person>; origin: string; onCreate: () => void; onToggle: (l: GuestLink) => void; flash: (t: string) => void;
}) {
  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="min-w-[240px] flex-1"><b>Guest booking links</b><div className="text-[13px] text-ink-secondary">Send one to a customer or supplier. They pick a day, a room and a time without logging in, and it is confirmed straight away. The link uses this ERP's address ({origin.replace(/^https?:\/\//, "")}).</div></div>
        <button type="button" className={PRI} onClick={onCreate}>+ Create link</button>
      </div>
      {error && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border/60 px-4 py-3 text-err">
          <span className="min-w-0 flex-1">{error}</span>
          <button type="button" className={BTN} onClick={onRetry}>Retry</button>
        </div>
      )}
      {!links && !error && <p className="border-t border-border/60 p-4 text-ink-muted">Loading...</p>}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[13px]">
          <thead><tr className="bg-surface-2 text-left text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{["Link", "Rooms", "Longest", "Told", "Open", "Booked", "Status", ""].map((h) => <th key={h} className="whitespace-nowrap px-3 py-2.5">{h}</th>)}</tr></thead>
          <tbody>
            {links?.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-ink-muted">No links yet.</td></tr>}
            {links?.map((link) => {
              const url = guestLinkUrl(origin, link.code);
              return (
                <tr key={link.id} className="border-t border-border/60 align-middle">
                  <td className="px-3 py-2.5"><b>{link.name}</b><br /><span className="select-all font-mono text-[12px] text-ink-secondary">{url}</span></td>
                  <td className="px-3 py-2.5">{link.rooms.length ? link.rooms.map((id) => rooms.find((r) => r.id === id)?.name ?? `#${id}`).join(", ") : "All rooms"}</td>
                  <td className="whitespace-nowrap px-3 py-2.5">{link.length >= 480 ? "Room rules" : `up to ${fmtMinutes(link.length, "decimal")}`}{link.audience === "staff" ? <><br /><span className="text-[12px] text-ink-muted">staff only</span></> : null}</td>
                  <td className="px-3 py-2.5">{link.hosts.length ? link.hosts.map((h) => personName(h, people)).join(", ") : <span className="text-ink-muted">Nobody</span>}</td>
                  <td className="whitespace-nowrap px-3 py-2.5">{link.days.length === 7 && link.from === 0 && link.to === 24 ? "Room opening hours" : `${daysLabel(link.days)}, ${link.from}:00 - ${link.to}:00`}<br /><span className="text-[12px] text-ink-muted">{link.until ? `until ${link.until}` : "no end date"}</span></td>
                  <td className="px-3 py-2.5">{link.booked}</td>
                  <td className="px-3 py-2.5"><span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", link.active ? "bg-synced-bg text-synced" : "bg-surface-2")}>{link.active ? "Active" : "Off"}</span></td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    <button type="button" className={cn(BTN, "h-8")} onClick={async () => flash((await copyText(url)) ? "Link copied" : "Copy is blocked here. Select the link text instead.")}>Copy</button>{" "}
                    <a className={cn(BTN, "h-8 no-underline")} href={url} target="_blank" rel="noopener noreferrer">Open</a>{" "}
                    <button type="button" className={cn(BTN, "h-8")} onClick={() => onToggle(link)}>{link.active ? "Turn off" : "Turn on"}</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {hasMore && (
        <div className="flex justify-center border-t border-border/60 p-3">
          <button type="button" className={BTN} disabled={isLoadingMore} onClick={onLoadMore}>{isLoadingMore ? "Loading..." : "Load more"}</button>
        </div>
      )}
    </section>
  );
}

export type LinkForm = { name: string; until: string | null; hosts: string[]; audience: "anyone" | "staff" };

/** A booking link presets nothing: the guest picks room, day and time within each room's hours and longest booking. */
export function LinkDialog({ people, saving, error, onClose, onSave }: {
  people: Person[]; saving: boolean; error: string | null; onClose: () => void; onSave: (l: LinkForm) => void;
}) {
  const [linkDraft, setLinkDraft] = useState<LinkForm>({ name: "", until: null, hosts: [], audience: "anyone" });
  const [searchText, setSearchText] = useState("");
  const byKey = new Map(people.map((person) => [person.key, person]));
  const needle = searchText.trim().toLowerCase();
  const pool = needle ? people.filter((person) => `${person.name} ${person.company} ${person.department}`.toLowerCase().includes(needle)).slice(0, 30) : [];
  const toggle = (hostKey: string) => setLinkDraft({ ...linkDraft, hosts: linkDraft.hosts.includes(hostKey) ? linkDraft.hosts.filter((existingKey) => existingKey !== hostKey) : [...linkDraft.hosts, hostKey] });
  return (
    <Veil onClose={onClose} label="Guest link">
      <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); if (!saving) onSave(linkDraft); }}>
        <div>
          <h3 className="text-[18px] font-bold">Create a booking link</h3>
          <p className="text-[13px] text-ink-secondary">Whoever has the link picks the meeting room, the day and the time themselves. No login. Confirmed straight away. Every room is offered within its own opening hours (set under Rooms).</p>
        </div>
        <label className={LABEL}>Link name (optional, only staff see it)<input className={CONTROL} value={linkDraft.name} placeholder="e.g. Supplier visits" onChange={(event) => setLinkDraft({ ...linkDraft, name: event.target.value })} /></label>
        <div className={LABEL}>Link works until
          <div className="grid gap-2 sm:grid-cols-2">
            {([[null, "No end date", "Works until you turn it off"], ["date", "Until a date", "Stops working after that day"]] as const).map(([value, title, description]) => {
              const on = value === null ? linkDraft.until === null : linkDraft.until !== null;
              return (
                <button key={title} type="button" aria-pressed={on} onClick={() => setLinkDraft({ ...linkDraft, until: value === null ? null : linkDraft.until ?? isoDay(addDays(Date.now(), 30)) })}
                  className={cn("flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left normal-case tracking-normal", on ? "border-primary bg-primary-soft" : "border-border bg-surface")}>
                  <b className="text-[13px] text-ink">{title}</b><span className="text-[12px] font-normal text-ink-secondary">{description}</span>
                </button>
              );
            })}
          </div>
          {linkDraft.until !== null && <DateField aria-label="Works until" fullWidth value={linkDraft.until} onChange={(value) => setLinkDraft({ ...linkDraft, until: value || isoDay(addDays(Date.now(), 30)) })} />}
        </div>
        <div className={LABEL}>Who can use it
          <div className="grid gap-2 sm:grid-cols-2">
            {([["anyone", "Anyone with the link", "Visitors type their own company; staff pick ours"], ["staff", "Our staff only", "Company must be one of ours (staff without an ERP login)"]] as const).map(([value, title, description]) => (
              <button key={value} type="button" aria-pressed={linkDraft.audience === value} onClick={() => setLinkDraft({ ...linkDraft, audience: value })}
                className={cn("flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left normal-case tracking-normal", linkDraft.audience === value ? "border-primary bg-primary-soft" : "border-border bg-surface")}>
                <b className="text-[13px] text-ink">{title}</b><span className="text-[12px] font-normal text-ink-secondary">{description}</span>
              </button>
            ))}
          </div>
        </div>
        <div className={LABEL}>Tell someone about each booking (optional)
          {linkDraft.hosts.length > 0 && (
            <div className="flex flex-wrap gap-1.5 normal-case tracking-normal">
              {linkDraft.hosts.map((hostKey) => {
                const person = byKey.get(hostKey);
                return <RemovableChip key={hostKey} label={`${person?.name ?? hostKey}${person?.company ? ` · ${person.company}` : ""}`} removeLabel={`Remove ${person?.name ?? hostKey}`} onRemove={() => toggle(hostKey)} className="font-medium" />;
              })}
            </div>
          )}
          <input className={CONTROL} placeholder="Type a name to add someone" value={searchText} onChange={(event) => setSearchText(event.target.value)} />
          {needle && (
            <div className="max-h-48 overflow-auto rounded-xl border border-border normal-case tracking-normal">
              {pool.length === 0 && <div className="px-3 py-3 font-normal text-ink-muted">Nobody matches.</div>}
              {pool.map((person) => (
                <button key={person.key} type="button" onClick={() => { toggle(person.key); setSearchText(""); }}
                  className="flex w-full items-center gap-2.5 border-t border-border/60 px-3 py-2 text-left text-[13px] font-normal text-ink first:border-t-0 hover:bg-surface-2">
                  <span className="min-w-0 flex-1 truncate">{linkDraft.hosts.includes(person.key) ? "Remove " : ""}{person.name}</span>
                  <span className="shrink-0 text-[12px] text-ink-muted">{[person.company, person.department].filter(Boolean).join(" · ")}</span>
                </button>
              ))}
            </div>
          )}
          <span className="font-normal normal-case tracking-normal">Bookings always show on the calendar. The people added here also get a notice.</span>
        </div>
        {error && <div className="text-err">{error}</div>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button className={PRI} disabled={saving}>{saving ? "Creating..." : "Create link"}</button>
        </div>
      </form>
    </Veil>
  );
}

export function EmailPage({ erpName }: { erpName: string }) {
  return (
    <section className={cn(CARD, "p-5")}>
      <b>Email and WhatsApp for {erpName}</b>
      <p className="mt-2 text-ink-secondary">Invitations, changes, cancellations and reminders go out by email from {erpName}'s Mail Center, from its own sending address. They also show as the bell notification in the ERP and in My meetings.</p>
      <p className="mt-2 text-ink-secondary">WhatsApp reminders through Houzs Connect are not set up yet.</p>
    </section>
  );
}

export function LogPage({ log, people, error }: { log: { at: string; who: string; text: string }[] | null; people: Map<string, Person>; error: string | null }) {
  return (
    <section className={CARD}>
      {error && <p className="p-4 text-err">{error}</p>}
      {!log && !error && <p className="p-4 text-ink-muted">Loading...</p>}
      {log?.length === 0 && <p className="p-4 text-ink-muted">No room or link changes yet.</p>}
      {log?.map((entry, i) => <div key={i} className="border-t border-border/60 px-4 py-2.5 text-[13px] first:border-t-0"><b>{personName(entry.who, people)}</b> {entry.text}<span className="text-ink-muted"> · {fmtDay(ms(entry.at))} {fmtTime(ms(entry.at))}</span></div>)}
    </section>
  );
}

