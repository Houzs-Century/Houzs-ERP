import { bodyOf, clash, holdsRoom, json, meetings, now, note, type Data, type Who } from "./diary";
import type { Item, Store } from "./store";

/** The public booking page's calls, for a link made in the copy. No mail leaves. */
const HOUR = 3_600_000;
const COMPANIES = [{ name: "Demo Company", departments: ["Sales", "Logistics", "IT"] }];

const inactive = () => json({ error: "This booking link is not active." }, 404);
const noBooking = () => json({ error: "Booking not found" }, 404);
const refused = (error: string) => json({ error }, 400);

const myDay = (at: number) => new Date(at + 8 * HOUR).toISOString().slice(0, 10);
const midnight = (day: string) => Date.parse(`${day}T00:00:00+08:00`);
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

async function linkOf(store: Store, code: string): Promise<Item | null> {
  const link = (await store.list("link", null)).find((l) => l.data.code === code);
  if (!link || link.data.active !== true) return null;
  return link.data.until && myDay(Date.now()) > String(link.data.until) ? null : link;
}

const openRooms = async (store: Store) => (await store.list("room", null)).filter((r) => r.data.active !== false);

const roomView = (r: Item) => {
  const d = r.data;
  return {
    id: r.id, name: d.name, seats: d.seats, location: d.location, floor: d.floor, equipment: d.equipment,
    openDays: d.open_days, openFrom: d.open_from, openTo: d.open_to, maxHours: d.max_hours,
  };
};

const closedReason = (room: Item, day: string): string | null => {
  if (!((room.data.open_days ?? []) as number[]).includes(weekday(day))) return "Closed that day";
  const closure = ((room.data.closures ?? []) as Data[]).find((c) => String(c.from) <= day && day <= String(c.to));
  return closure ? String(closure.reason ?? "Closed") : null;
};

async function dayAnswer(store: Store, who: Who, day: string): Promise<Response> {
  const from = midnight(day);
  const held = (await meetings(store, who)).filter(
    (m) => holdsRoom(m) && Date.parse(String(m.end)) > from && Date.parse(String(m.start)) < from + 24 * HOUR,
  );
  const rooms = (await openRooms(store)).map((r) => ({
    id: r.id, closed: closedReason(r, day), from: Number(r.data.open_from) * 60, to: Number(r.data.open_to) * 60,
    busy: held.filter((m) => m.roomId === r.id).map((m) => ({ start: m.start, end: m.end })),
  }));
  return json({ day, open: rooms.some((r) => !r.closed), rooms });
}

const bookingView = (meeting: Item, room: Item | undefined) => {
  const d = meeting.data;
  return {
    code: `DEMO-${meeting.id}`, title: d.title, people: d.people ?? null, start: d.start, end: d.end,
    cancelled: d.status === "cancelled",
    room: room ? { name: room.data.name, floor: room.data.floor, location: room.data.location } : null,
  };
};

async function book(request: Request, store: Store, who: Who, link: Item): Promise<Response> {
  const b = await bodyOf(request);
  const start = Date.parse(String(b.start));
  const end = Date.parse(String(b.end));
  if (!String(b.name ?? "").trim() || !String(b.title ?? "").trim()) return refused("Fill in your name and a meeting title.");
  if (!(start > Date.now()) || !(end > start)) return refused("Pick a time that has not passed.");
  const room = (await openRooms(store)).find((r) => r.id === b.roomId);
  const day = myDay(start);
  if (!room || closedReason(room, day)) return refused("That room is not open then.");
  if (start < midnight(day) + Number(room.data.open_from) * HOUR || end > midnight(day) + Number(room.data.open_to) * HOUR) {
    return refused("That time is outside the room's hours.");
  }
  const slot = { roomId: room.id, start: new Date(start).toISOString(), end: new Date(end).toISOString() };
  const busy = await clash(store, who, slot, new Set());
  if (busy) return busy;
  const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, "");
  const data = {
    ...slot, title: String(b.title), organizer: link.data.owner, bookedBy: "guest", attendees: link.data.hosts ?? [],
    notes: null, video: { type: "none", url: "" }, reminders: null, guestEmails: [], status: "scheduled", startedAt: null,
    endedAt: null, seriesId: null, createdIn: link.data.createdIn, linkId: link.id, people: b.people ?? null, token,
    guest: { name: b.name, phone: b.phone ?? "", email: b.email ?? "", company: b.company ?? "" },
  };
  const id = await store.add("meeting", "", data, null);
  await store.put(link.id, { ...link.data, booked: Number(link.data.booked ?? 0) + 1 });
  await note(store, who, id, `Booked ${data.title} from a booking link`);
  return json({ token, booking: bookingView({ id, company: "", data }, room) }, 201);
}

async function booking(request: Request, store: Store, who: Who, token: string, act: string | undefined): Promise<Response> {
  const meeting = (await store.list("meeting", null)).find((m) => m.data.token === token);
  if (!meeting) return noBooking();
  if (act === "cancel" && request.method === "POST") {
    await store.put(meeting.id, { ...meeting.data, status: "cancelled", cancelledAt: now() });
    await note(store, who, meeting.id, "Cancelled by the guest");
    return json({ ok: true });
  }
  const room = (await store.list("room", null)).find((r) => r.id === meeting.data.roomId);
  return json({ booking: bookingView(meeting, room) });
}

/** `parts` is the path after `meetings/public/`. */
export async function guestAnswer(request: Request, url: URL, parts: string[], store: Store): Promise<Response> {
  const [area, key = "", act] = parts;
  const who: Who = { company: "", reporter: "guest", me: "guest", name: "Guest", manages: false };
  if (area === "bookings") return booking(request, store, who, key, act);
  const link = area === "links" ? await linkOf(store, key) : null;
  if (!link) return inactive();
  if (act === "book" && request.method === "POST") return book(request, store, who, link);
  if (act === "day" || act === "slots") return dayAnswer(store, who, url.searchParams.get("day") ?? myDay(Date.now()));
  const d = link.data;
  const rooms = (await openRooms(store)).map(roomView);
  const view = { code: d.code, name: d.name, length: d.length, maxMinutes: d.length, days: d.days, from: d.from, to: d.to, until: d.until, audience: d.audience, rooms };
  return json({ link: view, companies: COMPANIES });
}
