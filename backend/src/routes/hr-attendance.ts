// ----------------------------------------------------------------------------
// hr-attendance — Employees & Attendance > Attendance and Punch Sites
// (HC-0125 phase 2). Mounted on /api/hr beside routes/hr.ts, behind the same
// hr.employees.read / .manage gate in index.ts; writes check manage here.
//
//   GET    /attendance?date=YYYY-MM-DD   every active employee with that day
//   GET    /attendance/transactions?from&to  one line per employee per date
//   PUT    /attendance                   HR sets or corrects a day (times, status, note)
//   DELETE /attendance/:id               remove a day
//   GET    /attendance/:id/photo?which=  a punch selfie
//   GET    /attendance/hr-refused     clock records Houzs HR refused
//   POST   /attendance/hr-refused/:id/done  HR has dealt with one
//   GET    /punch-sites   POST /punch-sites   PATCH /punch-sites/:id
//
// Hookka's tab only showed phone punches; Century's lists everyone active, so
// "not punched yet" is visible, and HR can key a forgotten punch or a leave
// day (Hookka needed a separate POST for that and had no edit).
// ----------------------------------------------------------------------------
import { Hono } from "hono";
import type { Context } from "hono";
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { departments, hr_attendance, hr_attendance_settings, hr_employees, hr_late_adjustments, hr_public_holidays, hr_punch_sites, hr_working_hours } from "../db/schema";
import { requireActiveCompanyId } from "../scm/lib/companyScope";
import { todayMyt } from "../scm/lib/my-time";
import { hasPermission } from "../services/permissions";
import { audit } from "../services/audit";
import { ATTENDANCE_STATUSES, instantOnWorkDate, minutesFromWorkDate, type AttendanceStatus } from "../scm/shared/hr-attendance";
import { employedOn } from "../scm/shared/hr-employee";
import { punchPhotoKey, asDate, attendanceView, correctionTimes, rowSegments, segmentSummaryColumns, type AttendanceRow } from "./lib/hr-attendance-view";
import { MAX_TRANSACTION_DAYS, buildTransactions, datesBetween } from "./lib/hr-attendance-transactions";
import { MAX_PUNCH_PAIRS, keepUnchangedMarks, type PunchMark, type Segment } from "./lib/hr-attendance-segments";
import { loadAttendanceSettings, loadSites, rulesResolver } from "./lib/hr-attendance-store";
import { shiftRulesResolver } from "./lib/hr-shift-store";
import { tripCrewOnOpenDays } from "./lib/hr-trip-crew-day";
import { scopedEmployeeIds } from "./lib/hr-confirmer-scope";
import { closeRefusedClock, readRefusedClocks } from "./lib/hr-refused-clocks";
import { applyDayDock, syncDayFromPunch, syncForgottenPunches } from "./lib/hr-labor-store";

type Ctx = Context<{ Bindings: Env }>;

export const hrAttendance = new Hono<{ Bindings: Env }>();

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function segmentsFromPairs(date: string, pairs: ReadonlyArray<{ clockIn: unknown; clockOut: unknown }>): { ok: true; segments: Segment[] } | { ok: false; message: string } {
  const mark = (min: number): PunchMark => ({ at: instantOnWorkDate(date, min).toISOString(), source: "MANUAL", lat: null, lng: null, accuracyM: null, geo: null, siteId: null, distanceM: null, photoKey: null });
  const segs: Segment[] = [];
  for (const p of pairs) {
    const t = correctionTimes(date, typeof p.clockIn === "string" ? p.clockIn : "", typeof p.clockOut === "string" ? p.clockOut : "");
    if (!t.ok) return { ok: false, message: t.message };
    if (t.inMin == null && t.outMin == null) continue;
    if (t.inMin == null) return { ok: false, message: "A clock-out needs a clock-in." };
    segs.push({ in: mark(t.inMin), out: t.outMin != null ? mark(t.outMin) : null });
  }
  if (segs.length > MAX_PUNCH_PAIRS) return { ok: false, message: `At most ${MAX_PUNCH_PAIRS} clock pairs a day.` };
  for (let i = 0; i < segs.length - 1; i++) if (segs[i].out == null) return { ok: false, message: "Each clock pair except the last needs a clock-out." };
  return { ok: true, segments: segs };
}
const FORBIDDEN = { error: "forbidden", message: "You don't have permission to change HR records." } as const;

function canManage(c: Ctx): boolean {
  const u = c.get("user");
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- tests and scripts build AuthUser without permissions_set
  return hasPermission(u.permissions_set ?? u.permissions, "hr.employees.manage");
}


hrAttendance.get("/attendance", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const date = c.req.query("date") ?? todayMyt();
  if (!YMD.test(date)) return c.json({ error: "bad_date", message: "Pick a date." }, 400);
  const db = getDb(c.env);
  const now = new Date();
  await syncForgottenPunches(db, co.companyId, null, now);
  const scope = scopedEmployeeIds(c.get("user").id);
  const scopeIds = scope ? [...scope] : null;
  const [rows, employees, rulesFor, sites, shiftRes, onTrip] = await Promise.all([
    db.select().from(hr_attendance).where(and(eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.work_date, date), scopeIds ? inArray(hr_attendance.employee_id, scopeIds) : undefined)),
    db
      .select({
        id: hr_employees.id,
        emp_no: hr_employees.emp_no,
        name: hr_employees.name,
        position: hr_employees.position,
        status: hr_employees.status,
        resigned_on: hr_employees.resigned_on,
        user_id: hr_employees.user_id,
        department: departments.name,
      })
      .from(hr_employees)
      .leftJoin(departments, eq(departments.id, hr_employees.department_id))
      .where(and(eq(hr_employees.company_id, co.companyId), scopeIds ? inArray(hr_employees.id, scopeIds) : undefined))
      .orderBy(asc(hr_employees.emp_no)),
    rulesResolver(db, co.companyId),
    loadSites(db, co.companyId),
    shiftRulesResolver(db, co.companyId, date, date),
    tripCrewOnOpenDays(db, co.companyId, now),
  ]);
  const byEmployee = new Map(rows.map((r) => [r.employee_id, r]));
  const rules = rulesFor(date);
  const list = employees
    .filter((e) => employedOn(e.status, e.resigned_on, date) || byEmployee.has(e.id))
    .map((e) => {
      const r = byEmployee.get(e.id);
      return {
        employee: { id: e.id, empNo: e.emp_no, name: e.name, position: e.position ?? "", department: e.department ?? null, linked: e.user_id != null, status: e.status },
        day: r ? attendanceView(r as AttendanceRow, shiftRes.rulesFor(date, e.id), sites.names, now, onTrip(date, e.id)) : null,
      };
    });
  return c.json({
    date,
    today: todayMyt(),
    shift: { startMin: rules.startMin, endMin: rules.endMin, lateGraceMin: rules.lateGraceMin },
    rows: list,
    sitesConfigured: sites.active.length,
    canManage: canManage(c),
  });
});

hrAttendance.get("/attendance/transactions", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const today = todayMyt();
  const from = c.req.query("from") ?? `${today.slice(0, 7)}-01`;
  const asked = c.req.query("to") ?? today;
  const to = asked > today ? today : asked;
  if (!YMD.test(from) || !YMD.test(asked) || from > to) return c.json({ error: "bad_range", message: "Pick a date range (from on or before to, up to today)." }, 400);
  const dates = datesBetween(from, to);
  if (dates.length === 0 || dates.length > MAX_TRANSACTION_DAYS) return c.json({ error: "bad_range", message: `At most ${MAX_TRANSACTION_DAYS} days at a time.` }, 400);
  const db = getDb(c.env);
  const now = new Date();
  const scope = scopedEmployeeIds(c.get("user").id);
  const scopeIds = scope ? [...scope] : null;
  const [rows, employees, holidays, sites, shift, onTrip] = await Promise.all([
    db
      .select()
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, co.companyId), gte(hr_attendance.work_date, from), lte(hr_attendance.work_date, to), scopeIds ? inArray(hr_attendance.employee_id, scopeIds) : undefined)),
    db
      .select({
        id: hr_employees.id,
        empNo: hr_employees.emp_no,
        name: hr_employees.name,
        status: hr_employees.status,
        joinDate: hr_employees.join_date,
        resignedOn: hr_employees.resigned_on,
        department: departments.name,
      })
      .from(hr_employees)
      .leftJoin(departments, eq(departments.id, hr_employees.department_id))
      .where(and(eq(hr_employees.company_id, co.companyId), scopeIds ? inArray(hr_employees.id, scopeIds) : undefined))
      .orderBy(asc(hr_employees.emp_no)),
    db
      .select({ date: hr_public_holidays.holiday_date, name: hr_public_holidays.name })
      .from(hr_public_holidays)
      .where(and(eq(hr_public_holidays.company_id, co.companyId), gte(hr_public_holidays.holiday_date, from), lte(hr_public_holidays.holiday_date, to))),
    loadSites(db, co.companyId),
    shiftRulesResolver(db, co.companyId, from, to),
    tripCrewOnOpenDays(db, co.companyId, now),
  ]);
  const byKey = new Map(rows.map((r) => [`${r.employee_id}:${r.work_date}`, r]));
  return c.json({
    from,
    to,
    rows: buildTransactions({
      employees,
      dates,
      rulesFor: shift.rulesFor,
      holidays: new Map(holidays.map((h) => [h.date, h.name ?? "Public holiday"])),
      dayOf: (employeeId, workDate) => {
        const r = byKey.get(`${employeeId}:${workDate}`);
        if (!r) return null;
        return {
          view: attendanceView(r as AttendanceRow, shift.rulesFor(workDate, employeeId), sites.names, now, onTrip(workDate, employeeId)),
          outMin: r.clock_out_at ? minutesFromWorkDate(workDate, asDate(r.clock_out_at)) : null,
        };
      },
    }),
    canManage: canManage(c),
  });
});

hrAttendance.put("/attendance", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const employeeId = Number(body.employeeId);
  const date = typeof body.date === "string" ? body.date : "";
  const status = (ATTENDANCE_STATUSES.map((s) => s.value) as string[]).includes(String(body.status)) ? (body.status as AttendanceStatus) : null;
  const notes = typeof body.notes === "string" && body.notes.trim() ? body.notes.trim().slice(0, 500) : null;
  if (!Number.isInteger(employeeId) || employeeId <= 0) return c.json({ error: "validation_failed", message: "Pick the employee." }, 400);
  if (!status) return c.json({ error: "validation_failed", message: "Pick a status." }, 400);
  const rawPairs = Array.isArray(body.pairs) && body.pairs.length ? (body.pairs as Array<{ clockIn: unknown; clockOut: unknown }>) : [{ clockIn: body.clockIn, clockOut: body.clockOut }];
  const built = segmentsFromPairs(date, rawPairs);
  if (!built.ok) return c.json({ error: "validation_failed", message: built.message }, 400);
  const segments = built.segments;
  if (status === "PRESENT" && segments.length === 0) return c.json({ error: "validation_failed", message: "Present needs a clock-in time." }, 400);
  if (date > todayMyt()) return c.json({ error: "validation_failed", message: "That date has not happened yet." }, 400);

  const db = getDb(c.env);
  const emp = (
    await db
      .select({ id: hr_employees.id, emp_no: hr_employees.emp_no })
      .from(hr_employees)
      .where(and(eq(hr_employees.company_id, co.companyId), eq(hr_employees.id, employeeId)))
      .limit(1)
  ).at(0);
  if (!emp) return c.json({ error: "not_found_in_company", message: "That employee isn't in the company you're working in." }, 404);
  const existing = (
    await db
      .select()
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.employee_id, employeeId), eq(hr_attendance.work_date, date)))
      .limit(1)
  ).at(0);
  const by = c.get("user").id;
  const now = new Date().toISOString();
  const cols = segmentSummaryColumns(existing ? keepUnchangedMarks(rowSegments(existing as AttendanceRow), segments) : segments);
  const sameInstant = (a: string | null, b: string | null) => (a && b ? asDate(a).getTime() === new Date(b).getTime() : a === b);
  const sentPairs = Array.isArray(body.pairs) && body.pairs.length > 0;
  const keepStored = !sentPairs && existing != null && sameInstant(existing.clock_in_at, cols.clock_in_at) && sameInstant(existing.clock_out_at, cols.clock_out_at);
  const values = keepStored ? { status, notes, updated_at: now, updated_by: by } : { status, ...cols, notes, updated_at: now, updated_by: by };
  const attendanceId = existing
    ? (await db.update(hr_attendance).set(values).where(eq(hr_attendance.id, existing.id)).returning({ id: hr_attendance.id }))[0].id
    : (await db.insert(hr_attendance).values({ ...values, company_id: co.companyId, employee_id: employeeId, work_date: date }).returning({ id: hr_attendance.id }))[0].id;
  if (cols.clock_in_at && cols.clock_out_at) {
    await syncDayFromPunch(db, co.companyId, attendanceId, new Date());
  } else {
    await db.delete(hr_working_hours).where(and(eq(hr_working_hours.attendance_id, attendanceId), eq(hr_working_hours.source, "AUTO")));
    await applyDayDock(db, co.companyId, employeeId, date, 0, "");
  }
  await audit(c, {
    action: "hr.attendance.set",
    entityType: "hr_employee",
    entityId: employeeId,
    summary: `${emp.emp_no} ${date}: ${status}${segments.length ? ` (${segments.length} clock pair${segments.length === 1 ? "" : "s"})` : ""}`,
    meta: { before: existing ? { status: existing.status, clock_in_at: existing.clock_in_at, clock_out_at: existing.clock_out_at, notes: existing.notes } : null },
  });
  return c.json({ ok: true });
});

hrAttendance.delete("/attendance/:id", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const done = await getDb(c.env)
    .delete(hr_attendance)
    .where(and(eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.id, id)))
    .returning({ employee_id: hr_attendance.employee_id, work_date: hr_attendance.work_date, clock_in_at: hr_attendance.clock_in_at, clock_out_at: hr_attendance.clock_out_at });
  if (!done.length) return c.json({ error: "not_found_in_company" }, 404);
  await getDb(c.env)
    .delete(hr_late_adjustments)
    .where(and(eq(hr_late_adjustments.company_id, co.companyId), eq(hr_late_adjustments.employee_id, done[0].employee_id), eq(hr_late_adjustments.work_date, done[0].work_date)));
  await applyDayDock(getDb(c.env), co.companyId, done[0].employee_id, done[0].work_date, 0, "");
  await audit(c, { action: "hr.attendance.delete", entityType: "hr_employee", entityId: done[0].employee_id, summary: `Removed attendance ${done[0].work_date}`, meta: done[0] });
  return c.json({ ok: true });
});

const mayHandleRefused = (c: Ctx): boolean => canManage(c) && scopedEmployeeIds(c.get("user").id) === null;

hrAttendance.get("/attendance/hr-refused", async (c) => {
  if (!mayHandleRefused(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  return c.json({ rows: await readRefusedClocks(getDb(c.env), co.companyId, new Date()) });
});

hrAttendance.post("/attendance/hr-refused/:id/done", async (c) => {
  if (!mayHandleRefused(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = c.req.param("id");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: "bad_id" }, 400);
  const record = await closeRefusedClock(getDb(c.env), co.companyId, id, c.get("user").id);
  if (record === null) return c.json({ error: "gone", message: "This line is already off the list." }, 404);
  await audit(c, { action: "hr.attendance.refused_dealt_with", entityType: "hr_clock_record", entityId: id, summary: `Dealt with a clock record Houzs HR refused (${record.split("|")[0]})`, meta: { company_id: co.companyId, record } });
  return c.json({ ok: true });
});

hrAttendance.get("/attendance/:id/photo", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const row = (
    await getDb(c.env)
      .select({ in_photo_key: hr_attendance.in_photo_key, out_photo_key: hr_attendance.out_photo_key, segments: hr_attendance.segments })
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.id, id)))
      .limit(1)
  ).at(0);
  const pairRaw = c.req.query("pair");
  const pair = pairRaw != null && /^[0-3]$/.test(pairRaw) ? Number(pairRaw) : null;
  const key = row ? punchPhotoKey(row, c.req.query("which") === "out" ? "out" : "in", pair) : null;
  const obj = key ? await c.env.POD_BUCKET.get(key) : null;
  if (!obj) return c.json({ error: "not_found", message: "No photo for that punch." }, 404);
  return new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType ?? "image/jpeg", "cache-control": "private, max-age=300" } });
});


type SiteInput = { name: string; lat: number; lng: number; radiusM: number; active: boolean };

function parseSite(raw: unknown): SiteInput | string {
  const r = (raw ?? {}) as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim().slice(0, 80) : "";
  const lat = Number(r.lat);
  const lng = Number(r.lng);
  const radiusM = r.radiusM === undefined || r.radiusM === "" ? 200 : Number(r.radiusM);
  if (!name) return "Give the site a name.";
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) return "Latitude and longitude are numbers, e.g. 3.0738, 101.5183.";
  if (!Number.isInteger(radiusM) || radiusM < 20 || radiusM > 5000) return "Radius is a whole number of metres from 20 to 5000.";
  return { name, lat, lng, radiusM, active: r.active !== false };
}

hrAttendance.get("/punch-sites", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const [rows, settings] = await Promise.all([
    db.select().from(hr_punch_sites).where(eq(hr_punch_sites.company_id, co.companyId)).orderBy(asc(hr_punch_sites.name)),
    loadAttendanceSettings(db, co.companyId),
  ]);
  return c.json({
    sites: rows.map((r) => ({ id: r.id, name: r.name, lat: r.lat, lng: r.lng, radiusM: r.radius_m, active: r.active })),
    settings,
    canManage: canManage(c),
  });
});

/* The two punch gates (HC-0125). When on, a phone punch that lacks a selfie /
   is not within a site is refused (see routes/attendance.ts). */
hrAttendance.put("/punch-settings", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const requireSelfie = body.requireSelfie === true;
  const requireOnSite = body.requireOnSite === true;
  const by = c.get("user").id;
  const now = new Date().toISOString();
  await getDb(c.env)
    .insert(hr_attendance_settings)
    .values({ company_id: co.companyId, require_selfie: requireSelfie, require_on_site: requireOnSite, updated_by: by, updated_at: now })
    .onConflictDoUpdate({
      target: hr_attendance_settings.company_id,
      set: { require_selfie: requireSelfie, require_on_site: requireOnSite, updated_by: by, updated_at: now },
    });
  await audit(c, {
    action: "hr.punch_settings.update",
    entityType: "hr_attendance_settings",
    entityId: co.companyId,
    summary: `Punch gates: selfie ${requireSelfie ? "on" : "off"}, on-site ${requireOnSite ? "on" : "off"}`,
    meta: { requireSelfie, requireOnSite },
  });
  return c.json({ ok: true, settings: { requireSelfie, requireOnSite } });
});

hrAttendance.post("/punch-sites", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const site = parseSite(await c.req.json().catch(() => ({})));
  if (typeof site === "string") return c.json({ error: "validation_failed", message: site }, 400);
  const by = c.get("user").id;
  const [row] = await getDb(c.env)
    .insert(hr_punch_sites)
    .values({ company_id: co.companyId, name: site.name, lat: site.lat, lng: site.lng, radius_m: site.radiusM, active: site.active, created_by: by, updated_by: by })
    .returning({ id: hr_punch_sites.id });
  await audit(c, { action: "hr.punch_site.create", entityType: "hr_punch_site", entityId: row.id, summary: `Punch site ${site.name}`, meta: site });
  return c.json({ id: row.id }, 201);
});

hrAttendance.patch("/punch-sites/:id", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const site = parseSite(await c.req.json().catch(() => ({})));
  if (typeof site === "string") return c.json({ error: "validation_failed", message: site }, 400);
  const done = await getDb(c.env)
    .update(hr_punch_sites)
    .set({ name: site.name, lat: site.lat, lng: site.lng, radius_m: site.radiusM, active: site.active, updated_by: c.get("user").id, updated_at: new Date().toISOString() })
    .where(and(eq(hr_punch_sites.company_id, co.companyId), eq(hr_punch_sites.id, id)))
    .returning({ id: hr_punch_sites.id });
  if (!done.length) return c.json({ error: "not_found_in_company" }, 404);
  await audit(c, { action: "hr.punch_site.update", entityType: "hr_punch_site", entityId: id, summary: `Punch site ${site.name}`, meta: site });
  return c.json({ ok: true });
});
