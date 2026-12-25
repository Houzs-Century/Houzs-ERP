// ----------------------------------------------------------------------------
// hr-late-days — the late days of an employee's pay cycle, which HR may reduce
// or cancel until the month is finalised (owner 2026-12-25). Mounted on /api/hr
// behind hr.employees.read; the write needs hr.employees.manage.
//
//   GET /late-days?period=YYYY-MM&employeeId   the cycle's late days
//   PUT /late-days {employeeId, workDate, lateMin, reason}   lateMin null undoes
//
// The punch is never changed. A save re-judges the day's hours and dock, then
// works the employee's draft slip out again so the allowance follows.
// ----------------------------------------------------------------------------
import { Hono } from "hono";
import type { Context } from "hono";
import { and, asc, eq, gte, isNotNull, lte } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { hr_attendance, hr_employees, hr_late_adjustments, hr_payslips, users } from "../db/schema";
import { requireActiveCompanyId } from "../scm/lib/companyScope";
import { todayMyt } from "../scm/lib/my-time";
import { minutesFromWorkDate } from "../scm/shared/hr-attendance";
import { variablePayWindow } from "../scm/shared/hr-payroll";
import { hasPermission } from "../services/permissions";
import { audit } from "../services/audit";
import { ATTENDANCE_LATE_FORFEIT_OVER } from "./lib/hr-attendance-allowance";
import { payRulesResolver } from "./lib/hr-attendance-store";
import { asDate } from "./lib/hr-attendance-view";
import { scopedEmployeeIds } from "./lib/hr-confirmer-scope";
import { redockDay } from "./lib/hr-labor-store";
import { lateDayOf, parseLateAdjustment, periodsPaying, type LateDay } from "./lib/hr-late-days";
import { computePeriod, lockedPeriods, payslipRow, periodBounds } from "./lib/hr-payroll-store";
import { shiftRulesResolver } from "./lib/hr-shift-store";

type Ctx = Context<{ Bindings: Env }>;
type Db = ReturnType<typeof getDb>;

export const hrLateDays = new Hono<{ Bindings: Env }>();

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const FORBIDDEN = { error: "forbidden", message: "You don't have permission to change HR records." } as const;

function canManage(c: Ctx): boolean {
  const u = c.get("user");
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- tests and scripts build AuthUser without permissions_set
  return hasPermission(u.permissions_set ?? u.permissions, "hr.employees.manage");
}

async function employeeOf(db: Db, companyId: number, id: number) {
  if (!Number.isInteger(id) || id <= 0) return undefined;
  return (
    await db
      .select({ id: hr_employees.id, emp_no: hr_employees.emp_no, resigned_on: hr_employees.resigned_on })
      .from(hr_employees)
      .where(and(eq(hr_employees.company_id, companyId), eq(hr_employees.id, id)))
      .limit(1)
  ).at(0);
}

async function loadLateDays(db: Db, companyId: number, employeeId: number, from: string, to: string): Promise<LateDay[]> {
  const [punches, adjustments, shift] = await Promise.all([
    db
      .select({ work_date: hr_attendance.work_date, clock_in_at: hr_attendance.clock_in_at })
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, companyId), eq(hr_attendance.employee_id, employeeId), isNotNull(hr_attendance.clock_in_at), gte(hr_attendance.work_date, from), lte(hr_attendance.work_date, to)))
      .orderBy(asc(hr_attendance.work_date)),
    db
      .select({ work_date: hr_late_adjustments.work_date, late_min: hr_late_adjustments.late_min, reason: hr_late_adjustments.reason, by: users.name })
      .from(hr_late_adjustments)
      .leftJoin(users, eq(users.id, hr_late_adjustments.updated_by))
      .where(and(eq(hr_late_adjustments.company_id, companyId), eq(hr_late_adjustments.employee_id, employeeId), gte(hr_late_adjustments.work_date, from), lte(hr_late_adjustments.work_date, to))),
    shiftRulesResolver(db, companyId, from, to),
  ]);
  const adjOf = new Map(adjustments.map((a) => [a.work_date, { lateMin: a.late_min, reason: a.reason, byName: a.by }]));
  return punches.flatMap((p) => {
    if (!p.clock_in_at) return [];
    const day = lateDayOf(p.work_date, minutesFromWorkDate(p.work_date, asDate(p.clock_in_at)), shift.rulesFor(p.work_date, employeeId), adjOf.get(p.work_date) ?? null);
    return day ? [day] : [];
  });
}

/** Work an employee's stored draft slip out again; a month with no slip, or a finalised one, is left alone. */
async function refreshDraftSlip(db: Db, companyId: number, employeeId: number, period: string): Promise<void> {
  const draft = and(eq(hr_payslips.company_id, companyId), eq(hr_payslips.employee_id, employeeId), eq(hr_payslips.period, period), eq(hr_payslips.status, "DRAFT"));
  if (!(await db.select({ id: hr_payslips.id }).from(hr_payslips).where(draft).limit(1)).length) return;
  const slip = (await computePeriod(db, companyId, period, todayMyt(), employeeId)).at(0);
  if (!slip) return;
  const { created_by: _keep, ...figures } = payslipRow(companyId, period, slip, null);
  await db.update(hr_payslips).set({ ...figures, updated_at: new Date().toISOString() }).where(draft);
}

hrLateDays.get("/late-days", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const period = c.req.query("period") ?? "";
  if (!PERIOD.test(period)) return c.json({ error: "bad_period", message: "Pick a month." }, 400);
  const db = getDb(c.env);
  const emp = await employeeOf(db, co.companyId, Number(c.req.query("employeeId")));
  const scope = scopedEmployeeIds(c.get("user").id);
  if (!emp || (scope && !new Set(scope).has(emp.id))) return c.json({ error: "not_found_in_company", message: "That employee isn't in the company you're working in." }, 404);
  const { year, month, last } = periodBounds(period);
  const rules = (await payRulesResolver(db, co.companyId))(last);
  const { from, to } = variablePayWindow(year, month, rules.variablePayCutoffDay, emp.resigned_on ?? "");
  const [days, locked] = await Promise.all([loadLateDays(db, co.companyId, emp.id, from, to), lockedPeriods(db, co.companyId)]);
  return c.json({
    from,
    to,
    days,
    lateDays: days.filter((d) => d.lateMin > 0).length,
    forfeitOver: ATTENDANCE_LATE_FORFEIT_OVER,
    lateFromMin: rules.lateGraceMin + 1,
    locked: locked.has(period),
    canManage: canManage(c),
  });
});

hrLateDays.put("/late-days", async (c) => {
  if (!canManage(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const workDate = typeof body.workDate === "string" ? body.workDate : "";
  if (!YMD.test(workDate)) return c.json({ error: "validation_failed", message: "Pick a date." }, 400);
  const db = getDb(c.env);
  const emp = await employeeOf(db, co.companyId, Number(body.employeeId));
  if (!emp) return c.json({ error: "not_found_in_company", message: "That employee isn't in the company you're working in." }, 404);
  const [rulesOn, locked, days] = await Promise.all([payRulesResolver(db, co.companyId), lockedPeriods(db, co.companyId), loadLateDays(db, co.companyId, emp.id, workDate, workDate)]);
  const periods = periodsPaying(workDate, (p) => rulesOn(periodBounds(p).last).variablePayCutoffDay, emp.resigned_on ?? "");
  const closed = periods.find((p) => locked.has(p));
  if (closed) return c.json({ error: "locked", message: `${closed} payroll is finalised. Set it back to draft before changing lateness.` }, 409);
  const day = days.at(0);
  if (!day) return c.json({ error: "not_late", message: "That day is not late." }, 409);
  const next = parseLateAdjustment(body, day.punchLateMin);
  if (next !== "undo" && "problem" in next) return c.json({ error: "validation_failed", message: next.problem }, 400);
  const mine = and(eq(hr_late_adjustments.company_id, co.companyId), eq(hr_late_adjustments.employee_id, emp.id), eq(hr_late_adjustments.work_date, workDate));
  if (next === "undo") {
    await db.delete(hr_late_adjustments).where(mine);
  } else {
    const values = { late_min: next.lateMin, reason: next.reason, updated_by: c.get("user").id, updated_at: new Date().toISOString() };
    await db
      .insert(hr_late_adjustments)
      .values({ company_id: co.companyId, employee_id: emp.id, work_date: workDate, ...values })
      .onConflictDoUpdate({ target: [hr_late_adjustments.company_id, hr_late_adjustments.employee_id, hr_late_adjustments.work_date], set: values });
  }
  await audit(c, {
    action: "hr.late.adjust",
    entityType: "hr_employee",
    entityId: emp.id,
    summary: `${emp.emp_no} ${workDate}: late ${day.lateMin} min -> ${next === "undo" ? day.punchLateMin : next.lateMin} min${next === "undo" ? " (back to the punch)" : ` (${next.reason})`}`,
    meta: { before: day.adjustment, punchLateMin: day.punchLateMin, after: next === "undo" ? null : next },
  });
  await redockDay(db, co.companyId, emp.id, workDate, new Date());
  for (const p of periods) await refreshDraftSlip(db, co.companyId, emp.id, p);
  return c.json({ ok: true });
});
