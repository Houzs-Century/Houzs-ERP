import { bodyOf, clash, EVERYONE, json, meetingOf, meetings, note, now, withId, type Data, type Meeting, type Who } from "./diary";
import { guestAnswer } from "./guest-booking";
import { occurrences, repeats } from "./repeat";
import type { Item, Store } from "./store";

export { EVERYONE };

const gone = (what: string) => json({ error: `That ${what} is not there any more.` }, 404);

/** A small IT Hub for the copy: tickets and meetings only. No mail or invitation leaves.
 *  Uploads are kept in the table, so they are kept small. */
export const MAX_KEPT_BYTES = 2 * 1024 * 1024;

/** Invented colleagues offered in the pickers. */
export const PEOPLE = [
  { key: "aina@demo.invalid", name: "Aina Demo", email: "aina@demo.invalid", company: "Demo", department: "Sales" },
  { key: "bala@demo.invalid", name: "Bala Demo", email: "bala@demo.invalid", company: "Demo", department: "Logistics" },
  { key: "chong@demo.invalid", name: "Chong Demo", email: "chong@demo.invalid", company: "Demo", department: "IT" },
];

async function formOf(request: Request): Promise<{ fields: Partial<Record<string, string>>; files: File[] }> {
  const fields: Partial<Record<string, string>> = {};
  const files: File[] = [];
  for (const [name, value] of (await request.formData()).entries()) {
    if (typeof value === "string") fields[name] = value;
    else files.push(value as File);
  }
  return { fields, files };
}

const tooBig = (files: File[]) =>
  files.some((f) => f.size > MAX_KEPT_BYTES) ? json({ error: "The demo copy keeps files up to 2 MB." }, 400) : null;

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

async function keepFiles(store: Store, who: Who, owner: string, files: File[]) {
  const kept = [];
  for (const f of files) {
    const meta = { filename: f.name, mime: f.type || "application/octet-stream", size: f.size };
    const id = await store.add("file", who.company, { ...meta, owner }, toBase64(new Uint8Array(await f.arrayBuffer())));
    kept.push({ id, ...meta });
  }
  return kept;
}

async function fileAnswer(store: Store, item: Item): Promise<Response> {
  const stored = await store.bytes(item.id);
  if (stored === null) return gone("file");
  const bytes = Uint8Array.from(atob(stored), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    headers: {
      "content-type": String(item.data.mime),
      "content-disposition": `inline; filename="${String(item.data.filename).replace(/[^\w. -]/g, "_")}"`,
    },
  });
}

const codeOf = (item: Item) => `DEMO-${item.id}`;

const rowOf = (item: Item) => {
  const d = item.data;
  return {
    code: codeOf(item), type: d.type, priority: d.priority, status: d.status, title: d.title,
    created_at: d.created_at, updated_at: d.updated_at, assignee_name: d.assignee_name ?? null, unread: d.unread === true,
  };
};

const mine = (item: Item, who: Who) =>
  item.company === who.company && (item.data.reporter === who.reporter || item.data.reporter === EVERYONE);

const step = (id: number, kind: string, author: string, body: string | null, attachments: unknown[], to: string | null = null) => ({
  id, kind, author_kind: author === "IT (demo)" ? "developer" : "reporter", author_name: author,
  body, from_value: null, to_value: to, created_at: now(),
  attachments: attachments.map((a) => ({ ...(a as object), event_id: id })),
});

async function tickets(request: Request, url: URL, parts: string[], who: Who, store: Store): Promise<Response> {
  const all = (await store.list("ticket", null)).filter((t) => mine(t, who));
  const [, code, act] = parts;
  if (request.method === "GET") {
    if (!code) {
      const wanted = url.searchParams.get("status")?.split(",");
      const shown = all.filter((t) => !wanted || wanted.includes(String(t.data.status)));
      return json({ tickets: shown.reverse().map(rowOf) });
    }
    if (code === "unread-count") return json({ unread: all.filter((t) => t.data.unread === true).length });
  }
  if (request.method === "POST" && !code) {
    const { fields, files } = await formOf(request);
    const refused = tooBig(files);
    if (refused) return refused;
    const at = now();
    const author = fields.reporter_name ?? who.name;
    const id = await store.add("ticket", who.company, {
      reporter: who.reporter, title: fields.title ?? "", description: fields.description ?? "",
      type: fields.type ?? "bug", priority: fields.priority ?? "medium", status: "open",
      page_url: fields.page_url ?? null, occurred_at: fields.occurred_at ?? null,
      created_at: at, updated_at: at, unread: false, events: [],
    }, null);
    const item = (await store.get("ticket", id))!;
    const attached = await keepFiles(store, who, codeOf(item), files);
    await store.put(id, { ...item.data, events: [step(1, "created", author, null, attached)] });
    return json({ code: codeOf(item) }, 201);
  }
  const item = all.find((t) => codeOf(t) === code);
  if (!item) return gone("IT request");
  const events = (item.data.events ?? []) as unknown[];
  if (request.method === "GET") {
    if (item.data.unread === true) await store.put(item.id, { ...item.data, unread: false });
    const { code: _c, unread: _u, ...row } = rowOf(item);
    const { description, occurred_at, page_url } = item.data;
    return json({ ticket: { code, ...row, description, occurred_at, page_url }, events });
  }
  if (act === "replies") {
    if (item.data.status === "closed") return json({ error: "closed" }, 409);
    const { fields, files } = await formOf(request);
    const refused = tooBig(files);
    if (refused) return refused;
    const attached = await keepFiles(store, who, code!, files);
    const reply = step(events.length + 1, "comment", who.name, fields.body ?? null, attached);
    await store.put(item.id, { ...item.data, updated_at: now(), events: [...events, reply] });
    return json({ ok: true }, 201);
  }
  if (act === "confirm") {
    if (item.data.status !== "resolved") return json({ error: "not resolved" }, 409);
    const closed = step(events.length + 1, "status", who.name, null, [], "closed");
    await store.put(item.id, { ...item.data, status: "closed", updated_at: now(), events: [...events, closed] });
    return json({ ok: true });
  }
  return gone("IT request");
}

async function attachment(id: number, who: Who, store: Store): Promise<Response> {
  const file = await store.get("file", id);
  const ticket = (await store.list("ticket", null)).find((t) => codeOf(t) === file?.data.owner);
  return file && ticket && mine(ticket, who) ? fileAnswer(store, file) : gone("file");
}

const inIt = (m: Meeting, who: Who) => m.organizer === who.me || m.attendees.includes(who.me);

const meetingFields = (b: Data) => ({
  title: String(b.title ?? "(No title)"), start: b.start, end: b.end, roomId: b.roomId ?? null,
  organizer: b.organizer, attendees: b.attendees ?? [], notes: b.notes ?? null,
  video: { type: b.videoType ?? "none", url: b.videoUrl ?? "" }, reminders: b.reminders ?? null, guestEmails: b.guestEmails ?? [],
});

const roomFields = (b: Data) => ({
  name: b.name, location: b.location ?? "", address: b.address ?? "", floor: b.floor ?? "", seats: b.seats ?? 0,
  equipment: b.equipment ?? [], open_days: b.days ?? [1, 2, 3, 4, 5], open_from: b.openFrom ?? 9, open_to: b.openTo ?? 18,
  color: b.color ?? "", buffer_min: b.bufferMin ?? 0, max_hours: b.maxHours ?? 0, advance_days: b.advanceDays ?? 0,
  active: b.active !== false, closures: b.closures ?? [],
});

const msOf = (v: unknown) => Date.parse(String(v));

/** The meeting itself, plus the later ones of its series when the change is for "this and following". */
async function inScope(store: Store, item: Item, scope: unknown): Promise<Item[]> {
  if (scope !== "following" || !item.data.seriesId) return [item];
  return (await store.list("meeting", null)).filter(
    (m) => m.data.seriesId === item.data.seriesId && m.data.status !== "cancelled" && msOf(m.data.start) >= msOf(item.data.start),
  );
}

/** One booking, or a repeating one as entries that share a series. A later entry whose room is taken is left out. */
async function bookMeetings(store: Store, who: Who, body: Data): Promise<Response> {
  const repeating = repeats(body.repeat);
  if (repeating && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.repeatUntil))) {
    return json({ error: "Choose the date the meeting repeats until." }, 400);
  }
  const length = msOf(body.end) - msOf(body.start);
  if (!(length > 0)) return json({ error: "Choose a start and an end time." }, 400);
  const busy = await clash(store, who, body, new Set());
  if (busy) return busy;
  const seriesId = repeating ? crypto.randomUUID() : null;
  const ids: number[] = [];
  let skipped = 0;
  for (const at of occurrences(msOf(body.start), String(body.repeat), String(body.repeatUntil))) {
    const slot = { ...body, start: new Date(at).toISOString(), end: new Date(at + length).toISOString() };
    if (ids.length && (await clash(store, who, slot, new Set()))) {
      skipped++;
      continue;
    }
    ids.push(await store.add("meeting", "", {
      ...meetingFields(slot), bookedBy: who.me, status: "scheduled", startedAt: null, endedAt: null,
      seriesId, createdIn: who.company, linkId: null, guest: null,
    }, null));
  }
  await note(store, who, ids[0]!, `Booked ${String(body.title ?? "")}`);
  return json({ ids, created: ids.length, skipped, meetError: null }, 201);
}

async function changeMeetings(store: Store, who: Who, item: Item, body: Data): Promise<Response> {
  const targets = await inScope(store, item, body.scope);
  const moving = new Set(targets.map((t) => t.id));
  const shift = msOf(body.start) - msOf(item.data.start);
  const length = msOf(body.end) - msOf(body.start);
  const busy = await clash(store, who, body, moving);
  if (busy) return busy;
  let skipped = 0;
  for (const t of targets) {
    const start = msOf(t.data.start) + shift;
    const slot = t.id === item.id ? body : { ...body, start: new Date(start).toISOString(), end: new Date(start + length).toISOString() };
    if (t.id !== item.id && (await clash(store, who, slot, moving))) {
      skipped++;
      continue;
    }
    await store.put(t.id, { ...t.data, ...meetingFields(slot) });
  }
  await note(store, who, item.id, "Changed");
  return json({ changed: targets.length - skipped, skipped, meetError: null });
}

async function meetingsAnswer(request: Request, url: URL, parts: string[], who: Who, store: Store): Promise<Response> {
  if (parts[0] === "public") return guestAnswer(request, url, parts.slice(1), store);
  const [area, id, act, fileId] = parts;
  const get = request.method === "GET";
  switch (area) {
    case "bootstrap": {
      const self = { key: who.me, name: who.name, email: who.me, company: "Demo", department: "" };
      const rooms = (await store.list("room", null)).map(withId);
      const people = [self, ...PEOPLE.filter((p) => p.key !== who.me)];
      return json({ me: who.me, canManage: who.manages, rooms, people, unread: 0, meetConnected: false });
    }
    case "calendar": {
      const from = Date.parse(url.searchParams.get("from") ?? "");
      const to = Date.parse(url.searchParams.get("to") ?? "");
      const shown = (await meetings(store, who)).filter(
        (m) => m.status !== "cancelled" && Date.parse(String(m.end)) > from && Date.parse(String(m.start)) < to,
      );
      return json({ meetings: shown });
    }
    case "mine": {
      const shown = (await meetings(store, who)).filter((m) => m.status !== "cancelled" && inIt(m, who));
      return json({ meetings: shown, notifications: [] });
    }
    case "unread":
      return json({ unread: 0 });
    case "notifications":
      return json({ ok: true });
    case "log":
      return json({ log: (await store.list("log", null)).reverse().map((l) => ({ at: l.data.at, who: l.data.who, text: l.data.text })) });
    case "mail":
      return json(id === "claim" ? { mail: [] } : { ok: true });
    case "directory":
      return json({ ok: true });
    case "rooms": {
      const body = await bodyOf(request);
      if (!who.manages) return json({ error: "You need Manage meeting rooms to change a room." }, 403);
      if (!id) return json({ id: await store.add("room", "", roomFields(body), null) }, 201);
      const room = await store.get("room", Number(id));
      if (!room) return json({ error: "Room not found" }, 404);
      await store.put(room.id, { ...room.data, ...roomFields(body) });
      return json({ ok: true });
    }
    case "links": {
      if (get) return json({ links: (await store.list("link", null)).filter((l) => l.company === who.company).reverse().map(withId), nextCursor: null });
      const body = await bodyOf(request);
      if (!id) {
        const made = await store.add("link", who.company, {
          code: `demo-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, name: body.name ?? "", rooms: [], length: 480,
          days: [0, 1, 2, 3, 4, 5, 6], from: 0, to: 24, until: body.until ?? null, hosts: body.hosts ?? [], createdIn: who.company,
          active: true, createdBy: who.name, booked: 0, audience: body.audience ?? "anyone", owner: who.me,
        }, null);
        return json({ id: made }, 201);
      }
      const link = await store.get("link", Number(id));
      if (!link || link.company !== who.company) return json({ error: "Link not found" }, 404);
      await store.put(link.id, { ...link.data, active: body.active === true });
      return json({ ok: true });
    }
    case "meetings":
      break;
    default:
      return json({ error: "Not in the demo copy." }, 404);
  }

  if (!id) return bookMeetings(store, who, await bodyOf(request));
  const item = await store.get("meeting", Number(id));
  if (!item) return gone("meeting");
  const m = meetingOf(item, who) as Meeting;
  const mayChange = who.manages || m.organizer === who.me;
  if (get && act === "files") {
    const file = await store.get("file", Number(fileId));
    return file && file.data.owner === `meeting:${item.id}` ? fileAnswer(store, file) : gone("file");
  }
  if (get) {
    const history = (await store.list("log", null)).filter((l) => l.data.meetingId === item.id).map((l) => ({ at: l.data.at, who: l.data.who, text: l.data.text }));
    const files = (await store.list("file", `meeting:${item.id}`)).map((f) => ({ id: f.id, file_name: f.data.filename, size_bytes: f.data.size, mime_type: f.data.mime }));
    return json({ meeting: m, history, files });
  }
  if (!mayChange) return json({ error: "Only the organiser can change this meeting." }, 403);
  if (act === "files") {
    const { files } = await formOf(request);
    const refused = tooBig(files);
    if (refused) return refused;
    await keepFiles(store, who, `meeting:${item.id}`, files);
    return json({ ok: true }, 201);
  }
  if (request.method === "PATCH") return changeMeetings(store, who, item, await bodyOf(request));
  const change: Partial<Record<string, Data>> = {
    cancel: { status: "cancelled" },
    start: { status: "live", startedAt: now() },
    end: { status: "ended", endedAt: now() },
  };
  if (!act || !change[act]) return gone("meeting");
  const scope = act === "cancel" ? (await bodyOf(request)).scope : "one";
  for (const t of await inScope(store, item, scope)) await store.put(t.id, { ...t.data, ...change[act] });
  await note(store, who, item.id, `${act[0]!.toUpperCase()}${act.slice(1)}`);
  return json({ ok: true });
}

const header = (request: Request, name: string) => request.headers.get(name)?.trim() ?? "";

export async function hubAnswer(request: Request, url: URL, store: () => Store): Promise<Response> {
  const company = header(request, "authorization").split(":")[1] ?? "";
  if (!company) return json({ error: "no key" }, 401);
  const parts = url.pathname.replace(/^\/api\/v1\/sys\//, "").split("/");
  const who: Who = {
    company,
    reporter: header(request, "x-reporter-id"),
    me: header(request, "x-person-email").toLowerCase(),
    name: header(request, "x-person-name") || "You",
    manages: header(request, "x-can-manage-rooms") === "1",
  };
  switch (parts[0]) {
    case "tickets":
      return tickets(request, url, parts, who, store());
    case "attachments":
      return attachment(Number(parts[1]), who, store());
    case "meetings":
      return meetingsAnswer(request, url, parts.slice(1), who, store());
    case "health":
    case "ai-usage":
    case "page-speed":
      return json({ ok: true });
    default:
      return json({ error: "Not in the demo copy." }, 404);
  }
}
