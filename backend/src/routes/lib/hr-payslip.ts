/* One payslip from one employee's month (HC-0125 phase 4), pure: the
 * pipeline of Hookka's POST /api/payslips for a single worker, minus the
 * production pieces (efficiency allowance). Tested without a database.
 * Phase 5 adds the trip month's commission and trip allowances, the monthly
 * allowances and the backpay deduction.
 * Statutory wages (owner 2026-12-29, as the outside payroll system): the whole
 * gross less reimbursed claims; EPF also leaves overtime out. */
import { computeMonthlyPay, daysInclusive, effectiveSalaryBetween, statutoryAgeOf, statutoryFor, variablePayWindow, type MonthlyPay, type PayWindow, type StatutoryAge } from "../../scm/shared/hr-payroll";
import { resolvePcb, type PcbCategory, type PcbStatus } from "../../scm/shared/hr-pcb";
import type { PayRulesConfig } from "../../scm/shared/hr-pay-rules";
import type { TripPay } from "../../scm/shared/hr-trip-pay";
import { periodsPaying } from "./hr-late-days";

export const ALLOWANCE_KINDS = ["LEADERSHIP", "TRANSPORT", "OVERNIGHT", "KPI", "ATTENDANCE", "OTHER", "BACKPAY"] as const;
export type AllowanceKind = (typeof ALLOWANCE_KINDS)[number];
export const ALLOWANCE_LABEL: Record<AllowanceKind, string> = {
  LEADERSHIP: "Leadership allowance",
  TRANSPORT: "Transport allowance",
  OVERNIGHT: "Overnight allowance",
  KPI: "KPI allowance",
  ATTENDANCE: "Attendance allowance",
  OTHER: "Allowance",
  BACKPAY: "Backpay (company advance)",
};
export type AllowanceLine = { kind: AllowanceKind | "CLAIM"; label: string; amountSen: number; note: string | null };

export type PayslipEmployee = {
  id: number;
  empNo: string;
  name: string;
  departmentName: string | null;
  payMode: "MONTHLY" | "DAILY";
  basicSalarySen: number;
  dailyRateSen: number;
  workingDaysPerMonth: number;
  workingHoursPerDay: number;
  otMultiplier: number;
  resignedOn: string;
  joinDate: string;
  icNumber: string;
  paymentMethod: "TRANSFER" | "CASH";
  bankName: string;
  bankAccount: string;
  epf: boolean;
  socso: boolean;
  eis: boolean;
  pcb: boolean;
  taxResidency: "RESIDENT" | "NON_RESIDENT" | null;
  taxCategory: PcbCategory | null;
  taxChildReliefSen: number | null;
};

/** The tax year before a payroll month. `complete` is false when a month of it is on record nowhere. */
export type TaxYearSoFar = { remunerationSen: number; epfSen: number; pcbSen: number; otherReliefSen: number; complete: boolean };
/** Totals another payroll paid from 1 January to the end of `through` (YYYY-MM). */
export type TaxYtdOpening = { through: string; remunerationSen: number; epfSen: number; pcbSen: number; otherReliefSen: number };
export type TaxYtdSlip = { period: string; status: string; remunerationSen: number; epfSen: number; pcbSen: number; pcbStatus: string };

export type PayslipFigures = {
  employeeId: number;
  empNo: string;
  employeeName: string;
  departmentName: string | null;
  payMode: "MONTHLY" | "DAILY";
  payPeriod: PayWindow;
  pay: MonthlyPay;
  allowancesSen: number;
  allowanceLines: AllowanceLine[];
  commissionSen: number;
  tripAllowanceSen: number;
  trip: TripPay | null;
  backpaySen: number;
  grossSen: number;
  statutory: ReturnType<typeof statutoryFor>;
  /** The age rule the deductions followed; null when no statutory switch is on. */
  statutoryAge: StatutoryAge | null;
  pcbSen: number;
  pcbStatus: PcbStatus;
  pcbNote: string;
  statutoryEmployeeSen: number;
  advanceSen: number;
  advanceDates: string[];
  penaltySen: number;
  netSen: number;
  paymentMethod: "TRANSFER" | "CASH";
  bankName: string | null;
  bankAccount: string | null;
};

/** Who is on a month's payroll: active, or resigned on or after its first day; joined by the last day their pay window covers. */
export function onPayroll(e: Pick<PayslipEmployee, "joinDate" | "resignedOn">, status: string, period: string, window: PayWindow): boolean {
  const first = `${period}-01`;
  if (e.joinDate && e.joinDate > window.to) return false;
  if (status === "ACTIVE") return true;
  return status === "RESIGNED" && e.resignedOn !== "" && e.resignedOn >= first;
}

/** The first payroll month of an employee: the month of joining, or the next one when they joined after its pay cycle ended. Null without a join date. */
export function firstPayrollPeriod(e: Pick<PayslipEmployee, "joinDate" | "resignedOn">, cutoffDayOf: (period: string) => number): string | null {
  return e.joinDate ? periodsPaying(e.joinDate, cutoffDayOf, e.resignedOn).at(0) ?? null : null;
}

/** The payroll month an advance starts to come off: its own month, or the employee's first payroll month when that is later. */
export function advancePayrollMonth(advanceDate: string, e: Pick<PayslipEmployee, "joinDate" | "resignedOn">, cutoffDayOf: (period: string) => number): string {
  const own = advanceDate.slice(0, 7);
  const first = firstPayrollPeriod(e, cutoffDayOf);
  return first && first > own ? first : own;
}

/** What the tax year already holds before `period`: the entered opening up to its month, then the finalised slips. A draft was never paid, so it does not count. */
export function taxYearSoFar(period: string, firstPeriod: string | null, opening: TaxYtdOpening | null, slips: readonly TaxYtdSlip[]): TaxYearSoFar {
  const january = `${period.slice(0, 4)}-01`;
  const used = opening && opening.through >= january && opening.through < period ? opening : null;
  const paid = slips.filter((s) => s.period >= january && s.period < period && s.status !== "DRAFT" && s.period > (used?.through ?? ""));
  const onRecord = new Set(paid.filter((s) => s.pcbStatus !== "UNKNOWN").map((s) => s.period));
  let complete = true;
  for (let m = 1; m < Number(period.slice(5, 7)); m++) {
    const p = `${period.slice(0, 4)}-${String(m).padStart(2, "0")}`;
    if ((firstPeriod === null || p >= firstPeriod) && p > (used?.through ?? "") && !onRecord.has(p)) complete = false;
  }
  const sum = (f: (s: TaxYtdSlip | TaxYtdOpening) => number) => paid.reduce((a, s) => a + f(s), used ? f(used) : 0);
  return { remunerationSen: sum((s) => s.remunerationSen), epfSen: sum((s) => s.epfSen), pcbSen: sum((s) => s.pcbSen), otherReliefSen: used?.otherReliefSen ?? 0, complete };
}

const PRO_RATED_ON_LEAVING: ReadonlySet<AllowanceKind> = new Set<AllowanceKind>(["LEADERSHIP", "TRANSPORT", "OVERNIGHT", "KPI", "OTHER"]);

/** A leaver's share of a fixed monthly allowance: calendar days employed in the cycle over the days of a full cycle. Null when nothing is pro-rated. */
export function leaverAllowanceShare(e: Pick<PayslipEmployee, "joinDate" | "resignedOn">, window: PayWindow, fullCycle: PayWindow): { days: number; of: number } | null {
  if (e.resignedOn === "" || e.resignedOn > window.to) return null;
  const from = e.joinDate > window.from ? e.joinDate : window.from;
  return { days: daysInclusive(from, e.resignedOn), of: daysInclusive(fullCycle.from, fullCycle.to) };
}

/** Everyone on a month's payroll. `share` is the part of a fixed monthly allowance a leaver's slip pays; null pays it in full. */
export function payrollPeople(
  employees: ReadonlyArray<{ id: number; status: string; joinDate: string; resignedOn: string }>,
  period: string,
  cutoffDay: number,
): { employeeId: number; share: { days: number; of: number } | null }[] {
  const [year, month] = period.split("-").map(Number);
  const cycle = variablePayWindow(year, month, cutoffDay, "");
  return employees.flatMap((e) => {
    const window = variablePayWindow(year, month, cutoffDay, e.resignedOn);
    return onPayroll(e, e.status, period, window) ? [{ employeeId: e.id, share: leaverAllowanceShare(e, window, cycle) }] : [];
  });
}

/** The reimbursed claims in a slip's allowances: paid out, but not wages for EPF, SOCSO or tax. */
export const claimsSen = (lines: ReadonlyArray<Pick<AllowanceLine, "kind" | "amountSen">>): number => lines.filter((l) => l.kind === "CLAIM").reduce((s, l) => s + l.amountSen, 0);

export function buildPayslip(input: {
  employee: PayslipEmployee;
  period: string;
  salaryHistory: ReadonlyArray<{ effectiveFrom: string; basicSalarySen: number }>;
  days: ReadonlyArray<{ date: string; hours: number }>;
  holidays: ReadonlySet<string>;
  cycle: PayWindow;
  window: PayWindow;
  absenceThrough: string;
  shortHours: number;
  rulesOn: (ymd: string) => PayRulesConfig;
  advances: ReadonlyArray<{ date: string; amountSen: number }>;
  penaltySen: number;
  paidLeave?: ReadonlySet<string>;
  halfPaidLeave: ReadonlySet<string> | null;
  claims: ReadonlyArray<{ label: string; amountSen: number; note: string | null }>;
  trip?: TripPay | null;
  allowances?: ReadonlyArray<{ kind: AllowanceKind; amountSen: number; note: string | null }>;
  ytd: TaxYearSoFar;
  /** Confirmed overtime hours per date (HC-0125); null keeps punch-derived weekday OT. */
  confirmedOtHoursByDate: ReadonlyMap<string, number> | null;
}): PayslipFigures {
  const { employee: e, period } = input;
  const [year, month] = period.split("-").map(Number);
  const monthly = e.payMode !== "DAILY";
  const paidFrom = e.joinDate > input.window.from ? e.joinDate : input.window.from;
  const salarySen = monthly ? effectiveSalaryBetween(input.salaryHistory, e.basicSalarySen, paidFrom, input.window.to, input.holidays) : 0;
  const pay = computeMonthlyPay({
    employee: { payMode: e.payMode, salarySen, dailyRateSen: e.dailyRateSen, workingDaysPerMonth: e.workingDaysPerMonth, workingHoursPerDay: e.workingHoursPerDay, otMultiplier: e.otMultiplier, joinDate: e.joinDate, resignedOn: e.resignedOn },
    year,
    month,
    days: input.days,
    holidays: input.holidays,
    cycle: input.cycle,
    window: input.window,
    absenceThrough: input.absenceThrough,
    shortHours: input.shortHours,
    rulesOn: input.rulesOn,
    paidLeave: input.paidLeave,
    halfPaidLeave: input.halfPaidLeave,
    confirmedOtHoursByDate: input.confirmedOtHoursByDate,
  });
  const trip = input.trip ?? null;
  const commissionSen = trip?.commission.amountSen ?? 0;
  const tripAllowanceSen = trip?.allowanceSen ?? 0;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cfgEnd = input.rulesOn(`${period}-${String(lastDay).padStart(2, "0")}`);
  const share = leaverAllowanceShare(e, input.window, input.cycle);
  const monthlyAllowances: AllowanceLine[] = (input.allowances ?? []).map((a) => {
    if (!share || !PRO_RATED_ON_LEAVING.has(a.kind)) return { kind: a.kind, label: ALLOWANCE_LABEL[a.kind], amountSen: a.amountSen, note: a.note };
    const proRated = `Pro-rated ${share.days}/${share.of} days`;
    return { kind: a.kind, label: ALLOWANCE_LABEL[a.kind], amountSen: Math.round((a.amountSen * share.days) / share.of), note: a.note ? `${a.note} — ${proRated}` : proRated };
  });
  const allowanceLines: AllowanceLine[] = [...monthlyAllowances, ...input.claims.map((c) => ({ kind: "CLAIM" as const, label: c.label, amountSen: c.amountSen, note: c.note }))];
  const allowancesSen = allowanceLines.filter((a) => a.kind !== "BACKPAY").reduce((s, a) => s + a.amountSen, 0);
  const backpaySen = allowanceLines.filter((a) => a.kind === "BACKPAY").reduce((s, a) => s + a.amountSen, 0);
  const grossSen = pay.grossSen + commissionSen + tripAllowanceSen + allowancesSen;
  const taxableSen = grossSen - claimsSen(allowanceLines);
  const age = statutoryAgeOf(e.icNumber, period);
  const statutory = statutoryFor({ epfSen: taxableSen - pay.otPaySen, socsoSen: taxableSen }, { epf: e.epf, socso: e.socso, eis: e.eis }, age, cfgEnd);
  const pcb = resolvePcb({
    pcbEnabled: e.pcb,
    year,
    monthIndex: month,
    residency: e.taxResidency,
    category: e.taxCategory,
    childReliefSen: e.taxChildReliefSen,
    currentRemunerationSen: taxableSen,
    currentEpfSen: statutory.epfEmployeeSen,
    ytdRemunerationSen: input.ytd.remunerationSen,
    ytdEpfSen: input.ytd.epfSen,
    ytdPcbSen: input.ytd.pcbSen,
    otherReliefSen: input.ytd.otherReliefSen,
    ytdComplete: input.ytd.complete,
  });
  const statutoryEmployeeSen = statutory.epfEmployeeSen + statutory.socsoEmployeeSen + statutory.skbbkEmployeeSen + statutory.eisEmployeeSen + pcb.pcbSen;
  const advanceSen = input.advances.reduce((s, a) => s + a.amountSen, 0);
  const cash = e.paymentMethod === "CASH";
  return {
    employeeId: e.id,
    empNo: e.empNo,
    employeeName: e.name,
    departmentName: e.departmentName,
    payMode: e.payMode,
    payPeriod: input.window,
    pay,
    allowancesSen,
    allowanceLines,
    commissionSen,
    tripAllowanceSen,
    trip,
    backpaySen,
    grossSen,
    statutory,
    statutoryAge: e.epf || e.socso || e.eis ? age : null,
    pcbSen: pcb.pcbSen,
    pcbStatus: pcb.status,
    pcbNote: pcb.note,
    statutoryEmployeeSen,
    advanceSen,
    advanceDates: input.advances.map((a) => a.date).sort(),
    penaltySen: input.penaltySen,
    netSen: grossSen - statutoryEmployeeSen - advanceSen - backpaySen - input.penaltySen,
    paymentMethod: e.paymentMethod,
    bankName: cash ? null : e.bankName || null,
    bankAccount: cash ? null : e.bankAccount || null,
  };
}

/** The payroll month a penalty approved on `approvedYmd` lands in: its own month, rolled past any month already approved. */
export function penaltyPeriod(approvedYmd: string, lockedPeriods: ReadonlySet<string>): string {
  let [y, m] = approvedYmd.slice(0, 7).split("-").map(Number);
  for (let i = 0; i < 24; i++) {
    const p = `${y}-${String(m).padStart(2, "0")}`;
    if (!lockedPeriods.has(p)) return p;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return `${y}-${String(m).padStart(2, "0")}`;
}
