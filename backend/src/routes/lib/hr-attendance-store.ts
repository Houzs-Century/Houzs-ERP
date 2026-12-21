import { and, asc, eq, isNotNull, isNull, lt, notExists, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { hr_attendance, hr_attendance_settings, hr_pay_rule_versions, hr_punch_sites, hr_working_hours } from "../../db/schema";
import { resolvePayRulesAsOf, normalizePayRules, type PayRulesConfig } from "../../scm/shared/hr-pay-rules";
import { toAttendanceRules, type AttendanceRules, type PunchSite } from "../../scm/shared/hr-attendance";
import { asDate, forgottenCutoff, isForgottenOpenPunch } from "./hr-attendance-view";
import { tripCrewOnOpenDays } from "./hr-trip-crew-day";

type Db = ReturnType<typeof getDb>;

/** The pay rules in force on a work date, per company, from the dated versions. */
export async function payRulesResolver(db: Db, companyId: number): Promise<(workDate: string) => PayRulesConfig> {
  const rows = await db
    .select({ effective_from: hr_pay_rule_versions.effective_from, rules: hr_pay_rule_versions.rules })
    .from(hr_pay_rule_versions)
    .where(eq(hr_pay_rule_versions.company_id, companyId));
  const versions = rows.map((r) => ({ effectiveFrom: r.effective_from, rules: normalizePayRules(r.rules) }));
  const cache = new Map<string, PayRulesConfig>();
  return (workDate) => {
    let r = cache.get(workDate);
    if (!r) {
      r = resolvePayRulesAsOf(versions, workDate);
      cache.set(workDate, r);
    }
    return r;
  };
}

/** The day rules (shift, lunch, grace, blocks) in force on a work date. */
export async function rulesResolver(db: Db, companyId: number): Promise<(workDate: string) => AttendanceRules> {
  const cfgFor = await payRulesResolver(db, companyId);
  return (workDate) => toAttendanceRules(cfgFor(workDate));
}

/** Active sites for the check, and every site's name (an inactive site still names old punches). */
export async function loadSites(db: Db, companyId: number): Promise<{ active: PunchSite[]; names: Map<number, string> }> {
  const rows = await db.select().from(hr_punch_sites).where(eq(hr_punch_sites.company_id, companyId)).orderBy(asc(hr_punch_sites.name));
  return {
    active: rows.filter((r) => r.active).map((r) => ({ id: r.id, name: r.name, lat: r.lat, lng: r.lng, radiusM: r.radius_m })),
    names: new Map(rows.map((r) => [r.id, r.name])),
  };
}

/* The punch gates for a company (HC-0125): when a gate is on, a phone punch
 * that lacks a selfie / is not within a site is REFUSED. Absent row = both off,
 * the old evidence-only behaviour. */
export type AttendanceSettings = { requireSelfie: boolean; requireOnSite: boolean };

export async function loadAttendanceSettings(db: Db, companyId: number): Promise<AttendanceSettings> {
  const row = await db
    .select()
    .from(hr_attendance_settings)
    .where(eq(hr_attendance_settings.company_id, companyId))
    .limit(1)
    .then((r) => r.at(0));
  return { requireSelfie: !!row?.require_selfie, requireOnSite: !!row?.require_on_site };
}

/** Forgotten open punches (no clock-out past the cutoff) whose day is not on
 *  Working Hours yet. Nothing is written to the punch: it stays open for HR. */
export async function unsyncedForgottenPunchIds(db: Db, companyId: number, employeeId: number | null, now: Date): Promise<number[]> {
  const rows = await db
    .select({ id: hr_attendance.id, employee_id: hr_attendance.employee_id, work_date: hr_attendance.work_date, clock_in_at: hr_attendance.clock_in_at })
    .from(hr_attendance)
    .where(
      and(
        eq(hr_attendance.company_id, companyId),
        employeeId != null ? eq(hr_attendance.employee_id, employeeId) : undefined,
        isNotNull(hr_attendance.clock_in_at),
        isNull(hr_attendance.clock_out_at),
        lt(hr_attendance.clock_in_at, forgottenCutoff(now).toISOString()),
        notExists(db.select({ one: sql`1` }).from(hr_working_hours).where(eq(hr_working_hours.attendance_id, hr_attendance.id))),
      ),
    );
  if (rows.length === 0) return [];
  const onTrip = await tripCrewOnOpenDays(db, companyId, now);
  return rows.filter((r) => !!r.clock_in_at && isForgottenOpenPunch(asDate(r.clock_in_at), now, onTrip(r.work_date, r.employee_id))).map((r) => r.id);
}
