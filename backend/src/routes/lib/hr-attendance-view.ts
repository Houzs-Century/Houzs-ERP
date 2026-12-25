/* Pure pieces of the punch clock (routes/attendance.ts) and the Attendance
 * tab (routes/hr-attendance.ts), HC-0125 phase 2: the wire shape of a day,
 * what a punch should do given what is already stored, and the times an HR
 * correction resolves to. Tested without a database. */
import {
  FORGOTTEN_OUT_AFTER_HOURS,
  FORGOTTEN_OUT_NOT_BEFORE_MIN,
  FORGOTTEN_OUT_ON_TRIP_HOURS,
  computeAttendanceDay,
  distanceLabel,
  halfLeaveLabel,
  instantOnWorkDate,
  minutesFromWorkDate,
  mytDate,
  workClock,
  type AttendanceRules,
  type AttendanceStatus,
  type GeoResult,
  type PunchSource,
} from "../../scm/shared/hr-attendance";
import { hhmmToMin } from "../../scm/shared/hr-pay-rules";
import { daySummary, normalizeSegments, type PunchMark, type Segment } from "./hr-attendance-segments";

export type AttendanceRow = {
  id: number;
  employee_id: number;
  work_date: string;
  status: string;
  half_leave_status: string | null;
  half_leave_period: string | null;
  clock_in_at: string | null;
  clock_out_at: string | null;
  in_source: string | null;
  out_source: string | null;
  in_lat: number | null;
  in_lng: number | null;
  in_accuracy_m: number | null;
  in_geo: string | null;
  in_site_id: number | null;
  in_distance_m: number | null;
  in_photo_key: string | null;
  out_lat: number | null;
  out_lng: number | null;
  out_accuracy_m: number | null;
  out_geo: string | null;
  out_site_id: number | null;
  out_distance_m: number | null;
  out_photo_key: string | null;
  notes: string | null;
  segments: unknown;
};

export type PunchSide = {
  at: string;
  clock: string;
  source: PunchSource | null;
  geo: GeoResult | null;
  siteName: string | null;
  distanceM: number | null;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  hasPhoto: boolean;
};

/** One clock pair of the day, shaped for the phone / tab. */
export type ViewSegment = { in: PunchSide; out: PunchSide | null };

export type AttendanceView = {
  id: number;
  employeeId: number;
  workDate: string;
  status: AttendanceStatus;
  halfLeave: string | null;
  in: PunchSide | null;
  out: PunchSide | null;
  open: boolean;
  forgotOut: boolean;
  shiftEndMin: number;
  lateMin: number;
  /** The lateness from the punch when HR reduced or cancelled it, else null. */
  lateBeforeAdjustMin: number | null;
  regularMin: number;
  otMin: number;
  shortfallMin: number;
  spanMin: number | null;
  notes: string | null;
  segments: ViewSegment[];
};

/** Postgres hands timestamptz back as "2026-10-22 08:01:00.12+08" (a bare
 *  "+08" offset JS will not parse) or as ISO; normalise both. */
export const asDate = (v: string): Date => new Date(v.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));

function side(row: AttendanceRow, which: "in" | "out", siteNames: ReadonlyMap<number, string>): PunchSide | null {
  const at = which === "in" ? row.clock_in_at : row.clock_out_at;
  if (!at) return null;
  const siteId = which === "in" ? row.in_site_id : row.out_site_id;
  return {
    at: asDate(at).toISOString(),
    clock: workClock(minutesFromWorkDate(row.work_date, asDate(at))),
    source: (which === "in" ? row.in_source : row.out_source) as PunchSource | null,
    geo: (which === "in" ? row.in_geo : row.out_geo) as GeoResult | null,
    siteName: siteId != null ? siteNames.get(siteId) ?? null : null,
    distanceM: which === "in" ? row.in_distance_m : row.out_distance_m,
    lat: which === "in" ? row.in_lat : row.out_lat,
    lng: which === "in" ? row.in_lng : row.out_lng,
    accuracyM: which === "in" ? row.in_accuracy_m : row.out_accuracy_m,
    hasPhoto: !!(which === "in" ? row.in_photo_key : row.out_photo_key),
  };
}

function markSide(mark: PunchMark, workDate: string, siteNames: ReadonlyMap<number, string>): PunchSide {
  return {
    at: asDate(mark.at).toISOString(),
    clock: workClock(minutesFromWorkDate(workDate, asDate(mark.at))),
    source: mark.source,
    geo: mark.geo,
    siteName: mark.siteId != null ? siteNames.get(mark.siteId) ?? null : null,
    distanceM: mark.distanceM,
    lat: mark.lat,
    lng: mark.lng,
    accuracyM: mark.accuracyM,
    hasPhoto: !!mark.photoKey,
  };
}

/** The hr_attendance summary columns for a day's segments: the FIRST clock-in and
 *  the LAST clock-out (null while open), plus the segments. Every existing reader
 *  and the OT / dock maths keep reading clock_in_at / clock_out_at, unchanged. */
export function segmentSummaryColumns(segments: Segment[]) {
  const { firstIn, lastOut } = daySummary(segments);
  return {
    segments,
    clock_in_at: firstIn ? firstIn.at : null,
    in_source: firstIn ? firstIn.source : null,
    in_lat: firstIn ? firstIn.lat : null,
    in_lng: firstIn ? firstIn.lng : null,
    in_accuracy_m: firstIn ? firstIn.accuracyM : null,
    in_geo: firstIn ? firstIn.geo : null,
    in_site_id: firstIn ? firstIn.siteId : null,
    in_distance_m: firstIn ? firstIn.distanceM : null,
    in_photo_key: firstIn ? firstIn.photoKey : null,
    clock_out_at: lastOut ? lastOut.at : null,
    out_source: lastOut ? lastOut.source : null,
    out_lat: lastOut ? lastOut.lat : null,
    out_lng: lastOut ? lastOut.lng : null,
    out_accuracy_m: lastOut ? lastOut.accuracyM : null,
    out_geo: lastOut ? lastOut.geo : null,
    out_site_id: lastOut ? lastOut.siteId : null,
    out_distance_m: lastOut ? lastOut.distanceM : null,
    out_photo_key: lastOut ? lastOut.photoKey : null,
  };
}

/** The day's clock pairs: the stored segments, or — for a row from before actual
 *  clocking — the single clock_in/out pair synthesised from the summary columns. */
export function rowSegments(row: AttendanceRow): Segment[] {
  const stored = normalizeSegments(row.segments);
  if (stored.length) return stored;
  if (!row.clock_in_at) return [];
  const inMark: PunchMark = {
    at: asDate(row.clock_in_at).toISOString(),
    source: row.in_source as PunchMark["source"],
    lat: row.in_lat,
    lng: row.in_lng,
    accuracyM: row.in_accuracy_m,
    geo: row.in_geo as PunchMark["geo"],
    siteId: row.in_site_id,
    distanceM: row.in_distance_m,
    photoKey: row.in_photo_key,
  };
  const outMark: PunchMark | null = row.clock_out_at
    ? {
        at: asDate(row.clock_out_at).toISOString(),
        source: row.out_source as PunchMark["source"],
        lat: row.out_lat,
        lng: row.out_lng,
        accuracyM: row.out_accuracy_m,
        geo: row.out_geo as PunchMark["geo"],
        siteId: row.out_site_id,
        distanceM: row.out_distance_m,
        photoKey: row.out_photo_key,
      }
    : null;
  return [{ in: inMark, out: outMark }];
}

export function attendanceView(row: AttendanceRow, rules: AttendanceRules, siteNames: ReadonlyMap<number, string>, now: Date, onTrip: boolean): AttendanceView {
  const inMin = row.clock_in_at ? minutesFromWorkDate(row.work_date, asDate(row.clock_in_at)) : null;
  const outMin = row.clock_out_at ? minutesFromWorkDate(row.work_date, asDate(row.clock_out_at)) : null;
  const state = punchDayState(row, now, onTrip);
  const stale = state === "forgotten" && outMin == null;
  const open = state === "open";
  const forgotOut = state === "forgotten";
  const day = inMin != null ? computeAttendanceDay(inMin, stale ? inMin : outMin ?? minutesFromWorkDate(row.work_date, now), rules) : null;
  return {
    id: row.id,
    employeeId: row.employee_id,
    workDate: row.work_date,
    status: row.status as AttendanceStatus,
    halfLeave: halfLeaveLabel(row.half_leave_status, row.half_leave_period),
    in: side(row, "in", siteNames),
    out: side(row, "out", siteNames),
    open,
    forgotOut,
    shiftEndMin: rules.endMin,
    lateMin: day?.lateMin ?? 0,
    lateBeforeAdjustMin: inMin != null && rules.lateCapMin !== undefined ? computeAttendanceDay(inMin, inMin, { ...rules, lateCapMin: undefined }).lateMin : null,
    regularMin: stale ? 0 : day?.regularWorkMin ?? 0,
    otMin: open || stale ? 0 : day?.otMin ?? 0,
    shortfallMin: open || stale || !day ? 0 : day.shortfallMin,
    spanMin: inMin != null && !stale ? Math.max(0, (outMin ?? minutesFromWorkDate(row.work_date, now)) - inMin) : null,
    notes: row.notes,
    segments: rowSegments(row).map((s) => ({ in: markSide(s.in, row.work_date, siteNames), out: s.out ? markSide(s.out, row.work_date, siteNames) : null })),
  };
}

/** Is an open punch a forgotten clock-out rather than a long day? */
export function isForgottenOpenPunch(clockInAt: Date, now: Date, onTrip: boolean): boolean {
  return clockInAt.getTime() < (onTrip ? tripCrewCutoff(now) : forgottenCutoff(now)).getTime();
}

/** Where a punched day stands. "forgotten" has no real clock-out: still open past the
 *  cutoff (nothing is filled in for it), or closed by the retired auto clock-out. */
export type PunchDayState = "none" | "open" | "forgotten" | "closed";

export function punchDayState(p: { clock_in_at: string | null; clock_out_at: string | null; out_source: string | null }, now: Date, onTrip: boolean): PunchDayState {
  if (!p.clock_in_at) return "none";
  if (p.clock_out_at) return p.out_source === "AUTO" ? "forgotten" : "closed";
  return isForgottenOpenPunch(asDate(p.clock_in_at), now, onTrip) ? "forgotten" : "open";
}

/** The photo of one clock pair's side; a day stored before clock pairs has only its summary photos. */
export function punchPhotoKey(
  row: { in_photo_key: string | null; out_photo_key: string | null; segments: unknown },
  which: "in" | "out",
  pair: number | null,
): string | null {
  const stored = normalizeSegments(row.segments);
  if (pair == null || stored.length === 0) return which === "out" ? row.out_photo_key : row.in_photo_key;
  const seg = stored.at(pair);
  if (!seg) return null;
  return which === "out" ? seg.out?.photoKey ?? null : seg.in.photoKey;
}

/** The oldest clock-in instant an open punch may have and still be a live shift:
 *  within the hour limit, or on the calendar day that is still open until 03:00. */
export function forgottenCutoff(now: Date): Date {
  const byHours = now.getTime() - FORGOTTEN_OUT_AFTER_HOURS * 3600_000;
  const openDay = mytDate(new Date(now.getTime() - FORGOTTEN_OUT_NOT_BEFORE_MIN * 60_000));
  return new Date(Math.min(byHours, instantOnWorkDate(openDay, 0).getTime()));
}

/** The same for someone on a lorry trip that day: never earlier than the plain cutoff allows. */
export function tripCrewCutoff(now: Date): Date {
  return new Date(Math.min(forgottenCutoff(now).getTime(), now.getTime() - FORGOTTEN_OUT_ON_TRIP_HOURS * 3600_000));
}

export type PunchPlan =
  | { kind: "insert" }
  | { kind: "stamp-in"; rowId: number }
  | { kind: "already-in"; rowId: number }
  | { kind: "already-out"; rowId: number; clock: string }
  | { kind: "reopen"; rowId: number }
  | { kind: "stamp-out"; rowId: number }
  | { kind: "no-open-punch" };

/* What a phone punch does. `today` is the employee's row for today's work
 * date; `open` is their newest row with a clock-in and no clock-out that is
 * NOT forgotten (a forgotten one stays open for HR and is never acted on).
 *   CLOCK_IN : a second tap while clocked in is a no-op; a day already clocked
 *              out REOPENS (HC-0125 multi-punch, owner 2026-11-25) — a worker
 *              who clocked out and goes back on duty taps in again, so the day
 *              runs from the first clock-in to the last clock-out and overtime
 *              counts the whole span. The reopen keeps the first clock-in (and
 *              its lateness) and drops the last clock-out, re-stamped on the
 *              next clock-out.
 *   CLOCK_OUT: closes the open punch even when it started yesterday, which is
 *              the driver back after midnight; a day already closed is refused. */
export function planPunch(
  action: "CLOCK_IN" | "CLOCK_OUT",
  today: { id: number; clock_in_at: string | null; clock_out_at: string | null; work_date: string } | null,
  open: { id: number } | null,
): PunchPlan {
  if (action === "CLOCK_IN") {
    if (open) return { kind: "already-in", rowId: open.id };
    if (!today) return { kind: "insert" };
    if (!today.clock_in_at) return { kind: "stamp-in", rowId: today.id };
    if (today.clock_out_at) return { kind: "reopen", rowId: today.id };
    return { kind: "already-in", rowId: today.id };
  }
  if (open) return { kind: "stamp-out", rowId: open.id };
  if (today?.clock_out_at) {
    return { kind: "already-out", rowId: today.id, clock: workClock(minutesFromWorkDate(today.work_date, asDate(today.clock_out_at))) };
  }
  return { kind: "no-open-punch" };
}

export type PunchGates = { requireSelfie: boolean; requireOnSite: boolean };

/* HC-0125 punch gates. A recording punch (insert / stamp-in / stamp-out) is
 * refused when a gate is on and unmet; an already-in re-tap, and the refusals
 * planPunch already returned, are never gated. Returns the refusal to send
 * (error code + a sentence for the phone), or null to let the punch through. */
export function punchGateRefusal(
  gates: PunchGates,
  planKind: PunchPlan["kind"],
  hasPhoto: boolean,
  loc: { geo: GeoResult | null; siteName: string | null; distanceM: number | null },
): { error: string; message: string } | null {
  const recording = planKind === "insert" || planKind === "stamp-in" || planKind === "stamp-out" || planKind === "reopen";
  if (!recording) return null;
  if (gates.requireSelfie && !hasPhoto) {
    return { error: "photo_required", message: "A photo is required to clock in or out. Tap again and take the selfie." };
  }
  if (gates.requireOnSite && loc.geo !== "IN") {
    const message =
      loc.geo === "OUT" && loc.distanceM != null
        ? `You are ${distanceLabel(loc.distanceM)} from ${loc.siteName ?? "the site"} — too far to clock in or out. Move closer and try again.`
        : "Turn on your location so we can check you are on site, then try again.";
    return { error: "off_site", message };
  }
  return null;
}

export function correctionTimes(
  workDate: string,
  clockIn: string,
  clockOut: string,
): { ok: true; inMin: number | null; outMin: number | null } | { ok: false; message: string } {
  const inMin = clockIn.trim() ? hhmmToMin(clockIn) : null;
  const outRaw = clockOut.trim() ? hhmmToMin(clockOut) : null;
  if (clockIn.trim() && inMin == null) return { ok: false, message: "Clock-in time is HH:MM, e.g. 08:05." };
  if (clockOut.trim() && outRaw == null) return { ok: false, message: "Clock-out time is HH:MM, e.g. 18:10." };
  if (inMin != null && inMin >= 1440) return { ok: false, message: "Clock-in must be on the work date." };
  if (outRaw != null && inMin == null) return { ok: false, message: "A clock-out needs a clock-in." };
  const outMin = outRaw == null || inMin == null ? outRaw : outRaw < inMin ? outRaw + 1440 : outRaw;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return { ok: false, message: "Pick the work date." };
  return { ok: true, inMin, outMin };
}
