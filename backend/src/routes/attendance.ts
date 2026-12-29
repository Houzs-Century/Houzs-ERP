// ----------------------------------------------------------------------------
// attendance — the phone punch clock (HC-0125 phase 2), ported from Hookka's
// POST /api/worker/clock. Drivers and warehouse crew punch with their own ERP
// account (Nico: option B), so this is NOT behind the hr.employees.* keys:
// any signed-in caller may use it, and every route answers only for the
// ACTIVE employee row linked to that account in the active company.
//
//   GET  /me                      my employee, today, an open punch, last 14 days
//   POST /punch                   multipart: action, lat, lng, accuracy, photo
//   GET  /me/photo/:id?which=in   my own selfie back
//   GET  /me/pay                  My pay: this month so far, and approved payslips
//   GET  /me/payslip/:period      one approved or paid payslip
//
// The selfie and GPS are evidence, not gates (as in Hookka): a punch with no
// photo or no location still records, and HR sees which.
// ----------------------------------------------------------------------------
import { Hono } from "hono";
import type { Context } from "hono";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, type SQL } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { hr_attendance, hr_employees, hr_leave_requests, hr_ot_claims, hr_punch_corrections, hr_payslips, hr_working_hours } from "../db/schema";
import { requireActiveCompanyId } from "../scm/lib/companyScope";
import { todayMyt } from "../scm/lib/my-time";
import { hasPermission } from "../services/permissions";
import { HR_REVIEW_PERMISSION, notifyHrRequestDecided, notifyHrRequestFiled } from "../services/hrRequestNotify";
import { checkPunchLocation, instantOnWorkDate } from "../scm/shared/hr-attendance";
import { employedOn } from "../scm/shared/hr-employee";
import { variablePayWindow } from "../scm/shared/hr-payroll";
import { attendanceView, tripCrewCutoff, isForgottenOpenPunch, asDate, punchGateRefusal, rowSegments, segmentSummaryColumns, type AttendanceRow } from "./lib/hr-attendance-view";
import { applyPunch, daySummary, MAX_PUNCH_PAIRS } from "./lib/hr-attendance-segments";
import { loadSites, loadAttendanceSettings } from "./lib/hr-attendance-store";
import { parseOtSegment } from "./lib/hr-ot";
import { parsePunchFix } from "./lib/hr-punch";
import {
  LEAVE_FILE_TYPES,
  claimPayrollPeriod,
  isClaimKind,
  leaveFilesRefusal,
  leaveOptionLabel,
  leaveOptionValue,
  normalizeLeaveAttachments,
  parseLeaveRequest,
  type LeaveAttachment,
  LEAVE_OPTIONS,
} from "./lib/hr-leave";
import { loadLeaveOptions } from "./lib/hr-leave-settings";
import { scopedEmployeeIds } from "./lib/hr-confirmer-scope";
import { hrReviewRefusal } from "./lib/hr-review-guard";
import { shiftRulesResolver } from "./lib/hr-shift-store";
import { tripCrewOnOpenDays, type OnTrip } from "./lib/hr-trip-crew-day";
import { applyDayDock, syncDayFromPunch, syncForgottenPunches } from "./lib/hr-labor-store";
import { computePeriod, cutoffDayResolver, periodBounds } from "./lib/hr-payroll-store";
import { payMonthOf } from "./lib/hr-late-days";
import { firstPayrollPeriod } from "./lib/hr-payslip";
import { slipOut, type SlipRow } from "./hr-payroll";
import { NOT_A_PICTURE, pictureTypeOf } from "../lib/file-content";

type Ctx = Context<{ Bindings: Env }>;
type Db = ReturnType<typeof getDb>;

export const attendance = new Hono<{ Bindings: Env }>();

const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PHOTO_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const NOT_LINKED = {
  error: "not_linked",
  message: "Your account is not linked to an employee yet. Ask HR to link it in Employees & Attendance.",
} as const;

async function myEmployee(db: Db, companyId: number, userId: number) {
  const rows = await db
    .select({ id: hr_employees.id, emp_no: hr_employees.emp_no, name: hr_employees.name, status: hr_employees.status, resigned_on: hr_employees.resigned_on })
    .from(hr_employees)
    .where(and(eq(hr_employees.company_id, companyId), eq(hr_employees.user_id, userId)))
    .limit(1);
  return rows.at(0);
}

const NOT_EMPLOYED = { error: "not_active", message: "Your employee record is not active. Ask HR." } as const;
const employedToday = (emp: { status: string; resigned_on: string | null }) => employedOn(emp.status, emp.resigned_on, todayMyt());

async function reviewGate(c: Ctx, db: Db, companyId: number, employeeId: number | undefined): Promise<Response | null> {
  if (employeeId == null) return null;
  const user = c.get("user");
  const own = await myEmployee(db, companyId, user.id);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- tests build AuthUser without permissions_set
  const wildcard = hasPermission(user.permissions_set ?? user.permissions, "*");
  const refused = hrReviewRefusal({ userId: user.id, ownEmployeeId: own?.id ?? null, wildcard }, Number(employeeId));
  return refused ? c.json(refused.body, refused.status) : null;
}

const scopedTo = (c: Ctx, col: Parameters<typeof inArray>[0]) => {
  const scope = scopedEmployeeIds(c.get("user").id);
  return scope ? inArray(col, [...scope]) : undefined;
};

async function openPunch(db: Db, companyId: number, employeeId: number, now: Date, onTrip: OnTrip) {
  const rows = await db
    .select()
    .from(hr_attendance)
    .where(
      and(
        eq(hr_attendance.company_id, companyId),
        eq(hr_attendance.employee_id, employeeId),
        isNotNull(hr_attendance.clock_in_at),
        isNull(hr_attendance.clock_out_at),
        gte(hr_attendance.clock_in_at, tripCrewCutoff(now).toISOString()),
      ),
    )
    .orderBy(desc(hr_attendance.clock_in_at))
    .limit(1);
  const row = rows.at(0);
  if (!row?.clock_in_at) return undefined;
  return isForgottenOpenPunch(asDate(row.clock_in_at), now, onTrip(row.work_date, employeeId)) ? undefined : row;
}

const otTimes = (startMin: number, endMin: number) => {
  const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${hhmm(startMin)} to ${hhmm(endMin)}`;
};

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

attendance.get("/me", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  if (!emp || !employedToday(emp)) return c.json({ linked: false });
  const now = new Date();
  await syncForgottenPunches(db, co.companyId, emp.id, now);
  const since = todayMyt(-13);
  const [rows, shiftRes, sites, onTrip] = await Promise.all([
    db
      .select()
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.employee_id, emp.id), gte(hr_attendance.work_date, since)))
      .orderBy(desc(hr_attendance.work_date)),
    shiftRulesResolver(db, co.companyId, since, todayMyt()),
    loadSites(db, co.companyId),
    tripCrewOnOpenDays(db, co.companyId, now),
  ]);
  const views = rows.map((r) => attendanceView(r as AttendanceRow, shiftRes.rulesFor(r.work_date, emp.id), sites.names, now, onTrip(r.work_date, emp.id)));
  const today = todayMyt();
  const shift = shiftRes.rulesFor(today, emp.id);
  return c.json({
    linked: true,
    employee: { empNo: emp.emp_no, name: emp.name },
    today,
    shift: { startMin: shift.startMin, endMin: shift.endMin },
    open: views.find((v) => v.open) ?? null,
    todayDay: views.find((v) => v.workDate === today) ?? null,
    recent: views,
    sitesConfigured: sites.active.length,
    // Active sites' coordinates so the phone can show the live distance to the
    // nearest one before a punch (HC-0125; needed once require_on_site is on).
    sites: sites.active,
  });
});

attendance.post("/punch", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const userId = c.get("user").id;
  const emp = await myEmployee(db, co.companyId, userId);
  if (!emp) return c.json(NOT_LINKED, 403);
  if (!employedToday(emp)) return c.json(NOT_EMPLOYED, 403);

  let form: Awaited<ReturnType<typeof c.req.parseBody>>;
  try {
    form = await c.req.parseBody();
  } catch {
    return c.json({ error: "bad_body", message: "The punch did not arrive. Please tap again." }, 400);
  }
  const action = form.action === "CLOCK_IN" || form.action === "CLOCK_OUT" ? form.action : null;
  if (!action) return c.json({ error: "bad_action", message: "Clock in or clock out?" }, 400);
  const lat = num(form.lat);
  const lng = num(form.lng);
  const hasGps = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const accuracy = num(form.accuracy);
  const photo = form.photo instanceof File && form.photo.size > 0 ? form.photo : null;
  if (photo && (!PHOTO_TYPES[photo.type] || photo.size > PHOTO_MAX_BYTES)) {
    return c.json({ error: "bad_photo", message: "The photo must be a JPEG, PNG or WebP under 2 MB." }, 400);
  }

  const now = new Date();
  const today = todayMyt();
  await syncForgottenPunches(db, co.companyId, emp.id, now);
  const onTrip = await tripCrewOnOpenDays(db, co.companyId, now);
  const [todayRow, open] = await Promise.all([
    db
      .select()
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.employee_id, emp.id), eq(hr_attendance.work_date, today)))
      .limit(1)
      .then((r) => r.at(0)),
    openPunch(db, co.companyId, emp.id, now, onTrip),
  ]);
  if (!open && todayRow?.clock_in_at && !todayRow.clock_out_at) {
    return c.json({ error: "punch_left_open", message: "Your earlier clock-in today has no clock-out. Send a make-up punch or ask HR to fix it, then clock in again." }, 409);
  }
  const [sites, settings] = await Promise.all([loadSites(db, co.companyId), loadAttendanceSettings(db, co.companyId)]);
  const loc = checkPunchLocation(hasGps ? lat : null, hasGps ? lng : null, sites.active);
  const at = now.toISOString();
  const markBase = {
    at,
    source: "PHONE" as const,
    lat: hasGps ? lat : null,
    lng: hasGps ? lng : null,
    accuracyM: accuracy != null ? Math.round(accuracy) : null,
    geo: loc.geo,
    siteId: loc.siteId,
    distanceM: loc.distanceM,
  };

  /* Actual clocking (HC-0125): the punch acts on the OPEN day's segments (a
     clock-out closes it, even yesterday's — the driver back after midnight) or
     on today's row (a clock-in opens the next of up to 4 segments). A row from
     before this feature reads as its single clock_in/out pair. */
  const actingRow = open ?? (action === "CLOCK_IN" ? todayRow ?? null : null);
  const curSegments = actingRow ? rowSegments(actingRow as AttendanceRow) : [];
  const decided = applyPunch(curSegments, action, { ...markBase, photoKey: null });
  if (!decided.ok) {
    if (decided.reason === "already-in") {
      return c.json({ ok: true, action, already: true, location: { geo: loc.geo, siteName: loc.siteName, distanceM: loc.distanceM }, photoSaved: false });
    }
    if (decided.reason === "no-open-punch") {
      return c.json({ error: "not_clocked_in", message: "You have not clocked in today, so there is nothing to clock out." }, 409);
    }
    return c.json({ error: "max_punches", message: `You have already clocked in and out ${MAX_PUNCH_PAIRS} times today. Ask HR if you need another.` }, 409);
  }

  /* HC-0125 punch gates: a recording punch (a new clock-in or a clock-out) is
     REFUSED when HR has a gate on and it carries no selfie / is off site. */
  const refusal = punchGateRefusal(settings, action === "CLOCK_IN" ? "stamp-in" : "stamp-out", !!photo, loc);
  if (refusal) return c.json(refusal, 422);
  if (photo && !(await pictureTypeOf(photo))) return c.json({ error: "bad_photo", message: NOT_A_PICTURE }, 400);
  let photoKey: string | null = null;
  if (photo) {
    photoKey = `hr-punch/${co.companyId}/${emp.id}/${today}-${action === "CLOCK_IN" ? "in" : "out"}-${crypto.randomUUID().slice(0, 8)}.${PHOTO_TYPES[photo.type]}`;
    await c.env.POD_BUCKET.put(photoKey, await photo.arrayBuffer(), { httpMetadata: { contentType: photo.type } });
  }
  const applied = applyPunch(curSegments, action, { ...markBase, photoKey });
  const segments = applied.ok ? applied.segments : curSegments;
  const closed = !daySummary(segments).open;

  if (actingRow) {
    await db
      .update(hr_attendance)
      .set({ status: "PRESENT", ...segmentSummaryColumns(segments), updated_at: at, updated_by: userId })
      .where(eq(hr_attendance.id, actingRow.id));
    if (action === "CLOCK_OUT" && closed) await syncDayFromPunch(db, co.companyId, actingRow.id, now);
  } else {
    try {
      const inserted = await db
        .insert(hr_attendance)
        .values({ company_id: co.companyId, employee_id: emp.id, work_date: today, status: "PRESENT", ...segmentSummaryColumns(segments), updated_by: userId })
        .returning({ id: hr_attendance.id });
      if (action === "CLOCK_OUT" && closed && inserted[0]) await syncDayFromPunch(db, co.companyId, inserted[0].id, now);
    } catch (e) {
      if ((e as { code?: string } | null)?.code !== "23505" && !String((e as Error | null)?.message ?? "").includes("duplicate key")) throw e;
    }
  }

  return c.json({
    ok: true,
    action,
    already: false,
    location: { geo: loc.geo, siteName: loc.siteName, distanceM: loc.distanceM },
    photoSaved: !!photoKey,
  });
});

attendance.get("/me/photo/:id", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  if (!emp) return c.json(NOT_LINKED, 403);
  const row = (
    await db
      .select({ in_photo_key: hr_attendance.in_photo_key, out_photo_key: hr_attendance.out_photo_key })
      .from(hr_attendance)
      .where(and(eq(hr_attendance.id, id), eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.employee_id, emp.id)))
      .limit(1)
  ).at(0);
  const key = (c.req.query("which") === "out" ? row?.out_photo_key : row?.in_photo_key) ?? null;
  if (!key) return c.json({ error: "not_found", message: "No photo for that punch." }, 404);
  const obj = await c.env.POD_BUCKET.get(key);
  if (!obj) return c.json({ error: "not_found", message: "No photo for that punch." }, 404);
  return new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType ?? "image/jpeg", "cache-control": "private, max-age=300" } });
});

attendance.get("/me/pay", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  if (!emp) return c.json({ linked: false });
  const today = todayMyt();
  const period = today.slice(0, 7);
  const own = await db
    .select()
    .from(hr_payslips)
    .where(and(eq(hr_payslips.company_id, co.companyId), eq(hr_payslips.employee_id, emp.id), inArray(hr_payslips.status, ["APPROVED", "PAID"])))
    .orderBy(desc(hr_payslips.period))
    .limit(12);
  const currentFinal = own.find((s) => s.period === period);
  const estimate = currentFinal ? null : (await computePeriod(db, co.companyId, period, today, emp.id)).at(0) ?? null;
  return c.json({
    linked: true,
    employee: { empNo: emp.emp_no, name: emp.name },
    period,
    estimate: estimate && {
      period,
      fullSalarySen: estimate.pay.fullSalarySen,
      daysWorked: estimate.pay.daysWorked,
      absentDays: estimate.pay.absentDays,
      absentDates: estimate.pay.absentDates,
      absenceDeductionSen: estimate.pay.absenceDeductionSen,
      daysAfterCycle: estimate.pay.daysAfterCycle,
      daysAfterCyclePaySen: estimate.pay.daysAfterCyclePaySen,
      shortHours: estimate.pay.shortHours,
      shortHourDeductionSen: estimate.pay.shortHourDeductionSen,
      otPaySen: estimate.pay.otPaySen,
      otDays: estimate.pay.otDays,
      commissionSen: estimate.commissionSen,
      tripAllowanceSen: estimate.tripAllowanceSen,
      tripLines: estimate.trip?.lines.map((l) => ({ label: l.label, count: l.count, amountSen: l.amountSen })) ?? [],
      allowances: estimate.allowanceLines.filter((l) => l.kind !== "BACKPAY").map((l) => ({ label: l.label, amountSen: l.amountSen })),
      grossSen: estimate.grossSen,
      statutoryEmployeeSen: estimate.statutoryEmployeeSen,
      pcbKnown: estimate.pcbStatus !== "UNKNOWN",
      statutoryAge: estimate.statutoryAge,
      advanceSen: estimate.advanceSen,
      backpaySen: estimate.backpaySen,
      penaltySen: estimate.penaltySen,
      netSen: estimate.netSen,
    },
    payslips: own.map((s) => ({ period: s.period, status: s.status, grossSen: Number(s.gross_sen), netSen: Number(s.net_sen) })),
  });
});

attendance.get("/me/payslip/:period", async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  if (!emp) return c.json(NOT_LINKED, 403);
  const row = (
    await db
      .select()
      .from(hr_payslips)
      .where(and(eq(hr_payslips.company_id, co.companyId), eq(hr_payslips.employee_id, emp.id), eq(hr_payslips.period, c.req.param("period")), inArray(hr_payslips.status, ["APPROVED", "PAID"])))
      .limit(1)
  ).at(0);
  if (!row) return c.json({ error: "not_found", message: "That payslip is not approved yet." }, 404);
  return c.json({ slip: slipOut(row as SlipRow) });
});

// ── Overtime claims (HC-0125) ────────────────────────────────────────────────
// A worker reports OT as one or more windows on a work date; a supervisor with
// hr.ot.confirm confirms or rejects. Confirmed OT is what payroll pays (a punch
// past the shift end no longer auto-grants OT). Account-based like /punch; only
// review is gated, in-handler, so a floor supervisor needs just hr.ot.confirm.
type OtRow = { id: number; work_date: string; start_min: number; end_min: number; note: string; status: string; source: string; reject_reason: string | null };
const otOut = (r: OtRow) => ({ id: r.id, workDate: r.work_date, startMin: r.start_min, endMin: r.end_min, note: r.note, status: r.status, source: r.source, rejectReason: r.reject_reason });
const canConfirmOt = (c: Ctx): boolean => {
  const u = c.get("user");
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- tests build AuthUser without permissions_set
  return hasPermission(u.permissions_set ?? u.permissions, HR_REVIEW_PERMISSION.ot);
};
const otScopeCond = (c: Ctx) => {
  const scope = scopedEmployeeIds(c.get("user").id);
  return scope ? inArray(hr_ot_claims.employee_id, [...scope]) : undefined;
};

attendance.get("/ot", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const canConfirm = canConfirmOt(c);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  const since = todayMyt(-45);
  const mine = emp
    ? (
        await db
          .select()
          .from(hr_ot_claims)
          .where(and(eq(hr_ot_claims.company_id, co.companyId), eq(hr_ot_claims.employee_id, emp.id), gte(hr_ot_claims.work_date, since)))
          .orderBy(desc(hr_ot_claims.work_date), desc(hr_ot_claims.id))
      ).map(otOut)
    : [];
  let pending: Array<ReturnType<typeof otOut> & { employeeName: string; empNo: string }> = [];
  if (canConfirm) {
    const rows = await db
      .select({ c: hr_ot_claims, name: hr_employees.name, emp_no: hr_employees.emp_no })
      .from(hr_ot_claims)
      .innerJoin(hr_employees, eq(hr_employees.id, hr_ot_claims.employee_id))
      .where(and(eq(hr_ot_claims.company_id, co.companyId), eq(hr_ot_claims.status, "PENDING"), otScopeCond(c)))
      .orderBy(asc(hr_ot_claims.work_date), asc(hr_ot_claims.id));
    pending = rows.map((r) => ({ ...otOut(r.c), employeeName: r.name, empNo: r.emp_no }));
  }
  return c.json({ canConfirm, mine, pending });
});

/* Desktop view of one payroll month (HC-0125; owner 2026-12-29: the 23rd to the
   22nd, as payroll pays it): every OT claim in it, any status. `request` opens
   the month that pays that claim. Same gate and scope as the phone's review. */
attendance.get("/ot/admin", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!canConfirmOt(c)) return c.json({ error: "forbidden", message: "You cannot review overtime." }, 403);
  const asked = c.req.query("month");
  if (asked !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(asked)) return c.json({ error: "bad_month", message: "Pick a month as YYYY-MM." }, 400);
  const db = getDb(c.env);
  const cutoffDayOf = await cutoffDayResolver(db, co.companyId);
  const claimsWhere = (...only: SQL[]) =>
    db
      .select({ c: hr_ot_claims, name: hr_employees.name, emp_no: hr_employees.emp_no, resigned_on: hr_employees.resigned_on })
      .from(hr_ot_claims)
      .innerJoin(hr_employees, eq(hr_employees.id, hr_ot_claims.employee_id))
      .where(and(eq(hr_ot_claims.company_id, co.companyId), otScopeCond(c), ...only))
      .orderBy(asc(hr_ot_claims.work_date), asc(hr_ot_claims.id));
  const paidIn = (r: { c: { work_date: string }; resigned_on: string | null }) => payMonthOf(r.c.work_date, cutoffDayOf, r.resigned_on ?? "");
  const requestId = Number(c.req.query("request"));
  const request = asked === undefined && Number.isInteger(requestId) && requestId > 0 ? (await claimsWhere(eq(hr_ot_claims.id, requestId))).at(0) : undefined;
  const month = asked ?? (request ? paidIn(request) : todayMyt().slice(0, 7));
  const { year, month: monthNo, last } = periodBounds(month);
  const cycle = variablePayWindow(year, monthNo, cutoffDayOf(month), "");
  const rows = await claimsWhere(gte(hr_ot_claims.work_date, cycle.from), lte(hr_ot_claims.work_date, last));
  const claims = rows.filter((r) => paidIn(r) === month).map((r) => ({ ...otOut(r.c), employeeName: r.name, empNo: r.emp_no, reviewedAt: r.c.reviewed_at ?? null }));
  return c.json({ month, cycle, claims });
});

attendance.post("/ot", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const userId = c.get("user").id;
  const emp = await myEmployee(db, co.companyId, userId);
  if (!emp) return c.json(NOT_LINKED, 403);
  if (!employedToday(emp)) return c.json(NOT_EMPLOYED, 403);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const workDate = typeof body.workDate === "string" ? body.workDate : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return c.json({ error: "bad_date", message: "Pick the day the overtime was on." }, 400);
  const seg = parseOtSegment(String(body.startHHMM ?? ""), String(body.endHHMM ?? ""));
  if (!seg.ok) return c.json({ error: "bad_segment", message: seg.message }, 400);
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  const confirmedAuto = (
    await db
      .select({ id: hr_ot_claims.id })
      .from(hr_ot_claims)
      .where(and(eq(hr_ot_claims.company_id, co.companyId), eq(hr_ot_claims.employee_id, emp.id), eq(hr_ot_claims.work_date, workDate), eq(hr_ot_claims.source, "AUTO"), eq(hr_ot_claims.status, "CONFIRMED")))
      .limit(1)
  ).at(0);
  if (confirmedAuto) return c.json({ error: "ot_already_confirmed", message: "Overtime for that day is already confirmed from your punch. Ask HR to adjust it." }, 409);
  const [row] = await db
    .insert(hr_ot_claims)
    .values({ company_id: co.companyId, employee_id: emp.id, work_date: workDate, start_min: seg.startMin, end_min: seg.endMin, note, status: "PENDING", source: "REPORTED", created_by: userId })
    .returning({ id: hr_ot_claims.id });
  await db
    .delete(hr_ot_claims)
    .where(and(eq(hr_ot_claims.company_id, co.companyId), eq(hr_ot_claims.employee_id, emp.id), eq(hr_ot_claims.work_date, workDate), eq(hr_ot_claims.source, "AUTO"), eq(hr_ot_claims.status, "PENDING")));
  await notifyHrRequestFiled(c.env, {
    kind: "ot", companyId: co.companyId, requestId: row.id, employeeId: emp.id, requesterId: userId, employeeName: emp.name,
    type: "overtime", dates: { from: workDate, to: workDate, times: otTimes(seg.startMin, seg.endMin), claim: false },
  });
  return c.json({ id: row.id }, 201);
});

attendance.delete("/ot/:id", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  if (!emp) return c.json(NOT_LINKED, 403);
  const done = await db
    .delete(hr_ot_claims)
    .where(and(eq(hr_ot_claims.id, id), eq(hr_ot_claims.company_id, co.companyId), eq(hr_ot_claims.employee_id, emp.id), eq(hr_ot_claims.status, "PENDING")))
    .returning({ id: hr_ot_claims.id });
  if (!done.length) return c.json({ error: "not_found", message: "That overtime is gone or already reviewed." }, 404);
  return c.json({ ok: true });
});

attendance.post("/ot/:id/review", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!canConfirmOt(c)) return c.json({ error: "forbidden", message: "You cannot confirm overtime." }, 403);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const decision = body.decision === "confirm" || body.decision === "reject" ? body.decision : null;
  if (!decision) return c.json({ error: "bad_decision", message: "Confirm or reject the overtime?" }, 400);
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  const otDb = getDb(c.env);
  const otTarget = (await otDb.select({ employee_id: hr_ot_claims.employee_id }).from(hr_ot_claims).where(and(eq(hr_ot_claims.id, id), eq(hr_ot_claims.company_id, co.companyId))).limit(1)).at(0);
  const otRefused = await reviewGate(c, otDb, co.companyId, otTarget?.employee_id);
  if (otRefused) return otRefused;
  const at = new Date().toISOString();
  const done = await otDb
    .update(hr_ot_claims)
    .set({
      status: decision === "confirm" ? "CONFIRMED" : "REJECTED",
      reject_reason: decision === "reject" ? reason || null : null,
      reviewed_by: c.get("user").id,
      reviewed_at: at,
      updated_at: at,
    })
    .where(and(eq(hr_ot_claims.id, id), eq(hr_ot_claims.company_id, co.companyId), eq(hr_ot_claims.status, "PENDING"), otScopeCond(c)))
    .returning();
  const claim = done.at(0);
  if (!claim) return c.json({ error: "not_found", message: "That overtime is gone or already reviewed." }, 404);
  await notifyHrRequestDecided(c.env, {
    kind: "ot", companyId: co.companyId, requestId: claim.id, requesterId: claim.created_by, reviewerId: c.get("user").id, approved: decision === "confirm",
    type: "overtime", dates: { from: claim.work_date, to: claim.work_date, times: otTimes(claim.start_min, claim.end_min), claim: false },
    reason: claim.reject_reason,
  });
  return c.json({ ok: true });
});

/* ── make-up punch (补卡) ──────────────────────────────────────────────────
   A worker who forgot to clock in or out files the in and out time they worked
   on a past date plus a reason; a supervisor with hr.punch.approve approves or
   rejects. An approval writes that day's attendance exactly as an HR correction
   does — status PRESENT, the stated times, MANUAL source, working hours
   re-synced. Account-based like /punch; only the review is gated, in-handler,
   so a floor supervisor needs just hr.punch.approve. */
const canApprovePunch = (c: Ctx): boolean => {
  const u = c.get("user");
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- tests build AuthUser without permissions_set
  return hasPermission(u.permissions_set ?? u.permissions, HR_REVIEW_PERMISSION.punch);
};

type PcRow = { id: number; work_date: string; req_in_min: number | null; req_out_min: number | null; reason: string; status: string; reject_reason: string | null };
const pcOut = (r: PcRow) => ({ id: r.id, workDate: r.work_date, reqInMin: r.req_in_min, reqOutMin: r.req_out_min, reason: r.reason, status: r.status, rejectReason: r.reject_reason });

attendance.get("/punch-fix", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const canApprove = canApprovePunch(c);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  const since = todayMyt(-60);
  const mine = emp
    ? (
        await db
          .select()
          .from(hr_punch_corrections)
          .where(and(eq(hr_punch_corrections.company_id, co.companyId), eq(hr_punch_corrections.employee_id, emp.id), gte(hr_punch_corrections.work_date, since)))
          .orderBy(desc(hr_punch_corrections.work_date), desc(hr_punch_corrections.id))
      ).map((r) => pcOut(r as PcRow))
    : [];
  let pending: Array<ReturnType<typeof pcOut> & { employeeName: string; empNo: string }> = [];
  if (canApprove) {
    const rows = await db
      .select({ c: hr_punch_corrections, name: hr_employees.name, emp_no: hr_employees.emp_no })
      .from(hr_punch_corrections)
      .innerJoin(hr_employees, eq(hr_employees.id, hr_punch_corrections.employee_id))
      .where(and(eq(hr_punch_corrections.company_id, co.companyId), eq(hr_punch_corrections.status, "PENDING"), scopedTo(c, hr_punch_corrections.employee_id)))
      .orderBy(asc(hr_punch_corrections.work_date), asc(hr_punch_corrections.id));
    pending = rows.map((r) => ({ ...pcOut(r.c as PcRow), employeeName: r.name, empNo: r.emp_no }));
  }
  return c.json({ canApprove, mine, pending });
});

attendance.post("/punch-fix", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const userId = c.get("user").id;
  const emp = await myEmployee(db, co.companyId, userId);
  if (!emp) return c.json(NOT_LINKED, 403);
  if (!employedToday(emp)) return c.json(NOT_EMPLOYED, 403);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const workDate = typeof body.workDate === "string" ? body.workDate : "";
  const fix = parsePunchFix(workDate, String(body.clockIn ?? ""), String(body.clockOut ?? ""), todayMyt());
  if (!fix.ok) return c.json({ error: "bad_fix", message: fix.message }, 400);
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  await db
    .delete(hr_punch_corrections)
    .where(and(eq(hr_punch_corrections.company_id, co.companyId), eq(hr_punch_corrections.employee_id, emp.id), eq(hr_punch_corrections.work_date, workDate), eq(hr_punch_corrections.status, "PENDING")));
  const [row] = await db
    .insert(hr_punch_corrections)
    .values({ company_id: co.companyId, employee_id: emp.id, work_date: workDate, req_in_min: fix.inMin, req_out_min: fix.outMin, reason, status: "PENDING", created_by: userId })
    .returning({ id: hr_punch_corrections.id });
  await notifyHrRequestFiled(c.env, {
    kind: "punch", companyId: co.companyId, requestId: row.id, employeeId: emp.id, requesterId: userId, employeeName: emp.name,
    type: "a make-up punch", dates: { from: workDate, to: workDate, times: null, claim: false },
  });
  return c.json({ id: row.id }, 201);
});

attendance.delete("/punch-fix/:id", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  if (!emp) return c.json(NOT_LINKED, 403);
  const done = await db
    .delete(hr_punch_corrections)
    .where(and(eq(hr_punch_corrections.id, id), eq(hr_punch_corrections.company_id, co.companyId), eq(hr_punch_corrections.employee_id, emp.id), eq(hr_punch_corrections.status, "PENDING")))
    .returning({ id: hr_punch_corrections.id });
  if (!done.length) return c.json({ error: "not_found", message: "That request is gone or already reviewed." }, 404);
  return c.json({ ok: true });
});

attendance.post("/punch-fix/:id/review", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!canApprovePunch(c)) return c.json({ error: "forbidden", message: "You cannot approve make-up punches." }, 403);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const decision = body.decision === "approve" || body.decision === "reject" ? body.decision : null;
  if (!decision) return c.json({ error: "bad_decision", message: "Approve or reject the make-up punch?" }, 400);
  const rejectReason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  const db = getDb(c.env);
  const pcTarget = (await db.select({ employee_id: hr_punch_corrections.employee_id }).from(hr_punch_corrections).where(and(eq(hr_punch_corrections.id, id), eq(hr_punch_corrections.company_id, co.companyId))).limit(1)).at(0);
  const pcRefused = await reviewGate(c, db, co.companyId, pcTarget?.employee_id);
  if (pcRefused) return pcRefused;
  const at = new Date().toISOString();
  const by = c.get("user").id;
  const claimed = await db
    .update(hr_punch_corrections)
    .set({
      status: decision === "approve" ? "APPROVED" : "REJECTED",
      reject_reason: decision === "reject" ? rejectReason || null : null,
      reviewed_by: by,
      reviewed_at: at,
      updated_at: at,
    })
    .where(and(eq(hr_punch_corrections.id, id), eq(hr_punch_corrections.company_id, co.companyId), eq(hr_punch_corrections.status, "PENDING")))
    .returning();
  const pc = claimed.at(0) as PcRow & { employee_id: number; created_by: number | null } | undefined;
  if (!pc) return c.json({ error: "not_found", message: "That request is gone or already reviewed." }, 404);
  if (decision === "approve") {
    const inAt = pc.req_in_min != null ? instantOnWorkDate(pc.work_date, pc.req_in_min).toISOString() : null;
    const outAt = pc.req_out_min != null ? instantOnWorkDate(pc.work_date, pc.req_out_min).toISOString() : null;
    const existing = (
      await db
        .select({ id: hr_attendance.id })
        .from(hr_attendance)
        .where(and(eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.employee_id, pc.employee_id), eq(hr_attendance.work_date, pc.work_date)))
        .limit(1)
    ).at(0);
    const values = {
      status: "PRESENT",
      clock_in_at: inAt,
      clock_out_at: outAt,
      in_source: inAt ? "MANUAL" : null,
      out_source: outAt ? "MANUAL" : null,
      notes: pc.reason || null,
      updated_at: at,
      updated_by: by,
    };
    const attendanceId = existing
      ? (await db.update(hr_attendance).set(values).where(eq(hr_attendance.id, existing.id)).returning({ id: hr_attendance.id }))[0].id
      : (await db.insert(hr_attendance).values({ ...values, company_id: co.companyId, employee_id: pc.employee_id, work_date: pc.work_date }).returning({ id: hr_attendance.id }))[0].id;
    if (inAt && outAt) await syncDayFromPunch(db, co.companyId, attendanceId, new Date());
  }
  await notifyHrRequestDecided(c.env, {
    kind: "punch", companyId: co.companyId, requestId: pc.id, requesterId: pc.created_by, reviewerId: by, approved: decision === "approve",
    type: "make-up punch", dates: { from: pc.work_date, to: pc.work_date, times: null, claim: false }, reason: pc.reject_reason,
  });
  return c.json({ ok: true });
});

/* Self-service leave. A worker files one choice from the leave picker (a leave
   type, a half day of one, or a medical / dental claim), the dates, a reason and
   any attachments; a supervisor with hr.leave.approve approves or rejects.
   A full-day approval stamps each day onto hr_attendance with that leave type; a
   half-day approval marks the day beside its punches; a claim approval sets the
   payroll month that pays it. Account-based like /punch; only the review is
   gated, in-handler. Owner decisions 2026-12-17. */
const canApproveLeave = (c: Ctx): boolean => {
  const u = c.get("user");
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- tests build AuthUser without permissions_set
  return hasPermission(u.permissions_set ?? u.permissions, HR_REVIEW_PERMISSION.leave);
};

type LrRow = {
  id: number;
  employee_id: number;
  leave_status: string;
  half: string | null;
  start_date: string;
  end_date: string;
  reason: string;
  status: string;
  reject_reason: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  attachments: unknown;
  claim_amount_sen: number | null;
  payroll_period: string | null;
};
const lrOut = (r: LrRow) => ({
  id: r.id,
  leaveStatus: r.leave_status,
  half: r.half,
  option: leaveOptionValue(r.leave_status, r.half),
  startDate: r.start_date,
  endDate: r.end_date,
  reason: r.reason,
  status: r.status,
  rejectReason: r.reject_reason,
  reviewedByName: r.reviewed_by_name,
  reviewedAt: r.reviewed_at,
  attachments: normalizeLeaveAttachments(r.attachments).map((a) => ({ name: a.name, type: a.type })),
  claimAmountSen: r.claim_amount_sen == null ? null : Number(r.claim_amount_sen),
  payrollPeriod: r.payroll_period,
});

attendance.get("/leave", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const canApprove = canApproveLeave(c);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  const since = todayMyt(-120);
  const mine = emp
    ? (
        await db
          .select()
          .from(hr_leave_requests)
          .where(and(eq(hr_leave_requests.company_id, co.companyId), eq(hr_leave_requests.employee_id, emp.id), gte(hr_leave_requests.start_date, since)))
          .orderBy(desc(hr_leave_requests.start_date), desc(hr_leave_requests.id))
      ).map((r) => lrOut(r as LrRow))
    : [];
  let pending: Array<ReturnType<typeof lrOut> & { employeeName: string; empNo: string }> = [];
  if (canApprove) {
    const rows = await db
      .select({ c: hr_leave_requests, name: hr_employees.name, emp_no: hr_employees.emp_no })
      .from(hr_leave_requests)
      .innerJoin(hr_employees, eq(hr_employees.id, hr_leave_requests.employee_id))
      .where(and(eq(hr_leave_requests.company_id, co.companyId), eq(hr_leave_requests.status, "PENDING"), scopedTo(c, hr_leave_requests.employee_id)))
      .orderBy(asc(hr_leave_requests.start_date), asc(hr_leave_requests.id));
    pending = rows.map((r) => ({ ...lrOut(r.c as LrRow), employeeName: r.name, empNo: r.emp_no }));
  }
  let teamHistory: Array<ReturnType<typeof lrOut> & { employeeName: string; empNo: string }> = [];
  if (canApprove) {
    const rows = await db
      .select({ c: hr_leave_requests, name: hr_employees.name, emp_no: hr_employees.emp_no })
      .from(hr_leave_requests)
      .innerJoin(hr_employees, eq(hr_employees.id, hr_leave_requests.employee_id))
      .where(and(eq(hr_leave_requests.company_id, co.companyId), inArray(hr_leave_requests.status, ["APPROVED", "REJECTED"]), gte(hr_leave_requests.start_date, since), scopedTo(c, hr_leave_requests.employee_id)))
      .orderBy(desc(hr_leave_requests.reviewed_at), desc(hr_leave_requests.id))
      .limit(200);
    teamHistory = rows.map((r) => ({ ...lrOut(r.c as LrRow), employeeName: r.name, empNo: r.emp_no }));
  }
  const picker = await loadLeaveOptions(c.env, Date.now(), fetch);
  const settings = canApprove ? { source: picker.source, failure: picker.failure, fetchedAt: picker.fetchedAt, notices: picker.notices } : null;
  return c.json({ types: picker.options, settings, canApprove, mine, pending, teamHistory });
});

attendance.post("/leave", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = getDb(c.env);
  const userId = c.get("user").id;
  const emp = await myEmployee(db, co.companyId, userId);
  if (!emp) return c.json(NOT_LINKED, 403);
  if (!employedToday(emp)) return c.json(NOT_EMPLOYED, 403);
  const multipart = (c.req.header("content-type") ?? "").includes("multipart/form-data");
  const body = (multipart ? await c.req.parseBody({ all: true }).catch(() => ({})) : await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const rawAmount = typeof body.amountSen === "number" ? body.amountSen : text(body.amountSen).trim() === "" ? null : Number(text(body.amountSen));
  const parsed = parseLeaveRequest((await loadLeaveOptions(c.env, Date.now(), fetch)).options, text(body.leaveType), text(body.startDate), text(body.endDate), rawAmount);
  if (!parsed.ok) return c.json({ error: "bad_leave", message: parsed.message }, 400);
  const files = (Array.isArray(body.files) ? body.files : [body.files]).filter((f): f is File => f instanceof File && f.size > 0);
  const refused = leaveFilesRefusal(parsed.option, files);
  if (refused) return c.json({ error: "bad_attachment", message: refused }, 400);
  const reason = text(body.reason).trim().slice(0, 500);
  const attachments: LeaveAttachment[] = [];
  for (const f of files) {
    const key = `hr-leave/${co.companyId}/${emp.id}/${crypto.randomUUID()}.${LEAVE_FILE_TYPES[f.type]}`;
    await c.env.POD_BUCKET.put(key, await f.arrayBuffer(), { httpMetadata: { contentType: f.type } });
    attachments.push({ key, name: f.name.slice(0, 120) || "file", type: f.type, size: f.size });
  }
  const [row] = await db
    .insert(hr_leave_requests)
    .values({
      company_id: co.companyId,
      employee_id: emp.id,
      leave_status: parsed.leaveStatus,
      half: parsed.half,
      start_date: parsed.days[0],
      end_date: parsed.days[parsed.days.length - 1],
      reason,
      attachments,
      claim_amount_sen: parsed.claimAmountSen,
      status: "PENDING",
      created_by: userId,
    })
    .returning({ id: hr_leave_requests.id });
  await notifyHrRequestFiled(c.env, {
    kind: "leave", companyId: co.companyId, requestId: row.id, employeeId: emp.id, requesterId: userId, employeeName: emp.name,
    type: parsed.option.label,
    dates: { from: parsed.days[0], to: parsed.days[parsed.days.length - 1], times: null, claim: parsed.option.claim },
  });
  return c.json({ id: row.id }, 201);
});

attendance.get("/leave/:id/attachment/:n", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param("id"));
  const n = Number(c.req.param("n"));
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(n) || n < 0) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const row = (
    await db
      .select({ employee_id: hr_leave_requests.employee_id, attachments: hr_leave_requests.attachments })
      .from(hr_leave_requests)
      .where(and(eq(hr_leave_requests.id, id), eq(hr_leave_requests.company_id, co.companyId)))
      .limit(1)
  ).at(0);
  const missing = () => c.json({ error: "not_found", message: "That attachment is not there." }, 404);
  if (!row) return missing();
  const own = await myEmployee(db, co.companyId, c.get("user").id);
  const scope = scopedEmployeeIds(c.get("user").id);
  const mayReview = canApproveLeave(c) && (!scope || scope.has(row.employee_id));
  if (own?.id !== row.employee_id && !mayReview) return missing();
  const file = normalizeLeaveAttachments(row.attachments).at(n);
  const obj = file ? await c.env.POD_BUCKET.get(file.key) : null;
  if (!file || !obj) return missing();
  return new Response(obj.body, { headers: { "content-type": file.type, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" } });
});

attendance.delete("/leave/:id", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const db = getDb(c.env);
  const emp = await myEmployee(db, co.companyId, c.get("user").id);
  if (!emp) return c.json(NOT_LINKED, 403);
  const done = await db
    .delete(hr_leave_requests)
    .where(and(eq(hr_leave_requests.id, id), eq(hr_leave_requests.company_id, co.companyId), eq(hr_leave_requests.employee_id, emp.id), eq(hr_leave_requests.status, "PENDING")))
    .returning({ id: hr_leave_requests.id, attachments: hr_leave_requests.attachments });
  if (!done.length) return c.json({ error: "not_found", message: "That request is gone or already reviewed." }, 404);
  for (const a of normalizeLeaveAttachments(done[0].attachments)) await c.env.POD_BUCKET.delete(a.key);
  return c.json({ ok: true });
});

attendance.post("/leave/:id/review", async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!canApproveLeave(c)) return c.json({ error: "forbidden", message: "You cannot approve leave." }, 403);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "bad_id" }, 400);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const decision = body.decision === "approve" || body.decision === "reject" ? body.decision : null;
  if (!decision) return c.json({ error: "bad_decision", message: "Approve or reject the leave?" }, 400);
  const rejectReason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  const db = getDb(c.env);
  const lrTarget = (
    await db
      .select({ employee_id: hr_leave_requests.employee_id, leave_status: hr_leave_requests.leave_status })
      .from(hr_leave_requests)
      .where(and(eq(hr_leave_requests.id, id), eq(hr_leave_requests.company_id, co.companyId)))
      .limit(1)
  ).at(0);
  const lrRefused = await reviewGate(c, db, co.companyId, lrTarget?.employee_id);
  if (lrRefused) return lrRefused;
  const at = new Date().toISOString();
  const by = c.get("user").id;
  const byName = (c.get("user").name ?? "").trim().slice(0, 120) || null;
  let payrollPeriod: string | null = null;
  if (decision === "approve" && lrTarget && isClaimKind(lrTarget.leave_status)) {
    const today = todayMyt();
    const closed = await db
      .select({ period: hr_payslips.period })
      .from(hr_payslips)
      .where(and(eq(hr_payslips.company_id, co.companyId), eq(hr_payslips.employee_id, lrTarget.employee_id), gte(hr_payslips.period, today.slice(0, 7)), inArray(hr_payslips.status, ["APPROVED", "PAID"])));
    const claimant = (
      await db
        .select({ join_date: hr_employees.join_date, resigned_on: hr_employees.resigned_on })
        .from(hr_employees)
        .where(and(eq(hr_employees.id, lrTarget.employee_id), eq(hr_employees.company_id, co.companyId)))
        .limit(1)
    ).at(0);
    const first = firstPayrollPeriod({ joinDate: claimant?.join_date ?? "", resignedOn: claimant?.resigned_on ?? "" }, await cutoffDayResolver(db, co.companyId));
    payrollPeriod = claimPayrollPeriod(today, new Set(closed.map((p) => p.period)), first);
  }
  const claimed = await db
    .update(hr_leave_requests)
    .set({ status: decision === "approve" ? "APPROVED" : "REJECTED", reject_reason: decision === "reject" ? rejectReason || null : null, reviewed_by: by, reviewed_by_name: byName, reviewed_at: at, updated_at: at, payroll_period: payrollPeriod })
    .where(and(eq(hr_leave_requests.id, id), eq(hr_leave_requests.company_id, co.companyId), eq(hr_leave_requests.status, "PENDING")))
    .returning();
  const lr = claimed.at(0) as (LrRow & { created_by: number | null }) | undefined;
  if (!lr) return c.json({ error: "not_found", message: "That request is gone or already reviewed." }, 404);
  await notifyHrRequestDecided(c.env, {
    kind: "leave", companyId: co.companyId, requestId: lr.id, requesterId: lr.created_by, reviewerId: by, approved: decision === "approve",
    type: leaveOptionLabel(lr.leave_status, lr.half),
    dates: { from: lr.start_date, to: lr.end_date, times: null, claim: isClaimKind(lr.leave_status) },
    reason: lr.reject_reason,
  });
  if (decision !== "approve" || isClaimKind(lr.leave_status)) return c.json({ ok: true, payrollPeriod });
  const dayRow = async (d: string) =>
    (
      await db
        .select({ id: hr_attendance.id })
        .from(hr_attendance)
        .where(and(eq(hr_attendance.company_id, co.companyId), eq(hr_attendance.employee_id, lr.employee_id), eq(hr_attendance.work_date, d)))
        .limit(1)
    ).at(0);
  if (lr.half) {
    const existing = await dayRow(lr.start_date);
    const mark = { half_leave_status: lr.leave_status, half_leave_period: lr.half, updated_at: at, updated_by: by };
    const attId = existing
      ? (await db.update(hr_attendance).set(mark).where(and(eq(hr_attendance.id, existing.id), eq(hr_attendance.company_id, co.companyId))).returning({ id: hr_attendance.id }))[0].id
      : (await db.insert(hr_attendance).values({ ...mark, status: "HALF_DAY", company_id: co.companyId, employee_id: lr.employee_id, work_date: lr.start_date }).returning({ id: hr_attendance.id }))[0].id;
    await syncDayFromPunch(db, co.companyId, attId, new Date());
    return c.json({ ok: true, payrollPeriod });
  }
  const parsed = parseLeaveRequest(LEAVE_OPTIONS, lr.leave_status, lr.start_date, lr.end_date, null);
  for (const d of parsed.ok ? parsed.days : []) {
    const existing = await dayRow(d);
    const values = { status: lr.leave_status, half_leave_status: null, half_leave_period: null, clock_in_at: null, clock_out_at: null, in_source: null, out_source: null, updated_at: at, updated_by: by };
    const attId = existing
      ? (await db.update(hr_attendance).set(values).where(and(eq(hr_attendance.id, existing.id), eq(hr_attendance.company_id, co.companyId))).returning({ id: hr_attendance.id }))[0].id
      : (await db.insert(hr_attendance).values({ ...values, company_id: co.companyId, employee_id: lr.employee_id, work_date: d }).returning({ id: hr_attendance.id }))[0].id;
    await db.delete(hr_working_hours).where(and(eq(hr_working_hours.attendance_id, attId), eq(hr_working_hours.source, "AUTO")));
    await applyDayDock(db, co.companyId, lr.employee_id, d, 0, "");
  }
  return c.json({ ok: true, payrollPeriod });
});
