/* Loads a month and builds every payslip of it (HC-0125 phase 4): Hookka's
 * POST /api/payslips pipeline over Century's tables. Used by Generate (which
 * stores the result), by the projected view of a month with no slips, and
 * by the phone's My pay estimate. */
import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import {
  departments,
  hr_advances,
  hr_allowances,
  hr_employee_salary_history,
  hr_employees,
  hr_attendance,
  hr_leave_requests,
  hr_ot_claims,
  hr_payslips,
  hr_penalties,
  hr_penalty_lines,
  hr_public_holidays,
  hr_working_hours,
} from "../../db/schema";
import { absenceCutoffYmd, variablePayWindow } from "../../scm/shared/hr-payroll";
import { advanceInstallmentForMonth } from "../../scm/shared/hr-advance-installment";
import { PAID_LEAVE_STATUSES, computeAttendanceDay, isPaidLeaveStatus, minutesFromWorkDate, type AttendanceStatus } from "../../scm/shared/hr-attendance";
import { isClaimKind, leaveOptionLabel } from "./hr-leave";
import type { PcbCategory } from "../../scm/shared/hr-pcb";
import { payRulesResolver } from "./hr-attendance-store";
import { dockedHours } from "./hr-labor-store";
import { shiftRulesResolver } from "./hr-shift-store";
import { attendanceAllowance, attendanceDayFraction, type AttendanceAllowanceDay } from "./hr-attendance-allowance";
import { advancePayrollMonth, buildPayslip, claimsSen, firstPayrollPeriod, onPayroll, taxYearSoFar, type AllowanceKind, type AllowanceLine, type PayslipFigures } from "./hr-payslip";
import { loadTripMonth } from "./hr-trip-store";
import { todayMyt } from "../../scm/lib/my-time";

type Db = ReturnType<typeof getDb>;

export function periodBounds(period: string): { first: string; last: string; year: number; month: number } {
  const [year, month] = period.split("-").map(Number);
  return { first: `${period}-01`, last: `${period}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0")}`, year, month };
}

/** Months of a company that are approved or paid: their payroll is locked. */
export async function lockedPeriods(db: Db, companyId: number): Promise<Set<string>> {
  const rows = await db.selectDistinct({ period: hr_payslips.period }).from(hr_payslips).where(and(eq(hr_payslips.company_id, companyId), ne(hr_payslips.status, "DRAFT")));
  return new Set(rows.map((r) => r.period));
}

/** The day each payroll month's pay cycle ends on, from the company's pay rules. */
export async function cutoffDayResolver(db: Db, companyId: number): Promise<(period: string) => number> {
  const rulesOn = await payRulesResolver(db, companyId);
  return (p) => rulesOn(periodBounds(p).last).variablePayCutoffDay;
}

export async function computePeriod(db: Db, companyId: number, period: string, today: string, onlyEmployeeId: number | null = null): Promise<PayslipFigures[]> {
  const { last, year, month } = periodBounds(period);
  const from = periodBounds(month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`).first;
  const empWhere = onlyEmployeeId != null ? and(eq(hr_employees.company_id, companyId), eq(hr_employees.id, onlyEmployeeId)) : eq(hr_employees.company_id, companyId);
  const [employees, holidays, hours, docks, advances, penalties, ytd, rulesOn, allowances, paidLeave, trip, attendance, otClaims, leaveClaims] = await Promise.all([
    db
      .select({ e: hr_employees, department: departments.name })
      .from(hr_employees)
      .leftJoin(departments, eq(departments.id, hr_employees.department_id))
      .where(empWhere)
      .orderBy(asc(hr_employees.emp_no)),
    db
      .select({ d: hr_public_holidays.holiday_date })
      .from(hr_public_holidays)
      .where(and(eq(hr_public_holidays.company_id, companyId), gte(hr_public_holidays.holiday_date, `${year - 1}-12-01`), lte(hr_public_holidays.holiday_date, `${year}-12-31`))),
    db
      .select({ employee_id: hr_working_hours.employee_id, date: hr_working_hours.work_date, hours: hr_working_hours.hours })
      .from(hr_working_hours)
      .where(and(eq(hr_working_hours.company_id, companyId), gte(hr_working_hours.work_date, from), lte(hr_working_hours.work_date, last))),
    dockedHours(db, companyId, from, last),
    db
      .select({ employee_id: hr_advances.employee_id, date: hr_advances.advance_date, amount: hr_advances.amount_sen, installment: hr_advances.installment_sen })
      .from(hr_advances)
      .where(and(eq(hr_advances.company_id, companyId), lte(hr_advances.advance_date, last))),
    db
      .select({ employee_id: hr_penalty_lines.employee_id, amount: sql<string>`SUM(${hr_penalty_lines.amount_sen})` })
      .from(hr_penalty_lines)
      .innerJoin(hr_penalties, eq(hr_penalties.id, hr_penalty_lines.penalty_id))
      .where(and(eq(hr_penalty_lines.company_id, companyId), eq(hr_penalty_lines.payroll_period, period), inArray(hr_penalties.status, ["APPROVED", "POSTED"])))
      .groupBy(hr_penalty_lines.employee_id),
    db
      .select({
        employee_id: hr_payslips.employee_id,
        period: hr_payslips.period,
        status: hr_payslips.status,
        gross: hr_payslips.gross_sen,
        epf: hr_payslips.epf_employee_sen,
        pcb: hr_payslips.pcb_sen,
        pcb_status: hr_payslips.pcb_status,
        detail: hr_payslips.detail,
      })
      .from(hr_payslips)
      .where(and(eq(hr_payslips.company_id, companyId), gte(hr_payslips.period, `${year}-01`), lt(hr_payslips.period, period))),
    payRulesResolver(db, companyId),
    db
      .select({ employee_id: hr_allowances.employee_id, kind: hr_allowances.kind, amount: hr_allowances.amount_sen, note: hr_allowances.note })
      .from(hr_allowances)
      .where(
        and(
          eq(hr_allowances.company_id, companyId),
          lte(hr_allowances.from_period, period),
          or(isNull(hr_allowances.until_period), gte(hr_allowances.until_period, period)),
        ),
      )
      .orderBy(asc(hr_allowances.id)),
    db
      .select({ employee_id: hr_attendance.employee_id, date: hr_attendance.work_date })
      .from(hr_attendance)
      .where(
        and(
          eq(hr_attendance.company_id, companyId),
          inArray(hr_attendance.status, [...PAID_LEAVE_STATUSES]),
          gte(hr_attendance.work_date, from),
          lte(hr_attendance.work_date, last),
        ),
      ),
    loadTripMonth(db, companyId, period, today),
    db
      .select({
        employee_id: hr_attendance.employee_id,
        date: hr_attendance.work_date,
        status: hr_attendance.status,
        half_leave_status: hr_attendance.half_leave_status,
        clock_in_at: hr_attendance.clock_in_at,
        clock_out_at: hr_attendance.clock_out_at,
      })
      .from(hr_attendance)
      .where(and(eq(hr_attendance.company_id, companyId), gte(hr_attendance.work_date, from), lte(hr_attendance.work_date, last))),
    /* Confirmed overtime claims for the month (HC-0125): weekday OT pay is the
       sum of these, not the punch surplus. Pending / rejected claims pay nothing. */
    db
      .select({ employee_id: hr_ot_claims.employee_id, date: hr_ot_claims.work_date, start_min: hr_ot_claims.start_min, end_min: hr_ot_claims.end_min })
      .from(hr_ot_claims)
      .where(and(eq(hr_ot_claims.company_id, companyId), eq(hr_ot_claims.status, "CONFIRMED"), gte(hr_ot_claims.work_date, from), lte(hr_ot_claims.work_date, last))),
    db
      .select({ employee_id: hr_leave_requests.employee_id, kind: hr_leave_requests.leave_status, amount: hr_leave_requests.claim_amount_sen, date: hr_leave_requests.start_date })
      .from(hr_leave_requests)
      .where(and(eq(hr_leave_requests.company_id, companyId), eq(hr_leave_requests.status, "APPROVED"), eq(hr_leave_requests.payroll_period, period)))
      .orderBy(asc(hr_leave_requests.id)),
  ]);
  const ids = employees.map((r) => r.e.id);
  const history = ids.length
    ? await db
        .select({ employee_id: hr_employee_salary_history.employee_id, effective_from: hr_employee_salary_history.effective_from, salary: hr_employee_salary_history.basic_salary_sen })
        .from(hr_employee_salary_history)
        .where(and(eq(hr_employee_salary_history.company_id, companyId), inArray(hr_employee_salary_history.employee_id, ids)))
    : [];
  const holidaySet = new Set(holidays.map((h) => h.d));
  const through = absenceCutoffYmd(today, rulesOn(today).absenceGraceWorkingDays, holidaySet);
  const cutoffDayOf = (p: string) => rulesOn(periodBounds(p).last).variablePayCutoffDay;
  const cutoffDay = cutoffDayOf(period);
  const cycle = variablePayWindow(year, month, cutoffDay, "");
  const inWindow = (w: { from: string; to: string }, ymd: string) => ymd >= w.from && ymd <= w.to;
  const by = <T extends { employee_id: number }>(rows: T[]) => {
    const m = new Map<number, T[]>();
    for (const r of rows) m.set(r.employee_id, [...(m.get(r.employee_id) ?? []), r]);
    return m;
  };
  const hoursBy = by(hours);
  const advBy = by(advances);
  const allowBy = by(allowances);
  const leaveBy = by(paidLeave);
  const histBy = by(history);
  const attBy = by(attendance);
  const otClaimsBy = by(otClaims);
  const claimsBy = by(leaveClaims.filter((r) => isClaimKind(r.kind) && Number(r.amount) > 0));
  /* Confirmed OT hours per date for one employee (HC-0125) — the weekday OT that
     payroll pays. Empty when nobody reported OT, so a late punch pays no OT. */
  const confirmedOtHoursFor = (empId: number): Map<string, number> => {
    const m = new Map<string, number>();
    for (const r of otClaimsBy.get(empId) ?? []) m.set(r.date, (m.get(r.date) ?? 0) + (r.end_min - r.start_min) / 60);
    return m;
  };
  const shiftFor = await shiftRulesResolver(db, companyId, from, last);
  const allowanceDaysFor = (empId: number, w: { from: string; to: string }): AttendanceAllowanceDay[] =>
    (attBy.get(empId) ?? []).filter((r) => inWindow(w, r.date)).map((r) => {
      const status = r.status as AttendanceStatus;
      let isLate = false;
      if (r.clock_in_at) {
        const rules = shiftFor.rulesFor(r.date, empId);
        const inMin = minutesFromWorkDate(r.date, new Date(r.clock_in_at));
        const outMin = r.clock_out_at ? minutesFromWorkDate(r.date, new Date(r.clock_out_at)) : inMin;
        isLate = computeAttendanceDay(inMin, outMin, rules).isLate;
      }
      return { status, isLate, fraction: attendanceDayFraction(status, r.half_leave_status != null), unpaidHalfDay: r.half_leave_status === "UNPAID_LEAVE" };
    });
  const dockBy = by(docks);
  const penBy = new Map(penalties.map((p) => [p.employee_id, Number(p.amount)]));
  const ytdBy = by(ytd);
  const taxYearOf = (e: (typeof employees)[number]["e"]) =>
    taxYearSoFar(
      period,
      firstPayrollPeriod({ joinDate: e.join_date ?? "", resignedOn: e.resigned_on ?? "" }, cutoffDayOf),
      e.tax_ytd_through === null
        ? null
        : { through: e.tax_ytd_through, remunerationSen: Number(e.tax_ytd_wages_sen), epfSen: Number(e.tax_ytd_epf_sen), pcbSen: Number(e.tax_ytd_pcb_sen), otherReliefSen: Number(e.tax_ytd_relief_sen) },
      (ytdBy.get(e.id) ?? []).map((s) => ({
        period: s.period,
        status: s.status,
        remunerationSen: Number(s.gross) - claimsSen((s.detail as { allowances?: AllowanceLine[] }).allowances ?? []),
        epfSen: Number(s.epf),
        pcbSen: Number(s.pcb),
        pcbStatus: s.pcb_status,
      })),
    );

  return employees
    .map((r) => ({ ...r, dates: { joinDate: r.e.join_date ?? "", resignedOn: r.e.resigned_on ?? "" }, window: variablePayWindow(year, month, cutoffDay, r.e.resigned_on ?? "") }))
    .filter(({ e, dates, window }) => onPayroll(dates, e.status, period, window))
    .map(({ e, department, dates, window }) => {
      return buildPayslip({
        employee: {
          id: e.id,
          empNo: e.emp_no,
          name: e.name,
          departmentName: department,
          payMode: e.pay_mode as "MONTHLY" | "DAILY",
          basicSalarySen: Number(e.basic_salary_sen),
          dailyRateSen: Number(e.daily_rate_sen),
          workingDaysPerMonth: e.working_days_per_month,
          workingHoursPerDay: Number(e.working_hours_per_day),
          otMultiplier: Number(e.ot_multiplier),
          ...dates,
          icNumber: e.ic_number ?? "",
          paymentMethod: e.payment_method as "TRANSFER" | "CASH",
          bankName: e.bank_name ?? "",
          bankAccount: e.bank_account ?? "",
          epf: e.epf_enabled,
          socso: e.socso_enabled,
          eis: e.eis_enabled,
          pcb: e.pcb_enabled,
          taxResidency: e.tax_residency as "RESIDENT" | "NON_RESIDENT" | null,
          taxCategory: e.tax_category as PcbCategory | null,
          taxChildReliefSen: e.tax_child_relief_sen == null ? null : Number(e.tax_child_relief_sen),
        },
        period,
        salaryHistory: (histBy.get(e.id) ?? []).map((h) => ({ effectiveFrom: h.effective_from, basicSalarySen: Number(h.salary) })),
        days: (hoursBy.get(e.id) ?? []).map((h) => ({ date: h.date, hours: Number(h.hours) })),
        holidays: holidaySet,
        cycle,
        window,
        absenceThrough: through,
        shortHours: (dockBy.get(e.id) ?? []).filter((d) => inWindow(window, d.date)).reduce((s, d) => s + Number(d.hours), 0),
        rulesOn,
        advances: (advBy.get(e.id) ?? [])
          .map((a) => ({ date: a.date, amountSen: advanceInstallmentForMonth(advancePayrollMonth(a.date, dates, cutoffDayOf), a.installment == null ? null : Number(a.installment), Number(a.amount), period) }))
          .filter((a) => a.amountSen > 0),
        penaltySen: penBy.get(e.id) ?? 0,
        paidLeave: new Set((leaveBy.get(e.id) ?? []).map((l) => l.date)),
        halfPaidLeave: new Set((attBy.get(e.id) ?? []).filter((r) => isPaidLeaveStatus(r.half_leave_status)).map((r) => r.date)),
        claims: (claimsBy.get(e.id) ?? []).map((r) => ({ label: leaveOptionLabel(r.kind, null), amountSen: Number(r.amount), note: `Receipt dated ${r.date}` })),
        trip: trip.pay.get(e.id) ?? null,
        allowances: (allowBy.get(e.id) ?? []).map((a) => {
          if (a.kind === "ATTENDANCE") {
            const r = attendanceAllowance(Number(a.amount), allowanceDaysFor(e.id, window));
            return { kind: "ATTENDANCE" as AllowanceKind, amountSen: r.amountSen, note: a.note ? `${a.note} — ${r.note}` : r.note };
          }
          return { kind: a.kind as AllowanceKind, amountSen: Number(a.amount), note: a.note };
        }),
        ytd: taxYearOf(e),
        confirmedOtHoursByDate: confirmedOtHoursFor(e.id),
      });
    });
}

/** The stored row for a computed slip. */
export function payslipRow(companyId: number, period: string, s: PayslipFigures, by: number | null) {
  const p = s.pay;
  return {
    company_id: companyId,
    employee_id: s.employeeId,
    period,
    status: "DRAFT",
    emp_no: s.empNo,
    employee_name: s.employeeName,
    department_name: s.departmentName,
    pay_mode: s.payMode,
    full_salary_sen: p.fullSalarySen,
    day_rate_sen: p.dayRateSen,
    hour_rate_sen: p.hourRateSen,
    days_worked: p.daysWorked,
    absent_days: p.absentDays,
    absence_deduction_sen: p.absenceDeductionSen,
    short_hours: String(p.shortHours),
    short_hour_deduction_sen: p.shortHourDeductionSen,
    basic_earned_sen: p.basicEarnedSen,
    ot_weekday_hours: String(p.otWeekdayHours),
    ot_sunday_hours: String(p.otSundayHours),
    ot_holiday_hours: String(p.otHolidayHours),
    ot_weekday_pay_sen: p.otWeekdayPaySen,
    ot_sunday_pay_sen: p.otSundayPaySen,
    ot_holiday_pay_sen: p.otHolidayPaySen,
    ot_pay_sen: p.otPaySen,
    allowances_sen: s.allowancesSen,
    commission_sen: s.commissionSen,
    trip_allowance_sen: s.tripAllowanceSen,
    backpay_sen: s.backpaySen,
    gross_sen: s.grossSen,
    epf_employee_sen: s.statutory.epfEmployeeSen,
    epf_employer_sen: s.statutory.epfEmployerSen,
    socso_employee_sen: s.statutory.socsoEmployeeSen,
    socso_employer_sen: s.statutory.socsoEmployerSen,
    skbbk_employee_sen: s.statutory.skbbkEmployeeSen,
    eis_employee_sen: s.statutory.eisEmployeeSen,
    eis_employer_sen: s.statutory.eisEmployerSen,
    pcb_sen: s.pcbSen,
    pcb_status: s.pcbStatus,
    statutory_employee_sen: s.statutoryEmployeeSen,
    advance_sen: s.advanceSen,
    penalty_sen: s.penaltySen,
    net_sen: s.netSen,
    payment_method: s.paymentMethod,
    bank_name: s.bankName,
    bank_account: s.bankAccount,
    detail: {
      payPeriod: s.payPeriod,
      absentDates: p.absentDates,
      daysAfterCycle: p.daysAfterCycle,
      daysAfterCyclePaySen: p.daysAfterCyclePaySen,
      paidLeaveDates: p.paidLeaveDates,
      halfAbsentDates: p.halfAbsentDates,
      otDays: p.otDays,
      advanceDates: s.advanceDates,
      pcbNote: s.pcbNote,
      statutoryAge: s.statutoryAge,
      allowances: s.allowanceLines,
      trip: s.trip ? { commission: s.trip.commission, lines: s.trip.lines } : null,
    },
    created_by: by,
  };
}

/** Works a draft slip out again after a figure behind it changed. An approved slip is left alone. */
export async function refreshDraftSlip(db: Db, companyId: number, employeeId: number, period: string): Promise<void> {
  const draft = and(eq(hr_payslips.company_id, companyId), eq(hr_payslips.employee_id, employeeId), eq(hr_payslips.period, period), eq(hr_payslips.status, "DRAFT"));
  if (!(await db.select({ id: hr_payslips.id }).from(hr_payslips).where(draft).limit(1)).length) return;
  const slip = (await computePeriod(db, companyId, period, todayMyt(), employeeId)).at(0);
  if (!slip) return;
  const { created_by: _keep, ...figures } = payslipRow(companyId, period, slip, null);
  await db.update(hr_payslips).set({ ...figures, updated_at: new Date().toISOString() }).where(draft);
}
