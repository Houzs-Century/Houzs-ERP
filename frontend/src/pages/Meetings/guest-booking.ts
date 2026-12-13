import { DAY, MALAYSIA_OFFSET_MS, MIN, fmtDay, fmtMinutes, minutesToClock, minutesToHhmm, ms } from "../../lib/meetings";

export type LinkRoom = { id: number; name: string; seats: number; location: string; floor: string; equipment: string[]; openDays?: number[]; openFrom?: number; openTo?: number; maxHours?: number };
export type LinkInfo = { code: string; name: string; maxMinutes?: number; length: number; days: number[]; from: number; to: number; until: string | null; audience?: string; rooms?: LinkRoom[] };
export type Company = { name: string; departments: string[] };
export type DayInfo = { day: string; open: boolean; rooms: { id: number; closed: string | null; from?: number; to?: number; busy: { start: string; end: string }[] }[] };
export type Booking = { code: string; title?: string; people?: number | null; start: string; end: string; cancelled?: boolean; room: string | { name: string; floor: string; location: string } | null; floor?: string | null; location?: string | null };
export type BookingForm = { company: string; department: string; otherCompany: string; name: string; phone: string; email: string; title: string; people: number };
export type BusySpan = readonly [number, number];
export type MinuteWindow = [number, number];
export type Clash = { hit: BusySpan; next: number | null; other: LinkRoom | undefined };
export type PreviewGroup = [string, [string, string][]];
export type BookingPayload = { name: string; phone: string; email: string; company: string; department: string; title: string; people: number; roomId: number; start: string; end: string };

export type DayAvailability = {
  open: number;
  close: number;
  earliest: number;
  windowOf: (roomId: number) => MinuteWindow;
  busyOf: (roomId: number) => BusySpan[];
  closedOf: (roomId: number) => string | null;
  roomOpensAt: (roomId: number) => number;
};

export const OTHER = "__other";
export const EMPTY_BOOKING_FORM: BookingForm = { company: "", department: "", otherCompany: "", name: "", phone: "", email: "", title: "", people: 2 };

export const myDay = (timestampMs: number): string => new Date(timestampMs + MALAYSIA_OFFSET_MS).toISOString().slice(0, 10);
export const myMin = (timestampMs: number): number => Math.round(((timestampMs + MALAYSIA_OFFSET_MS) % DAY) / MIN);
export const at = (day: string, minute: number): string => `${day}T${minutesToHhmm(minute)}:00+08:00`;

export function resolveCompanyName(form: BookingForm): string {
  return form.company === OTHER ? form.otherCompany.trim() : form.company;
}

export function isOurCompany(form: BookingForm): boolean {
  return !!form.company && form.company !== OTHER;
}

export function departmentsFor(companies: Company[], form: BookingForm): string[] {
  return companies.find((c) => c.name === form.company)?.departments ?? [];
}

export function listBookableDays(link: LinkInfo, nowMs: number): string[] {
  const bookableDays: string[] = [];
  for (let i = 0; bookableDays.length < 14 && i < 60; i++) {
    const dayKey = myDay(nowMs + i * DAY);
    const weekday = new Date(`${dayKey}T12:00:00+08:00`).getUTCDay();
    if (link.until && dayKey > link.until) break;
    const roomOpen = !link.rooms?.length || link.rooms.some((r) => !r.openDays || r.openDays.includes(weekday));
    const lateToday = i === 0 && myMin(nowMs) >= Math.min(link.to * 60, Math.max(...(link.rooms ?? []).map((r) => (r.openTo ?? 24) * 60), 0) || link.to * 60) - 15;
    if (link.days.includes(weekday) && roomOpen && !lateToday) bookableDays.push(dayKey);
  }
  return bookableDays;
}

export function createDayAvailability(link: LinkInfo, dayNow: DayInfo | null, chosen: string | null, nowMs: number): DayAvailability {
  const dayRoom = (roomId: number) => dayNow?.rooms.find((r) => r.id === roomId);
  const openWins = (dayNow?.rooms ?? []).filter((r) => !r.closed && r.from !== undefined && r.to !== undefined);
  const open = openWins.length ? Math.min(...openWins.map((r) => r.from ?? 0)) : Math.max(link.from * 60, 8 * 60);
  const close = openWins.length ? Math.max(...openWins.map((r) => r.to ?? 1440)) : Math.min(link.to * 60, 20 * 60);
  const earliest = chosen === myDay(nowMs) ? Math.ceil((myMin(nowMs) + 1) / 15) * 15 : 0;
  return {
    open,
    close,
    earliest,
    windowOf: (roomId) => [Math.max(dayRoom(roomId)?.from ?? open, earliest), dayRoom(roomId)?.to ?? close],
    busyOf: (roomId) => (dayRoom(roomId)?.busy ?? []).map((b) => [myMin(ms(b.start)), myMin(ms(b.end)) || 1440] as const),
    closedOf: (roomId) => dayRoom(roomId)?.closed ?? null,
    roomOpensAt: (roomId) => dayRoom(roomId)?.from ?? open,
  };
}

export function roomMaxMinutes(rooms: LinkRoom[], linkMax: number, roomId: number | null): number {
  const room = rooms.find((r) => r.id === roomId);
  return room?.maxHours ? Math.min(linkMax, room.maxHours * 60) : linkMax;
}

export function findFirstFreeStart(availability: DayAvailability, roomId: number, lengthMinutes: number): number | null {
  const busy = availability.busyOf(roomId);
  const [windowStart, windowEnd] = availability.windowOf(roomId);
  let slotStart = Math.ceil(windowStart / 30) * 30;
  while (slotStart + lengthMinutes <= windowEnd && busy.some(([a, b]) => slotStart < b && a < slotStart + lengthMinutes)) slotStart += 30;
  return slotStart + lengthMinutes <= windowEnd ? slotStart : null;
}

export function findClash(params: { room: LinkRoom | null; from: number | null; to: number | null; rooms: LinkRoom[]; people: number; availability: DayAvailability }): Clash | null {
  const { room, from, to, rooms, people, availability } = params;
  if (!room || from === null || to === null) return null;
  const busy = availability.busyOf(room.id);
  const hit = busy.find(([a, b]) => from < b && a < to);
  if (!hit) return null;
  const length = to - from;
  const end = availability.windowOf(room.id)[1];
  let slotStart = hit[1];
  while (slotStart + length <= end && busy.some(([a, b]) => slotStart < b && a < slotStart + length)) slotStart += 15;
  const other = rooms.find((r) => {
    if (r.id === room.id || (r.seats && r.seats < people) || availability.closedOf(r.id)) return false;
    const [a0, b0] = availability.windowOf(r.id);
    return from >= a0 && to <= b0 && !availability.busyOf(r.id).some(([a, b]) => from < b && a < to);
  });
  return { hit, next: slotStart + length <= end ? slotStart : null, other };
}

export function missingFields(params: { form: BookingForm; departments: string[]; room: LinkRoom | null; from: number | null; to: number | null; maxMinutes: number; availability: DayAvailability; hasClash: boolean }): string[] {
  const { form, departments, room, from, to, maxMinutes, availability, hasClash } = params;
  const missing: string[] = [];
  if (!resolveCompanyName(form)) missing.push("your company");
  if (isOurCompany(form) && departments.length && !form.department) missing.push("your department");
  if (!form.name.trim()) missing.push("your name");
  if (!form.phone.trim()) missing.push("phone");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim())) missing.push("a valid email");
  if (!room) missing.push("a room");
  if (from === null || to === null) missing.push("a time");
  if (!form.title.trim()) missing.push("a meeting title");
  if (room && room.seats && room.seats < form.people) missing.push(`a room for ${form.people} people`);
  if (room && availability.closedOf(room.id)) missing.push("an open room");
  if (room && from !== null && to !== null) {
    const [windowStart, windowEnd] = availability.windowOf(room.id);
    if (from < windowStart || to > windowEnd) missing.push(`a time inside ${room.name}'s hours (${minutesToClock(windowStart)} - ${minutesToClock(windowEnd)})`);
  }
  if (from !== null && to !== null && to - from > maxMinutes) missing.push(`at most ${fmtMinutes(maxMinutes, "long")}`);
  if (hasClash) missing.push("a free time");
  return missing;
}

export function buildBookingPayload(params: { form: BookingForm; roomId: number; day: string; from: number; to: number }): BookingPayload {
  const { form, roomId, day, from, to } = params;
  return {
    name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim(), company: resolveCompanyName(form), department: isOurCompany(form) ? form.department : "",
    title: form.title.trim(), people: form.people, roomId, start: at(day, from), end: at(day, to),
  };
}

export function buildTimeTicks(open: number, close: number): number[] {
  const firstHour = Math.floor(open / 60);
  const lastHour = Math.ceil(close / 60);
  const stepHours = Math.max(1, Math.ceil((lastHour - firstHour) / 4));
  const ticks: number[] = [];
  for (let hour = firstHour; hour < lastHour; hour += stepHours) ticks.push(hour * 60);
  if (ticks.length && lastHour * 60 - ticks[ticks.length - 1] < stepHours * 30) ticks.pop();
  ticks.push(lastHour * 60);
  return ticks;
}

export function percentAcross(minute: number, open: number, close: number): string {
  return `${((minute - open) / (close - open)) * 100}%`;
}

export function listStartMinutes(windowStart: number, windowEnd: number): number[] {
  const startMinutes: number[] = [];
  for (let minute = Math.ceil(windowStart / 15) * 15; minute <= windowEnd - 15; minute += 15) startMinutes.push(minute);
  return startMinutes;
}

export function listEndMinutes(from: number | null, windowEnd: number, maxMinutes: number): number[] {
  const endMinutes: number[] = [];
  if (from !== null) for (let minute = from + 15; minute <= Math.min(windowEnd, from + maxMinutes); minute += 15) endMinutes.push(minute);
  return endMinutes;
}

export function buildPreviewGroups(params: { form: BookingForm; room: LinkRoom | null; chosen: string | null; from: number | null; to: number | null }): PreviewGroup[] {
  const { form, room, chosen, from, to } = params;
  return [
    ["Who", [["Company", resolveCompanyName(form)], ["Department", form.company === OTHER ? (form.otherCompany ? "Visitor" : "") : form.department], ["Name", form.name.trim()], ["Contact", [form.phone.trim(), form.email.trim()].filter(Boolean).join(" · ")]]],
    ["When", [["Room", room?.name ?? ""], ["Date", chosen && (room || from !== null) ? fmtDay(ms(at(chosen, 720))) : ""], ["Time", from !== null && to !== null ? `${minutesToClock(from)} - ${minutesToClock(to)}` : ""]]],
    ["Meeting", [["Title", form.title.trim()], ["People", `${form.people}`]]],
  ];
}

export function countFilledSteps(params: { form: BookingForm; departments: string[]; room: LinkRoom | null; from: number | null; to: number | null }): number {
  const { form, departments, room, from, to } = params;
  const companyName = resolveCompanyName(form);
  return [companyName, !!companyName && (form.company === OTHER || !departments.length || !!form.department), form.name.trim(), form.phone.trim(), form.email.trim(), room, from !== null && to !== null, form.title.trim(), true].filter(Boolean).length;
}

export function buildBookingSummary(params: { isReady: boolean; room: LinkRoom | null; from: number | null; to: number | null; chosen: string | null; missing: string[] }): string {
  const { isReady, room, from, to, chosen, missing } = params;
  return isReady && room && from !== null && to !== null && chosen ? `${room.name}, ${fmtDay(ms(at(chosen, 720)))}, ${minutesToClock(from)} - ${minutesToClock(to)}` : `Still needed: ${missing.join(", ")}`;
}
