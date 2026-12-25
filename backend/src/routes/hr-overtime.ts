// ----------------------------------------------------------------------------
// hr-overtime — HR corrects or adds overtime (owner 2026-12-25). Mounted on
// /api/hr behind hr.employees.read; every route here needs hr.employees.manage
// AND hr.ot.confirm, because what it saves is confirmed and paid.
//
//   POST /overtime {employeeId, workDate, startHHMM, endHHMM, reason}   add one
//   PUT  /overtime/:id {startHHMM, endHHMM, reason}   change the window, confirm it
//   POST /overtime/:id/unconfirm {reason}   confirmed after all is not paid
//
// The punch is never changed. A saved figure is CONFIRMED, so a later punch
// sync leaves it alone (planAutoOtClaim). Closed once the month is finalised.
// ----------------------------------------------------------------------------
import { Hono } from "hono";
import type { Context } from "hono";
import { and, eq, gte, lte } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { hr_employees, hr_ot_claims } from "../db/schema";
import { requireActiveCompanyId } from "../scm/lib/companyScope";
import { todayMyt } from "../scm/lib/my-time";
import { workClock } from "../scm/shared/hr-attendance";
import { employedOn } from "../scm/shared/hr-employee";
import { hasPermission } from "../services/permissions";
import { audit } from "../services/audit";
import { HR_REVIEW_PERMISSION, notifyHrRequestDecided } from "../services/hrRequestNotify";
import { payRulesResolver } from "./lib/hr-attendance-store";
import { periodsPaying } from "./lib/hr-late-days";
import { isDriverPosition } from "./lib/hr-ot";
import { hrOtNote, otWindowLabel, overlappingOt, parseHrOt, type OtWindow } from "./lib/hr-ot-edit";
import { lockedPeriods, periodBounds, refreshDraftSlip } from "./lib/hr-payroll-store";
import { hrReviewRefusal } from "./lib/hr-review-guard";

type Ctx = Context<{ Bindings: Env }>;
type Db = ReturnType<typeof getDb>;
type Claim = typeof hr_ot_claims.$inferSelect;

export const hrOvertime = new Hono<{ Bindings: Env }>();

const FORBIDDEN = { error: "forbidden", message: "You don't have permission to change overtime." } as const;
const NOT_FOUND = { error: "not_found", message: "That overtime is gone. Reload the page." } as const;
const CHANGED = { error: "changed", message: "Someone else just changed that overtime. Reload the page and look again." } as const;

const permsOf = (c: Ctx) => {
  const u = c.get("user");
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- tests and scripts build AuthUser without permissions_set
  return u.permissions_set ?? u.permissions;
};
const canEditOt = (c: Ctx): boolean => hasPermission(permsOf(c), "hr.employees.manage") && hasPermission(permsOf(c), HR_REVIEW_PERMISSION.ot);

const plusDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const claimWindow = (r: Claim): OtWindow => ({ startMin: r.start_min, endMin: r.end_min });

async function employeeOf(db: Db, companyId: number, id: number) {
  if (!Number.isInteger(id) || id <= 0) return undefined;
  return (
    await db
      .select({ id: hr_employees.id, emp_no: hr_employees.emp_no, user_id: hr_employees.user_id, position: hr_employees.position, status: hr_employees.status, join_date: hr_employees.join_date, resigned_on: hr_employees.resigned_on })
      .from(hr_employees)
      .where(and(eq(hr_employees.company_id, companyId), eq(hr_employees.id, id)))
      .limit(1)
  ).at(0);
}
type Emp = NonNullable<Awaited<ReturnType<typeof employeeOf>>>;

async function claimOf(db: Db, companyId: number, id: number): Promise<Claim | undefined> {
  if (!Number.isInteger(id) || id <= 0) return undefined;
  return (await db.select().from(hr_ot_claims).where(and(eq(hr_ot_claims.company_id, companyId), eq(hr_ot_claims.id, id))).limit(1)).at(0);
}

/** Nobody sets their own overtime, as nobody confirms it. */
async function ownRefusal(c: Ctx, db: Db, companyId: number, employeeId: number): Promise<Response | null> {
  const userId = c.get("user").id;
  const own = (await db.select({ id: hr_employees.id }).from(hr_employees).where(and(eq(hr_employees.company_id, companyId), eq(hr_employees.user_id, userId))).limit(1)).at(0);
  const refused = hrReviewRefusal({ userId, ownEmployeeId: own?.id ?? null, wildcard: hasPermission(permsOf(c), "*") }, employeeId);
  return refused ? c.json(refused.body, refused.status) : null;
}

/** The payroll months the day is paid in, or the finalised one that closes it. */
async function payMonths(db: Db, companyId: number, workDate: string, emp: Emp): Promise<{ periods: string[]; closed: string | undefined }> {
  const [rulesOn, locked] = await Promise.all([payRulesResolver(db, companyId), lockedPeriods(db, companyId)]);
  const periods = periodsPaying(workDate, (p) => rulesOn(periodBounds(p).last).variablePayCutoffDay, emp.resigned_on ?? "");
  return { periods, closed: periods.find((p) => locked.has(p)) };
}
const LOCKED = (month: string) => ({ error: "locked", message: `${month} payroll is finalised. Set it back to draft before changing overtime.` }) as const;

const claimsAround = (db: Db, companyId: number, employeeId: number, workDate: string): Promise<Claim[]> =>
  db
    .select()
    .from(hr_ot_claims)
    .where(and(eq(hr_ot_claims.company_id, companyId), eq(hr_ot_claims.employee_id, employeeId), gte(hr_ot_claims.work_date, plusDays(workDate, -1)), lte(hr_ot_claims.work_date, plusDays(workDate, 1))));

const overlapBody = (r: Claim) => ({ error: "overlap", message: `This overlaps the overtime on ${r.work_date}, ${otWindowLabel(claimWindow(r))}. Change that one instead.` }) as const;

const refreshSlips = async (db: Db, companyId: number, employeeId: number, periods: string[]) => {
  for (const p of periods) await refreshDraftSlip(db, companyId, employeeId, p);
};

/** The worker hears about a claim they filed themselves. One HR or the punch made has nobody waiting. */
const tellWorker = (c: Ctx, companyId: number, r: Claim, emp: Emp, approved: boolean, reason: string | null) =>
  notifyHrRequestDecided(c.env, {
    kind: "ot", companyId, requestId: r.id, requesterId: r.created_by != null && r.created_by === emp.user_id ? r.created_by : null, reviewerId: c.get("user").id, approved,
    type: "overtime", dates: { from: r.work_date, to: r.work_date, times: `${workClock(r.start_min)} to ${workClock(r.end_min)}`, claim: false },
    reason,
  });

hrOvertime.post("/overtime", async (c) => {
  if (!canEditOt(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const workDate = typeof body.workDate === "string" ? body.workDate : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate) || Number.isNaN(Date.parse(`${workDate}T00:00:00Z`))) return c.json({ error: "validation_failed", message: "Pick the day the overtime was on." }, 400);
  if (workDate > todayMyt()) return c.json({ error: "validation_failed", message: "That day has not happened yet." }, 400);
  const next = parseHrOt(body);
  if ("problem" in next) return c.json({ error: "validation_failed", message: next.problem }, 400);
  const db = getDb(c.env);
  const emp = await employeeOf(db, co.companyId, Number(body.employeeId));
  if (!emp) return c.json({ error: "not_found_in_company", message: "That employee isn't in the company you're working in." }, 404);
  const own = await ownRefusal(c, db, co.companyId, emp.id);
  if (own) return own;
  if (!employedOn(emp.status, emp.resigned_on, workDate) || (emp.join_date && workDate < emp.join_date)) return c.json({ error: "not_employed", message: "They were not employed on that day." }, 409);
  if (isDriverPosition(emp.position)) return c.json({ error: "driver", message: "Drivers are paid by trip, so they have no overtime." }, 409);
  const { periods, closed } = await payMonths(db, co.companyId, workDate, emp);
  if (closed) return c.json(LOCKED(closed), 409);
  // The day's unconfirmed punch figure gives way to HR's, as it does to a worker's own report.
  const replaced = (r: Claim) => r.work_date === workDate && r.source === "AUTO" && r.status === "PENDING";
  const around = await claimsAround(db, co.companyId, emp.id, workDate);
  const hit = overlappingOt(workDate, next, around.filter((r) => !replaced(r)));
  if (hit) return c.json(overlapBody(hit), 409);
  const userId = c.get("user").id;
  const at = new Date().toISOString();
  const [row] = await db
    .insert(hr_ot_claims)
    .values({ company_id: co.companyId, employee_id: emp.id, work_date: workDate, start_min: next.startMin, end_min: next.endMin, note: hrOtNote("Added by HR", null, next.reason), status: "CONFIRMED", source: "REPORTED", created_by: userId, reviewed_by: userId, reviewed_at: at })
    .returning({ id: hr_ot_claims.id });
  await db
    .delete(hr_ot_claims)
    .where(and(eq(hr_ot_claims.company_id, co.companyId), eq(hr_ot_claims.employee_id, emp.id), eq(hr_ot_claims.work_date, workDate), eq(hr_ot_claims.source, "AUTO"), eq(hr_ot_claims.status, "PENDING")));
  await audit(c, {
    action: "hr.ot.add",
    entityType: "hr_employee",
    entityId: emp.id,
    summary: `${emp.emp_no} ${workDate}: overtime ${otWindowLabel(next)} added (${next.reason})`,
    meta: { claimId: row.id, after: next, replacedPunch: around.filter(replaced).map(claimWindow) },
  });
  await refreshSlips(db, co.companyId, emp.id, periods);
  return c.json({ id: row.id }, 201);
});

/** The claim and its employee when this user may change it now, or the refusal. */
async function editable(c: Ctx, db: Db, companyId: number): Promise<{ claim: Claim; emp: Emp; periods: string[] } | Response> {
  const claim = await claimOf(db, companyId, Number(c.req.param("id")));
  const emp = claim && (await employeeOf(db, companyId, claim.employee_id));
  if (!emp) return c.json(NOT_FOUND, 404);
  const own = await ownRefusal(c, db, companyId, emp.id);
  if (own) return own;
  const { periods, closed } = await payMonths(db, companyId, claim.work_date, emp);
  return closed ? c.json(LOCKED(closed), 409) : { claim, emp, periods };
}

/** Writes only while the row still reads as it did, so two people never overwrite each other. */
const saveClaim = async (db: Db, companyId: number, was: Claim, set: Partial<typeof hr_ot_claims.$inferInsert>): Promise<Claim | undefined> =>
  (
    await db
      .update(hr_ot_claims)
      .set(set)
      .where(and(eq(hr_ot_claims.id, was.id), eq(hr_ot_claims.company_id, companyId), eq(hr_ot_claims.status, was.status), eq(hr_ot_claims.start_min, was.start_min), eq(hr_ot_claims.end_min, was.end_min)))
      .returning()
  ).at(0);

hrOvertime.put("/overtime/:id", async (c) => {
  if (!canEditOt(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const next = parseHrOt((await c.req.json().catch(() => ({}))) as Record<string, unknown>);
  if ("problem" in next) return c.json({ error: "validation_failed", message: next.problem }, 400);
  const db = getDb(c.env);
  const found = await editable(c, db, co.companyId);
  if (found instanceof Response) return found;
  const { claim, emp, periods } = found;
  const was = claimWindow(claim);
  const hit = overlappingOt(claim.work_date, next, (await claimsAround(db, co.companyId, emp.id, claim.work_date)).filter((r) => r.id !== claim.id));
  if (hit) return c.json(overlapBody(hit), 409);
  const at = new Date().toISOString();
  const saved = await saveClaim(db, co.companyId, claim, {
    start_min: next.startMin, end_min: next.endMin, note: hrOtNote(claim.note, was, next.reason), status: "CONFIRMED", reject_reason: null,
    reviewed_by: c.get("user").id, reviewed_at: at, updated_at: at,
  });
  if (!saved) return c.json(CHANGED, 409);
  await audit(c, {
    action: "hr.ot.adjust",
    entityType: "hr_employee",
    entityId: emp.id,
    summary: `${emp.emp_no} ${claim.work_date}: overtime ${otWindowLabel(was)} -> ${otWindowLabel(next)}, confirmed (${next.reason})`,
    meta: { claimId: claim.id, before: { ...was, status: claim.status, note: claim.note }, after: next },
  });
  await refreshSlips(db, co.companyId, emp.id, periods);
  await tellWorker(c, co.companyId, saved, emp, true, null);
  return c.json({ ok: true });
});

hrOvertime.post("/overtime/:id/unconfirm", async (c) => {
  if (!canEditOt(c)) return c.json(FORBIDDEN, 403);
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!reason) return c.json({ error: "validation_failed", message: "Give a reason for the change." }, 400);
  const db = getDb(c.env);
  const found = await editable(c, db, co.companyId);
  if (found instanceof Response) return found;
  const { claim, emp, periods } = found;
  if (claim.status !== "CONFIRMED") return c.json({ error: "not_confirmed", message: "That overtime is not confirmed." }, 409);
  const at = new Date().toISOString();
  const saved = await saveClaim(db, co.companyId, claim, { status: "REJECTED", reject_reason: reason, reviewed_by: c.get("user").id, reviewed_at: at, updated_at: at });
  if (!saved) return c.json(CHANGED, 409);
  await audit(c, {
    action: "hr.ot.unconfirm",
    entityType: "hr_employee",
    entityId: emp.id,
    summary: `${emp.emp_no} ${claim.work_date}: confirmed overtime ${otWindowLabel(claimWindow(claim))} rejected (${reason})`,
    meta: { claimId: claim.id },
  });
  await refreshSlips(db, co.companyId, emp.id, periods);
  await tellWorker(c, co.companyId, saved, emp, false, reason);
  return c.json({ ok: true });
});
