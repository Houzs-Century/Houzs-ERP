
export const MIN = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;
export const GRID_FROM = 7;
export const GRID_TO = 23;
export const MIN_DRAG_SLOT_MS = 30 * MIN;
export const DEFAULT_SLOT_MS = HOUR;
export const DEFAULT_REPEAT_SPAN_DAYS = 56;
export const MALAYSIA_OFFSET_MS = 8 * HOUR;

export type Closure = { id?: number; from: string; to: string; reason: string };
export type Room = {
  id: number;
  name: string;
  location: string;
  address?: string;
  floor: string;
  seats: number;
  equipment: string[];
  open_days: number[];
  open_from: number;
  open_to: number;
  color: string;
  buffer_min: number;
  max_hours: number;
  advance_days: number;
  active: boolean;
  closures: Closure[];
};
export type Person = { key: string; name: string; email: string | null; company: string; department: string };
export type Reminder = { min: number; ch: ("erp" | "email" | "wa")[] };
export type Guest = { name: string; phone: string; email: string; company: string };
export type Meeting = {
  id: number;
  title: string;
  start: string;
  end: string;
  roomId: number | null;
  organizer: string;
  bookedBy: string;
  attendees: string[];
  notes: string | null;
  video: { type: "none" | "meet" | "zoom" | "link"; url: string };
  reminders: Reminder[] | null;
  status: "scheduled" | "live" | "ended";
  startedAt: string | null;
  endedAt: string | null;
  seriesId: string | null;
  createdIn: string;
  linkId: number | null;
  guest: Guest | null;
  guestEmails?: string[];
  emails?: { kind: string; to: string[]; sentAt: string | null; attempts: number; error: string | null }[];
};
export type Bootstrap = { me: string; canManage: boolean; rooms: Room[]; people: Person[]; unread: number; meetConnected?: boolean };
export type Notice = { id: number; meetingId: number | null; text: string; at: string; read: boolean };
export type GuestLink = {
  id: number;
  code: string;
  name: string;
  rooms: number[];
  length: number;
  days: number[];
  from: number;
  to: number;
  until: string | null;
  hosts: string[];
  createdIn: string;
  active: boolean;
  createdBy: string;
  booked: number;
  audience?: string;
};
type Conflict = {
  room: { id: number; title: string; start: number; end: number; organizer: string } | null;
  people: { key: string; meeting: { id: number; title: string; start: number; end: number } }[];
  rules: string[];
};
export type ConflictReply = {
  conflict: Conflict;
  suggestTime: string | null;
  suggestRooms: { id: number; name: string; seats: number; floor: string; equipment: string[] }[];
};
export type Draft = {
  id: number | null;
  title: string;
  start: number;
  end: number;
  roomId: number | null;
  organizer: string;
  attendees: string[];
  videoType: Meeting["video"]["type"];
  videoUrl: string;
  notes: string;
  guestEmails: string[];
  reminders: Reminder[];
  repeat: "none" | "daily" | "weekdays" | "weekly" | "monthly";
  repeatUntil: string | null;
  seriesId: string | null;
};

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const WEEK_DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const startOfDay = (timestamp: number) => {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};
export const startOfWeek = (timestamp: number) => {
  const date = new Date(startOfDay(timestamp));
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date.getTime();
};
export function monthGrid(anchor: number): { first: number; cellCount: number } {
  const anchorDate = new Date(anchor);
  const first = startOfWeek(new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1).getTime());
  const daysInMonth = new Date(anchorDate.getFullYear(), anchorDate.getMonth() + 1, 0).getDate();
  const leadingDays = Math.round((new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1).getTime() - first) / DAY);
  return { first, cellCount: Math.ceil((leadingDays + daysInMonth) / 7) * 7 };
}
export const addDays = (timestamp: number, dayCount: number) => {
  const date = new Date(timestamp);
  date.setDate(date.getDate() + dayCount);
  return date.getTime();
};
export const atHour = (day: number, hour: number, minute = 0) => {
  const date = new Date(day);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
};
export const isoDay = (timestamp: number) => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const fromIsoDay = (isoDate: string) => {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(year, month - 1, day).getTime();
};
export const minutesToHhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export const hhmm = (timestamp: number) => minutesToHhmm(minutesOfDay(timestamp));
export const withTime = (dayIso: string, time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return atHour(fromIsoDay(dayIso), hour, minute);
};
export const snapMinutes = (minutes: number, step = 15) => Math.round(minutes / step) * step;
export const minutesOfDay = (timestamp: number) => {
  const date = new Date(timestamp);
  return date.getHours() * 60 + date.getMinutes();
};

export function minutesToClock(minutesOfDayValue: number): string {
  const hour = Math.floor(minutesOfDayValue / 60);
  return `${hour % 12 || 12}:${String(minutesOfDayValue % 60).padStart(2, "0")} ${hour % 24 >= 12 ? "PM" : "AM"}`;
}
export const fmtTime = (timestamp: number): string => minutesToClock(minutesOfDay(timestamp));
export type MinutesStyle = "long" | "compact" | "decimal";
export function fmtMinutes(minutes: number, style: MinutesStyle): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (style === "decimal") return `${minutes / 60} h`;
  if (style === "compact") return rest ? `${hours}h ${rest}m` : `${hours}h`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
export const hourLabel = (hour: number, { isCompact = false }: { isCompact?: boolean } = {}) => `${hour % 12 || 12}${hour < 12 ? (isCompact ? "a" : " AM") : isCompact ? "p" : " PM"}`;
export function dragRangeToSlot(day: number, startMinute: number, endMinute: number): { start: number; end: number } {
  const start = atHour(day, 0) + Math.min(startMinute, endMinute) * MIN;
  const end = atHour(day, 0) + Math.max(startMinute, endMinute) * MIN;
  return { start, end: end - start < MIN_DRAG_SLOT_MS ? start + DEFAULT_SLOT_MS : end };
}
export const floorLabel = (floor: string) => (/^\d+$/.test(floor.trim()) ? `Level ${floor.trim()}` : floor);
export const countLabel = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;
export const fmtRange = (startTime: number, endTime: number, isCompact = false) => {
  const [startClock, endClock] = [fmtTime(startTime), fmtTime(endTime)];
  const startMeridiem = startClock.slice(-3);
  const shownStart = isCompact && startMeridiem === endClock.slice(-3) ? startClock.slice(0, -3) : startClock;
  return `${shownStart} - ${endClock}`;
};
export function fmtDay(timestamp: number): string {
  const date = new Date(timestamp);
  return `${DAY_NAMES[date.getDay()]}, ${date.getDate()} ${MONTH_NAMES[date.getMonth()].slice(0, 3)}`;
}
export function fmtDayLong(timestamp: number): string {
  const date = new Date(timestamp);
  return `${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][date.getDay()]}, ${date.getDate()} ${MONTH_NAMES[date.getMonth()]}`;
}
export function fmtDayHeading(day: number, now: number): string {
  const today = startOfDay(now);
  const prefix = day === today ? "Today · " : day === addDays(today, 1) ? "Tomorrow · " : "";
  return `${prefix}${fmtDayLong(day)}`;
}
export const ms = (iso: string) => Date.parse(iso);

export const peopleOf = (m: Pick<Meeting, "organizer" | "attendees">) => [m.organizer, ...m.attendees.filter((a) => a !== m.organizer)];

export function daysLabel(days: number[]): string {
  const daySet = [...days].sort((a, b) => a - b).join(",");
  if (daySet === "1,2,3,4,5") return "Mon - Fri";
  if (daySet === "1,2,3,4,5,6") return "Mon - Sat";
  if (days.length === 7) return "Every day";
  return [...days].sort((a, b) => a - b).map((d) => DAY_NAMES[d]).join(", ");
}

/** Outside the usual hours is allowed (overtime) but counted apart. */
export function inUsualHours(room: Room, start: number, end: number): boolean {
  const startHour = new Date(start).getHours() + new Date(start).getMinutes() / 60;
  const endHour = new Date(end).getHours() + new Date(end).getMinutes() / 60 || 24;
  return room.open_days.includes(new Date(start).getDay()) && startHour >= room.open_from && endHour <= room.open_to;
}

export function occupancy(room: Room, meetings: Meeting[], weekStart: number) {
  const inWeek = meetings.filter((meeting) => meeting.roomId === room.id && ms(meeting.start) >= weekStart && ms(meeting.start) < weekStart + 7 * DAY);
  const openMin = room.open_days.length * (room.open_to - room.open_from) * 60;
  let used = 0;
  let after = 0;
  for (const meeting of inWeek) {
    const lengthMin = (ms(meeting.end) - ms(meeting.start)) / MIN;
    if (inUsualHours(room, ms(meeting.start), ms(meeting.end))) used += lengthMin;
    else after += lengthMin;
  }
  return { bookings: inWeek.length, percent: openMin ? Math.round((used / openMin) * 100) : 0, usedHours: Math.round(used / 6) / 10, openHours: openMin / 60, afterHours: Math.round(after / 6) / 10 };
}

export function layoutDay<T extends { start: number; end: number }>(items: T[]): { item: T; lane: number; lanes: number; cluster: number }[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: { item: T; lane: number; lanes: number; cluster: number }[] = [];
  let cluster: { item: T; lane: number }[] = [];
  let lanes: number[] = [];
  let clusterEnd = 0;
  let clusterId = 0;
  const flush = () => {
    clusterId++;
    for (const clusterEntry of cluster) out.push({ ...clusterEntry, lanes: lanes.length, cluster: clusterId });
    cluster = [];
    lanes = [];
  };
  for (const entry of sorted) {
    if (cluster.length && entry.start >= clusterEnd) {
      flush();
      clusterEnd = 0;
    }
    let lane = lanes.findIndex((end) => end <= entry.start);
    if (lane < 0) {
      lane = lanes.length;
      lanes.push(entry.end);
    } else lanes[lane] = entry.end;
    cluster.push({ item: entry, lane });
    clusterEnd = Math.max(clusterEnd, entry.end);
  }
  flush();
  return out;
}

export const STATUS_TONE = {
  live: "bg-synced-bg text-synced",
  ended: "bg-surface-2 text-ink-secondary",
  scheduled: "bg-primary-soft text-primary-ink",
} satisfies Record<Meeting["status"], string>;

export type ColorBy = "room" | "company" | "me";
/** Companies reuse these in order (orange first, so Houzs green and the next company differ). */
export const ROOM_COLORS = ["#0b8043", "#3f51b5", "#f4511e", "#8e24aa", "#039be5", "#d81b60", "#616161", "#e67c00"];
const COMPANY_COLORS = [0, 7, 3, 1, 5, 4, 6].map((i) => ROOM_COLORS[i]);
export function companyColor(company: string, companies: string[]): string {
  const i = companies.indexOf(company);
  return i < 0 ? "#616161" : COMPANY_COLORS[i % COMPANY_COLORS.length];
}
export function meetingColor(meeting: Meeting, by: ColorBy, me: string, rooms: Room[], people: Map<string, Person>, companies: string[]): string {
  if (by === "company") return meeting.guest ? "#616161" : companyColor(people.get(meeting.organizer)?.company ?? "", companies);
  if (by === "me") return meeting.organizer === me || meeting.bookedBy === me ? "var(--meet-mine)" : peopleOf(meeting).includes(me) ? "#039be5" : "#9aa0a6";
  return rooms.find((room) => room.id === meeting.roomId)?.color ?? "#616161";
}

export const personName = (key: string, people: Map<string, Person>) => people.get(key)?.name ?? (key === "guest" ? "Guest" : key);
export const personLine = (key: string, people: Map<string, Person>) => {
  const person = people.get(key);
  return person ? [person.name, person.company, person.department].filter(Boolean).join(" · ") : key;
};

/** Today, or tomorrow 9am after 6pm. */
export function nextStart(now: number, anchor: number): number {
  if (anchor > startOfDay(now)) return atHour(anchor, 9);
  const hour = new Date(now).getHours();
  if (hour < 8) return atHour(now, 9);
  if (hour >= 18) return atHour(addDays(startOfDay(now), 1), 9);
  return Math.ceil(now / (30 * MIN)) * 30 * MIN;
}

/** The smallest free room that seats everyone, so two people are not put in a 12-seat room. */
export function bestRoom(rooms: Room[], people: number, busy: Set<number>): Room | null {
  return rooms.filter((room) => room.active && !busy.has(room.id) && room.seats >= people).sort((a, b) => a.seats - b.seats || a.name.localeCompare(b.name))[0] ?? null;
}

export function emptyDraft(me: string, start: number, end: number, roomId: number | null): Draft {
  return { id: null, title: "", start, end, roomId, organizer: me, attendees: [], videoType: "none", videoUrl: "", notes: "", guestEmails: [], reminders: [{ min: 15, ch: ["erp", "email"] }], repeat: "none", repeatUntil: null, seriesId: null };
}

export function draftFrom(meeting: Meeting): Draft {
  return {
    id: meeting.id,
    title: meeting.title,
    start: ms(meeting.start),
    end: ms(meeting.end),
    roomId: meeting.roomId,
    organizer: meeting.organizer,
    attendees: meeting.attendees,
    videoType: meeting.video.type,
    videoUrl: meeting.video.url,
    notes: meeting.notes ?? "",
    guestEmails: meeting.guestEmails ?? [],
    reminders: meeting.reminders ?? [],
    repeat: "none",
    repeatUntil: null,
    seriesId: meeting.seriesId,
  };
}

export function draftBody(draft: Draft) {
  return {
    title: draft.title.trim() || "(No title)",
    start: new Date(draft.start).toISOString(),
    end: new Date(draft.end).toISOString(),
    roomId: draft.roomId,
    organizer: draft.organizer,
    attendees: draft.attendees.filter((a) => a !== draft.organizer),
    videoType: draft.videoType,
    videoUrl: draft.videoType === "none" ? "" : draft.videoUrl.trim(),
    notes: draft.notes,
    guestEmails: draft.guestEmails,
    reminders: draft.reminders,
    repeat: draft.repeat,
    repeatUntil: draft.repeat === "none" ? null : draft.repeatUntil,
  };
}

export function readConflict(err: unknown): ConflictReply | null {
  const error = err as { status?: number; rawBody?: string } | null;
  if (error?.status !== 409 || !error.rawBody) return null;
  try {
    const reply = JSON.parse(error.rawBody) as Partial<ConflictReply>;
    return reply.conflict ? { conflict: reply.conflict, suggestTime: reply.suggestTime ?? null, suggestRooms: reply.suggestRooms ?? [] } : null;
  } catch {
    return null;
  }
}

export function busySentences(conflict: Conflict, people: Map<string, Person>): string[] {
  return conflict.people.map((busyPerson) => `${personName(busyPerson.key, people)} is in ${busyPerson.meeting.title} from ${fmtTime(busyPerson.meeting.start)} to ${fmtTime(busyPerson.meeting.end)}.`);
}

export const REMINDER_OPTIONS: [number, string][] = [
  [10, "10 minutes before"],
  [15, "15 minutes before"],
  [30, "30 minutes before"],
  [60, "1 hour before"],
  [1440, "1 day before"],
];
export const remLabel = (min: number) => REMINDER_OPTIONS.find(([v]) => v === min)?.[1] ?? `${min} minutes before`;

const MEETINGS_TABS = ["calendar", "mine", "rooms", "links", "email", "log"] as const;
export type MeetingsTab = (typeof MEETINGS_TABS)[number];
export const isMeetingsTab = (v: string | null): v is MeetingsTab => !!v && (MEETINGS_TABS as readonly string[]).includes(v);
export const VIEWS = ["day", "week", "workweek", "month", "rooms", "list"] as const;
export type CalView = (typeof VIEWS)[number];
export const VIEW_LABELS = { day: "Day", week: "Week", workweek: "Work week", month: "Month", rooms: "Rooms", list: "List" } satisfies Record<CalView, string>;
export const isView = (v: string | null): v is CalView => !!v && (VIEWS as readonly string[]).includes(v);

export function directoryTree(people: Person[]): { company: string; departments: { name: string; people: Person[] }[] }[] {
  const departmentsByCompany = new Map<string, Map<string, Person[]>>();
  for (const person of people) {
    const company = person.company || "Other";
    const department = person.department || "No department";
    if (!departmentsByCompany.has(company)) departmentsByCompany.set(company, new Map());
    const departmentMap = departmentsByCompany.get(company)!;
    if (!departmentMap.has(department)) departmentMap.set(department, []);
    departmentMap.get(department)!.push(person);
  }
  return [...departmentsByCompany.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([company, deps]) => ({
      company,
      departments: [...deps.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, peopleInDepartment]) => ({ name, people: peopleInDepartment.sort((x, y) => x.name.localeCompare(y.name)) })),
    }));
}

export const guestLinkUrl = (origin: string, code: string) => `${origin.replace(/\/+$/, "")}/book/${code}`;
