/* Working Hours and short-hour docks from punches (HC-0125 phase 3), ported
 * from Hookka's punch-autofill.ts + attendance-deduct.ts + settle-period:
 *   syncDayFromPunch  a closed or forgotten punch writes the day's AUTO hours and its dock
 *   applyDayDock      the one rule for an AUTO dock (Hookka maybeApplyAutoDayDock)
 *   settlePeriod      re-dock a month from the punches and the logged hours
 *   runForgottenPunchSweep  the cron: put each forgotten open punch on Working Hours
 * An AUTO row is never written over a MANUAL one, hours or dock, nor over a dock HR cancelled. */
import { and, eq, gte, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { Env } from "../../types";
import { getDb } from "../../db/client";
import { hr_attendance, hr_employees, hr_hour_deductions, hr_ot_claims, hr_public_holidays, hr_working_hours } from "../../db/schema";
import { isPaidLeaveStatus, minutesFromWorkDate } from "../../scm/shared/hr-attendance";
import { MIN_DOCK_HOURS, isWorkingDay, noClockoutDockHours, punchDayHours, punchLateMinutes, punchShortfallHours, rulesForEmployeeHours } from "../../scm/shared/hr-labor";
import { MIN_AUTO_OT_MIN, MIN_REST_DAY_OT_MIN, isDriverPosition, planAutoOtClaim, punchOtMinutes } from "./hr-ot";
import { outstationEmployees } from "./hr-ot-outstation";
import { asDate, punchDayState } from "./hr-attendance-view";
import { payRulesResolver, unsyncedForgottenPunchIds } from "./hr-attendance-store";
import { shiftRulesResolver } from "./hr-shift-store";
import { tripCrewOnOpenDays } from "./hr-trip-crew-day";

type Db = ReturnType<typeof getDb>;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A paid half-day leave covers half the standard day, so only the shortfall beyond it docks. */
export function afterHalfDayLeave(shortfallHours: number, halfLeaveStatus: string | null, standardWorkMin: number): number {
  return isPaidLeaveStatus(halfLeaveStatus) ? Math.max(0, round2(shortfallHours - standardWorkMin / 120)) : shortfallHours;
}

export type DockReason = "applied" | "cancelled" | "manual-exists" | "absent-day" | "no-shortfall";

export async function applyDayDock(db: Db, companyId: number, employeeId: number, workDate: string, shortfallHours: number, note: string): Promise<DockReason> {
  const existing = (
    await db
      .select({ id: hr_hour_deductions.id, source: hr_hour_deductions.source, cancelled_at: hr_hour_deductions.cancelled_at })
      .from(hr_hour_deductions)
      .where(and(eq(hr_hour_deductions.company_id, companyId), eq(hr_hour_deductions.employee_id, employeeId), eq(hr_hour_deductions.work_date, workDate)))
      .limit(1)
  ).at(0);
  if (existing?.cancelled_at) return "cancelled";
  if (existing?.source === "MANUAL") return "manual-exists";
  const [{ logged }] = await db
    .select({ logged: sql<string>`COALESCE(SUM(${hr_working_hours.hours}), 0)` })
    .from(hr_working_hours)
    .where(and(eq(hr_working_hours.company_id, companyId), eq(hr_working_hours.employee_id, employeeId), eq(hr_working_hours.work_date, workDate)));
  const removeAuto = async () => {
    if (existing) await db.delete(hr_hour_deductions).where(and(eq(hr_hour_deductions.id, existing.id), isNull(hr_hour_deductions.cancelled_at)));
  };
  if (Number(logged) <= 0) {
    await removeAuto();
    return "absent-day";
  }
  if (shortfallHours < MIN_DOCK_HOURS) {
    await removeAuto();
    return "no-shortfall";
  }
  const hours = String(round2(Math.min(24, shortfallHours)));
  if (existing) {
    await db.update(hr_hour_deductions).set({ hours, note, updated_at: new Date().toISOString() }).where(and(eq(hr_hour_deductions.id, existing.id), isNull(hr_hour_deductions.cancelled_at)));
  } else {
    await db.insert(hr_hour_deductions).values({ company_id: companyId, employee_id: employeeId, work_date: workDate, hours, source: "AUTO", note });
  }
  return "applied";
}

/* HC-0125 hybrid overtime (owner 2026-11-20): a closed punch on a working day
 * earns overtime automatically — the span present over the standard day and the
 * break — kept as ONE pending AUTO claim a supervisor still confirms before it
 * pays. Suppressed when a human reported overtime for the day (their precise
 * windows own it), and never over a supervisor's own confirm/reject, so payroll
 * (which pays every confirmed claim) sees at most one live figure a day and
 * never double-pays. Company-scoped on the write as well as the read. */
async function syncAutoOtClaim(
  db: Db,
  companyId: number,
  employeeId: number,
  workDate: string,
  claim: { otMin: number; windowStartMin: number; minOtMin: number; note: string },
  isDriver: boolean,
  outstationDay: boolean,
): Promise<void> {
  const claims = await db
    .select({ id: hr_ot_claims.id, status: hr_ot_claims.status, source: hr_ot_claims.source })
    .from(hr_ot_claims)
    .where(and(eq(hr_ot_claims.company_id, companyId), eq(hr_ot_claims.employee_id, employeeId), eq(hr_ot_claims.work_date, workDate)));
  const existingAuto = claims.find((r) => r.source === "AUTO") ?? null;
  const reportedOwnsDay = claims.some((r) => r.source === "REPORTED" && (r.status === "PENDING" || r.status === "CONFIRMED"));
  const plan = planAutoOtClaim({ existingAuto, reportedOwnsDay, isDriver, outstationDay, windowStartMin: claim.windowStartMin, otMin: claim.otMin, minOtMin: claim.minOtMin });
  if (plan.kind === "none") return;
  if (plan.kind === "delete") {
    await db.delete(hr_ot_claims).where(and(eq(hr_ot_claims.id, plan.id), eq(hr_ot_claims.company_id, companyId)));
    return;
  }
  const { note } = claim;
  if (plan.kind === "update") {
    await db
      .update(hr_ot_claims)
      .set({ start_min: plan.startMin, end_min: plan.endMin, note, updated_at: new Date().toISOString() })
      .where(and(eq(hr_ot_claims.id, plan.id), eq(hr_ot_claims.company_id, companyId), eq(hr_ot_claims.status, "PENDING")));
    return;
  }
  try {
    await db
      .insert(hr_ot_claims)
      .values({ company_id: companyId, employee_id: employeeId, work_date: workDate, start_min: plan.startMin, end_min: plan.endMin, note, status: "PENDING", source: "AUTO", created_by: null });
  } catch (e) {
    if ((e as { code?: string } | null)?.code !== "23505" && !String((e as Error | null)?.message ?? "").includes("duplicate key")) throw e;
  }
}

export async function syncDayFromPunch(db: Db, companyId: number, attendanceId: number, now: Date): Promise<void> {
  const day = (await db.select().from(hr_attendance).where(and(eq(hr_attendance.company_id, companyId), eq(hr_attendance.id, attendanceId))).limit(1)).at(0);
  if (!day?.clock_in_at) return;
  const state = punchDayState(day, now, day.clock_out_at ? false : (await tripCrewOnOpenDays(db, companyId, now))(day.work_date, day.employee_id));
  if (state !== "closed" && state !== "forgotten") return;
  const emp = (
    await db
      .select({ department_id: hr_employees.department_id, hours: hr_employees.working_hours_per_day, position: hr_employees.position })
      .from(hr_employees)
      .where(and(eq(hr_employees.company_id, companyId), eq(hr_employees.id, day.employee_id)))
      .limit(1)
  ).at(0);
  if (!emp) return;
  const cfg = (await payRulesResolver(db, companyId))(day.work_date);
  const shift = await shiftRulesResolver(db, companyId, day.work_date, day.work_date);
  const base = shift.rulesFor(day.work_date, day.employee_id);
  const rules = shift.hasGroup(day.employee_id) ? base : rulesForEmployeeHours(base, Number(emp.hours));
  const inMin = minutesFromWorkDate(day.work_date, asDate(day.clock_in_at));
  const outMin = day.clock_out_at ? minutesFromWorkDate(day.work_date, asDate(day.clock_out_at)) : inMin;
  const forgotten = state === "forgotten";
  const { hours, broken } = forgotten ? { hours: round2(rules.standardWorkMin / 60), broken: false } : punchDayHours(inMin, outMin, rules, cfg.brokenPunchCreditsFullDay);
  const note = forgotten ? "Auto from punch (no punch-out: standard shift)" : broken ? "Auto from punch (punched in and out at once: standard shift)" : "Auto from punch";

  const rows = await db.select({ id: hr_working_hours.id, source: hr_working_hours.source }).from(hr_working_hours).where(eq(hr_working_hours.attendance_id, attendanceId));
  if (!rows.some((r) => r.source === "MANUAL")) {
    if (rows.length) await db.delete(hr_working_hours).where(eq(hr_working_hours.attendance_id, attendanceId));
    if (hours > 0) {
      await db.insert(hr_working_hours).values({
        company_id: companyId,
        attendance_id: attendanceId,
        employee_id: day.employee_id,
        work_date: day.work_date,
        department_id: emp.department_id,
        hours: String(hours),
        source: "AUTO",
        notes: note,
      });
    }
  }
  const holiday = await db
    .select({ d: hr_public_holidays.holiday_date })
    .from(hr_public_holidays)
    .where(and(eq(hr_public_holidays.company_id, companyId), eq(hr_public_holidays.holiday_date, day.work_date)))
    .limit(1);
  const workingDay = isWorkingDay(day.work_date, new Set(holiday.map((h) => h.d)));
  const hrCredited = rows.some((r) => r.source === "MANUAL");
  const forgottenDock = hrCredited ? 0 : noClockoutDockHours({ forgotten, workingDay, workDate: day.work_date, standardWorkMin: rules.standardWorkMin });
  const short = !workingDay ? 0 : forgotten ? forgottenDock : broken ? 0 : afterHalfDayLeave(punchShortfallHours(inMin, outMin, rules), day.half_leave_status, rules.standardWorkMin);
  const late = punchLateMinutes(inMin, outMin, rules);
  const dockNote =
    forgotten && forgottenDock > 0
      ? `Auto: no punch-out - half day ${short}h (from punch)`
      : `Auto: short ${short}h${late > 0 ? `, late ${late} min` : ""} (from punch)`;
  await applyDayDock(db, companyId, day.employee_id, day.work_date, short, dockNote);

  /* Overtime from the same punch (HC-0125 hybrid). A forgotten or broken punch earns
     no claim. On a Sunday / holiday whose rules need approval (owner 2026-12-19) the
     whole day's hours are the claim; under the older rules they paid via the hours. */
  const isDriver = isDriverPosition(emp.position);
  if (!workingDay) {
    const otMin = forgotten || broken || !cfg.restDayOtNeedsApproval ? 0 : Math.round(hours * 60);
    const kind = new Date(`${day.work_date}T00:00:00Z`).getUTCDay() === 0 ? "Sunday" : "public holiday";
    await syncAutoOtClaim(db, companyId, day.employee_id, day.work_date, { otMin, windowStartMin: inMin, minOtMin: MIN_REST_DAY_OT_MIN, note: `Auto from punch (${kind} ${round2(otMin / 60)}h)` }, isDriver, false);
    return;
  }
  const otMin = forgotten || broken ? 0 : punchOtMinutes(outMin - inMin, rules.standardWorkMin, rules.lunchMin);
  const outstationDay = otMin > 0 && (await outstationEmployees(db, companyId, day.work_date)).has(day.employee_id);
  const otNote = `Auto from punch (${round2(otMin / 60)}h past the shift)`;
  await syncAutoOtClaim(db, companyId, day.employee_id, day.work_date, { otMin, windowStartMin: rules.endMin, minOtMin: MIN_AUTO_OT_MIN, note: otNote }, isDriver, outstationDay);
}

/** Put each forgotten open punch of a company (or one employee) on Working Hours with its
 *  half-day dock. The punch itself is left open: HR keys the real clock-out. */
export async function syncForgottenPunches(db: Db, companyId: number, employeeId: number | null, now: Date): Promise<number> {
  const ids = await unsyncedForgottenPunchIds(db, companyId, employeeId, now);
  for (const id of ids) await syncDayFromPunch(db, companyId, id, now);
  return ids.length;
}

/** The cron sweep: every company with an open punch. */
export async function runForgottenPunchSweep(env: Env): Promise<{ companies: number; flagged: number }> {
  const db = getDb(env);
  const companies = await db
    .selectDistinct({ company_id: hr_attendance.company_id })
    .from(hr_attendance)
    .where(sql`${hr_attendance.clock_in_at} IS NOT NULL AND ${hr_attendance.clock_out_at} IS NULL`);
  let flagged = 0;
  const now = new Date();
  for (const c of companies) flagged += await syncForgottenPunches(db, c.company_id, null, now);
  return { companies: companies.length, flagged };
}

export type SettleResult = { period: string; employees: number; days: number; docked: number; cleared: number; manualKept: number; cancelledKept: number };

export async function settlePeriod(db: Db, companyId: number, period: string, today: string, now: Date): Promise<SettleResult> {
  const [y, m] = period.split("-").map(Number);
  const first = `${period}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = `${period}-${String(lastDay).padStart(2, "0")}`;
  const until = last < today ? last : today;
  const [employees, holidays, hours, days, shift, manualWhRows] = await Promise.all([
    db
      .select({ id: hr_employees.id, status: hr_employees.status, resigned_on: hr_employees.resigned_on, join_date: hr_employees.join_date, hours: hr_employees.working_hours_per_day })
      .from(hr_employees)
      .where(and(eq(hr_employees.company_id, companyId), or(eq(hr_employees.status, "ACTIVE"), and(eq(hr_employees.status, "RESIGNED"), gte(hr_employees.resigned_on, first))))),
    db.select({ d: hr_public_holidays.holiday_date }).from(hr_public_holidays).where(and(eq(hr_public_holidays.company_id, companyId), gte(hr_public_holidays.holiday_date, first), lte(hr_public_holidays.holiday_date, last))),
    db
      .select({ employee_id: hr_working_hours.employee_id, work_date: hr_working_hours.work_date, hours: sql<string>`SUM(${hr_working_hours.hours})` })
      .from(hr_working_hours)
      .where(and(eq(hr_working_hours.company_id, companyId), gte(hr_working_hours.work_date, first), lte(hr_working_hours.work_date, until)))
      .groupBy(hr_working_hours.employee_id, hr_working_hours.work_date),
    db
      .select({ employee_id: hr_attendance.employee_id, work_date: hr_attendance.work_date, clock_in_at: hr_attendance.clock_in_at, clock_out_at: hr_attendance.clock_out_at, out_source: hr_attendance.out_source, half_leave_status: hr_attendance.half_leave_status })
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, companyId), gte(hr_attendance.work_date, first), lte(hr_attendance.work_date, until))),
    shiftRulesResolver(db, companyId, first, until),
    db
      .selectDistinct({ employee_id: hr_working_hours.employee_id, work_date: hr_working_hours.work_date })
      .from(hr_working_hours)
      .where(and(eq(hr_working_hours.company_id, companyId), eq(hr_working_hours.source, "MANUAL"), gte(hr_working_hours.work_date, first), lte(hr_working_hours.work_date, until))),
  ]);
  const holidaySet = new Set(holidays.map((h) => h.d));
  const onTrip = await tripCrewOnOpenDays(db, companyId, now);
  const manualWh = new Set(manualWhRows.map((r) => `${r.employee_id}|${r.work_date}`));
  const logged = new Map(hours.map((h) => [`${h.employee_id}|${h.work_date}`, Number(h.hours)]));
  const punches = new Map(days.map((d) => [`${d.employee_id}|${d.work_date}`, d]));
  const result: SettleResult = { period, employees: employees.length, days: 0, docked: 0, cleared: 0, manualKept: 0, cancelledKept: 0 };
  for (let d = 1; d <= lastDay; d++) {
    const ymd = `${period}-${String(d).padStart(2, "0")}`;
    if (ymd > until || !isWorkingDay(ymd, holidaySet)) continue;
    for (const e of employees) {
      if (e.join_date && ymd < e.join_date) continue;
      if (e.resigned_on && ymd > e.resigned_on) continue;
      const loggedHours = logged.get(`${e.id}|${ymd}`) ?? 0;
      if (loggedHours <= 0) continue;
      result.days++;
      const base = shift.rulesFor(ymd, e.id);
      const rules = shift.hasGroup(e.id) ? base : rulesForEmployeeHours(base, Number(e.hours));
      const p = punches.get(`${e.id}|${ymd}`);
      const punchShort =
        p?.clock_in_at && p.clock_out_at && p.out_source !== "AUTO"
          ? punchShortfallHours(minutesFromWorkDate(ymd, asDate(p.clock_in_at)), minutesFromWorkDate(ymd, asDate(p.clock_out_at)), rules)
          : 0;
      const underLogged = Math.max(0, round2(rules.standardWorkMin / 60 - loggedHours));
      const forgotten = !!p && punchDayState(p, now, onTrip(ymd, e.id)) === "forgotten";
      const forgottenDock = manualWh.has(`${e.id}|${ymd}`) ? 0 : noClockoutDockHours({ forgotten, workingDay: true, workDate: ymd, standardWorkMin: rules.standardWorkMin });
      const halfLeave = p?.half_leave_status ?? null;
      const short = Math.max(afterHalfDayLeave(punchShort, halfLeave, rules.standardWorkMin), afterHalfDayLeave(underLogged, halfLeave, rules.standardWorkMin), forgottenDock);
      const noteReason =
        forgotten && forgottenDock > 0 && forgottenDock >= punchShort && forgottenDock >= underLogged
          ? `Auto: no punch-out - half day ${round2(short)}h (month settled ${today})`
          : `Auto: short ${round2(short)}h (month settled ${today})`;
      const reason = await applyDayDock(db, companyId, e.id, ymd, short, noteReason);
      if (reason === "applied") result.docked++;
      else if (reason === "manual-exists") result.manualKept++;
      else if (reason === "cancelled") result.cancelledKept++;
      else result.cleared++;
    }
  }
  return result;
}

/** Hours docked per employee and day; a dock HR cancelled is not one. */
export async function dockedHours(db: Db, companyId: number, from: string, to: string) {
  return db
    .select({ employee_id: hr_hour_deductions.employee_id, date: hr_hour_deductions.work_date, hours: hr_hour_deductions.hours })
    .from(hr_hour_deductions)
    .where(and(eq(hr_hour_deductions.company_id, companyId), isNull(hr_hour_deductions.cancelled_at), gte(hr_hour_deductions.work_date, from), lte(hr_hour_deductions.work_date, to)));
}

/** HR cancels a dock (`by` = who), or puts a cancelled one back (`by` = null). Undefined when there is none to change. */
export async function markDockCancelled(db: Db, companyId: number, id: number, by: number | null) {
  const now = new Date().toISOString();
  const { cancelled_at } = hr_hour_deductions;
  const done = await db
    .update(hr_hour_deductions)
    .set({ cancelled_at: by == null ? null : now, cancelled_by: by, updated_at: now })
    .where(and(eq(hr_hour_deductions.company_id, companyId), eq(hr_hour_deductions.id, id), by == null ? isNotNull(cancelled_at) : isNull(cancelled_at)))
    .returning({ employee_id: hr_hour_deductions.employee_id, work_date: hr_hour_deductions.work_date, hours: hr_hour_deductions.hours, source: hr_hour_deductions.source });
  return done.at(0);
}

/** Docks of a month with the employee, newest first; the cancelled ones too. */
export async function loadDeductions(db: Db, companyId: number, first: string, last: string) {
  return db
    .select({
      id: hr_hour_deductions.id,
      employee_id: hr_hour_deductions.employee_id,
      emp_no: hr_employees.emp_no,
      name: hr_employees.name,
      work_date: hr_hour_deductions.work_date,
      hours: hr_hour_deductions.hours,
      source: hr_hour_deductions.source,
      note: hr_hour_deductions.note,
      cancelled_at: hr_hour_deductions.cancelled_at,
    })
    .from(hr_hour_deductions)
    .innerJoin(hr_employees, eq(hr_employees.id, hr_hour_deductions.employee_id))
    .where(and(eq(hr_hour_deductions.company_id, companyId), gte(hr_hour_deductions.work_date, first), lte(hr_hour_deductions.work_date, last)))
    .orderBy(sql`${hr_hour_deductions.work_date} DESC, ${hr_employees.emp_no}`);
}

/** Re-judge a day's dock after HR changed its hours (Hookka fired auto-from-punch on every save). */
export async function redockDay(db: Db, companyId: number, employeeId: number, workDate: string, now: Date): Promise<void> {
  const att = (
    await db
      .select({ id: hr_attendance.id })
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, companyId), eq(hr_attendance.employee_id, employeeId), eq(hr_attendance.work_date, workDate)))
      .limit(1)
  ).at(0);
  if (att) await syncDayFromPunch(db, companyId, att.id, now);
}
