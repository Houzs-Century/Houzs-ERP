import type { Item, Store } from "./store";

/** The copy's shared meeting diary, read by the staff calendar and by a guest's booking page. */
export type Data = Record<string, unknown>;
export type Who = { company: string; reporter: string; me: string; name: string; manages: boolean };

/** In a seeded row, "*" stands for whoever is looking. */
export const EVERYONE = "*";

export const json = (body: unknown, status = 200) => Response.json(body, { status });
export const now = () => new Date().toISOString();
export const withId = (item: Item) => ({ ...item.data, id: item.id });

export async function bodyOf(request: Request): Promise<Data> {
  try {
    return (await request.json()) as Data;
  } catch {
    return {};
  }
}

export const meetingOf = (item: Item, who: Who) => {
  const person = (k: unknown) => (k === EVERYONE ? who.me : String(k));
  // The guest's token is the guest's alone.
  const { token: _token, ...d } = item.data;
  return { ...d, id: item.id, organizer: person(d.organizer), attendees: ((d.attendees ?? []) as unknown[]).map(person) };
};

export type Meeting = ReturnType<typeof meetingOf> & {
  status?: string; start?: string; end?: string; roomId?: number | null; title?: string; seriesId?: string | null;
};

export async function meetings(store: Store, who: Who): Promise<Meeting[]> {
  return (await store.list("meeting", null)).map((m) => meetingOf(m, who) as Meeting);
}

export const holdsRoom = (m: Meeting) => m.status !== "cancelled" && m.status !== "ended";

/** The answer that refuses a booking of a taken room, or null when the room is free. `moving` are the meetings being changed. */
export async function clash(store: Store, who: Who, body: Data, moving: ReadonlySet<number>): Promise<Response | null> {
  if (body.roomId == null) return null;
  const held = (await meetings(store, who)).find(
    (m) => !moving.has(m.id) && m.roomId === body.roomId && holdsRoom(m) &&
      Date.parse(String(m.start)) < Date.parse(String(body.end)) && Date.parse(String(m.end)) > Date.parse(String(body.start)),
  );
  if (!held) return null;
  const room = { id: held.id, title: held.title, start: Date.parse(String(held.start)), end: Date.parse(String(held.end)), organizer: held.organizer };
  return json({ error: "The room is taken at that time.", conflict: { room, people: [], rules: ["The room is taken at that time."] }, suggestTime: null, suggestRooms: [] }, 409);
}

export const note = (store: Store, who: Who, meetingId: number | null, text: string) =>
  store.add("log", who.company, { at: now(), who: who.name, text, meetingId }, null);
