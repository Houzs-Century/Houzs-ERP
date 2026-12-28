/* HR shift groups — DB side (HC-0125). Loads the groups, the employee->group
 * map and, for a date window, the delivery days (from the trip rows), and
 * returns an employee-aware shift resolver: the global rules with the
 * employee's group shift, or its delivery-day shift on a day a trip row shows
 * them on a delivery. Pure maths is in hr-shift.ts. */
import { and, asc, eq, gte, lte } from "drizzle-orm";
import { getDb } from "../../db/client";
import { hr_employees, hr_late_adjustments, hr_public_holidays, hr_shift_groups } from "../../db/schema";
import type { AttendanceRules } from "../../scm/shared/hr-attendance";
import { rulesResolver } from "./hr-attendance-store";
import { deliveryKey, rulesOnDate, shiftRulesFor, type ShiftGroupShift } from "./hr-shift";
import { tripCrewDays } from "./hr-trip-store";

type Db = ReturnType<typeof getDb>;

export type ShiftGroupRow = { id: number; name: string; startMin: number; endMin: number; deliveryStartMin: number | null; deliveryEndMin: number | null; sortOrder: number; active: boolean };

const groupOut = (g: typeof hr_shift_groups.$inferSelect): ShiftGroupRow => ({
  id: g.id,
  name: g.name,
  startMin: g.start_min,
  endMin: g.end_min,
  deliveryStartMin: g.delivery_start_min,
  deliveryEndMin: g.delivery_end_min,
  sortOrder: g.sort_order,
  active: g.active,
});

export async function loadShiftGroups(db: Db, companyId: number): Promise<ShiftGroupRow[]> {
  const rows = await db.select().from(hr_shift_groups).where(eq(hr_shift_groups.company_id, companyId)).orderBy(asc(hr_shift_groups.sort_order), asc(hr_shift_groups.id));
  return rows.map(groupOut);
}

export type ShiftResolver = {
  rulesFor: (workDate: string, employeeId: number) => AttendanceRules;
  hasGroup: (employeeId: number) => boolean;
};

/** An employee-aware shift resolver over [fromYmd, toYmd]. Preloads groups, the
 *  employee->group map and the window's delivery days, so each lookup is O(1).
 *  An employee with no group keeps the global pay-rules shift. A day HR adjusted
 *  carries its lateness cap, so every reader of lateness sees the same figure. */
export async function shiftRulesResolver(db: Db, companyId: number, fromYmd: string, toYmd: string): Promise<ShiftResolver> {
  const [baseFor, groups, emps, deliveries, holidays, lateCaps] = await Promise.all([
    rulesResolver(db, companyId),
    db.select().from(hr_shift_groups).where(eq(hr_shift_groups.company_id, companyId)),
    db.select({ id: hr_employees.id, shift_group_id: hr_employees.shift_group_id }).from(hr_employees).where(eq(hr_employees.company_id, companyId)),
    tripCrewDays(db, companyId, fromYmd, toYmd),
    db
      .select({ date: hr_public_holidays.holiday_date })
      .from(hr_public_holidays)
      .where(and(eq(hr_public_holidays.company_id, companyId), gte(hr_public_holidays.holiday_date, fromYmd), lte(hr_public_holidays.holiday_date, toYmd))),
    db
      .select({ employee_id: hr_late_adjustments.employee_id, work_date: hr_late_adjustments.work_date, late_min: hr_late_adjustments.late_min })
      .from(hr_late_adjustments)
      .where(and(eq(hr_late_adjustments.company_id, companyId), gte(hr_late_adjustments.work_date, fromYmd), lte(hr_late_adjustments.work_date, toYmd))),
  ]);
  const capOf = new Map(lateCaps.map((r) => [`${r.employee_id}:${r.work_date}`, r.late_min]));
  const holidaySet = new Set(holidays.map((h) => h.date));
  const groupById = new Map<number, ShiftGroupShift>(groups.map((g) => [g.id, { startMin: g.start_min, endMin: g.end_min, deliveryStartMin: g.delivery_start_min, deliveryEndMin: g.delivery_end_min }]));
  const groupOfEmp = new Map<number, number | null>(emps.map((e) => [e.id, e.shift_group_id]));
  const deliverySet = new Set(deliveries.flatMap((r) => r.crew.map((id) => deliveryKey(id, r.tripDate))));
  return {
    rulesFor: (workDate, employeeId) => {
      const base = rulesOnDate(baseFor(workDate), workDate, holidaySet);
      const gid = groupOfEmp.get(employeeId) ?? null;
      const group = gid != null ? (groupById.get(gid) ?? null) : null;
      const rules = shiftRulesFor(base, group, deliverySet.has(deliveryKey(employeeId, workDate)));
      const lateCapMin = capOf.get(`${employeeId}:${workDate}`);
      return lateCapMin === undefined ? rules : { ...rules, lateCapMin };
    },
    hasGroup: (employeeId) => (groupOfEmp.get(employeeId) ?? null) != null,
  };
}
