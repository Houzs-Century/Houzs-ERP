/* The monthly pay of one employee (HC-0125 phase 4), ported from Hookka's
 * src/lib/labor-engine.ts computeMonthlyLabor (the payroll half; the
 * production-costing half is not ported) and payslips.ts calcStatutory.
 *
 *   basic earned  = salary of the pay cycle - absent days x day rate
 *                   + a leaver's days after the cycle - docked hours x hour rate
 *                   (daily-paid: days worked x day rate - docked hours)
 *   OT            = per day, on that day's pay rules: Sunday and public holiday
 *                   hours in the rules' bands (restDayOtUnits), weekday hours
 *                   above the standard day x the employee's multiplier (15 min
 *                   minimum)
 *   gross         = basic earned + OT
 *   statutory     = EPF % of the basic actually paid, SOCSO / EIS flat (Pay Rules),
 *                   each only when the employee's toggle is on
 *   net           = gross - statutory - PCB - advances - penalties (may go below 0)
 *
 * Hookka's choices kept on purpose (the owner: "migrate first, then adjust";
 * Samuel 2026-10-22: statutory as Hookka for now):
 *   - EPF / SOCSO / EIS are flat rates, not the KWSP / PERKESO wage bands.
 *   - No proration on joining: the cycle's working days before the join date
 *     count as absent (the unified salary / 26 rule). Days after a resignation
 *     dock too.
 *   - An absence is confirmed only after a grace of N working days.
 *
 * ONE home. backend/src/scm/shared/hr-payroll.ts is the original and
 * frontend/src/vendor/shared/hr-payroll.ts its byte-identical copy
 * (check-shared-mirrors.mjs).
 */
import type { PayRulesConfig } from "./hr-pay-rules";
import { payrollDayRateSen, payrollHourRateSen, restDayOtUnits } from "./hr-pay-rules";
import { isWorkingDay } from "./hr-labor";

/** Weekday OT shorter than this earns nothing. */
export const OT_MIN_MINUTES = 15;

const round2 = (h: number) => Math.round((Number(h) || 0) * 100) / 100;
const countableOt = (surplus: number) => (round2(surplus) * 60 >= OT_MIN_MINUTES ? round2(surplus) : 0);
const ymdOf = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const lastDayOf = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

const addDays = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Inclusive number of calendar days from one date to another; 0 when the range is empty. */
export function daysInclusive(from: string, to: string): number {
  if (to < from) return 0;
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
}

const NO_HOLIDAYS: ReadonlySet<string> = new Set<string>();

/** Working days from one date to another, both included; 0 when the range is empty. */
function workingDaysBetween(from: string, to: string, holidays: ReadonlySet<string>): number {
  let n = 0;
  for (let ymd = from; ymd <= to; ymd = addDays(ymd, 1)) if (isWorkingDay(ymd, holidays)) n++;
  return n;
}

/** The last date an unexplained working day counts as absent: today walked back by the grace working days. */
export function absenceCutoffYmd(todayYmd: string, graceWorkingDays: number, holidays: ReadonlySet<string>): string {
  let cutoff = todayYmd;
  let remaining = Math.max(0, Math.floor(graceWorkingDays));
  while (remaining > 0) {
    cutoff = addDays(cutoff, -1);
    if (isWorkingDay(cutoff, holidays)) remaining--;
  }
  return cutoff;
}

export type PayWindow = { from: string; to: string };

/** The dates a month's basic salary, overtime, allowances, absences and docks cover. cutoffDay 22 gives the 23rd of the
 *  month before to the 22nd; 0 gives the calendar month. A leaver's last slip runs to the termination date. */
export function variablePayWindow(year: number, month: number, cutoffDay: number, resignedOn: string): PayWindow {
  const first = ymdOf(year, month, 1);
  const last = ymdOf(year, month, lastDayOf(year, month));
  const cycle = cutoffDay >= 1 && cutoffDay <= 27;
  const to = cycle ? ymdOf(year, month, cutoffDay) : last;
  const from = cycle ? addDays(ymdOf(month === 1 ? year - 1 : year, month === 1 ? 12 : month - 1, cutoffDay), 1) : first;
  return { from, to: resignedOn >= first && resignedOn <= last ? resignedOn : to };
}

/** Salary in force on a date: the newest row on or before it, else the fallback. */
export function salaryOn(history: ReadonlyArray<{ effectiveFrom: string; basicSalarySen: number }>, fallbackSen: number, ymd: string): number {
  let best: { effectiveFrom: string; basicSalarySen: number } | null = null;
  for (const r of history) if (r.effectiveFrom <= ymd && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
  return Math.max(0, best ? best.basicSalarySen : fallbackSen);
}

/** The salary of a pay period when it changed part-way: each working day at the salary in force that day, averaged. */
export function effectiveSalaryBetween(
  history: ReadonlyArray<{ effectiveFrom: string; basicSalarySen: number }>,
  fallbackSen: number,
  from: string,
  to: string,
  holidays: ReadonlySet<string>,
): number {
  let days = 0;
  let sum = 0;
  for (let ymd = from; ymd <= to; ymd = addDays(ymd, 1)) {
    if (!isWorkingDay(ymd, holidays)) continue;
    days++;
    sum += salaryOn(history, fallbackSen, ymd);
  }
  return days > 0 ? Math.round(sum / days) : Math.max(0, fallbackSen);
}

export type PayEmployee = {
  payMode: "MONTHLY" | "DAILY";
  salarySen: number;
  dailyRateSen: number;
  workingDaysPerMonth: number;
  workingHoursPerDay: number;
  otMultiplier: number;
  joinDate: string;
  resignedOn: string;
};

export type MonthlyPay = {
  daysWorked: number;
  absentDays: number;
  absentDates: string[];
  paidLeaveDates: string[];
  halfAbsentDates: string[];
  otDays: { date: string; hours: number; kind: "WEEKDAY" | "SUNDAY" | "HOLIDAY" }[];
  otWeekdayHours: number;
  otSundayHours: number;
  otHolidayHours: number;
  dayRateSen: number;
  hourRateSen: number;
  fullSalarySen: number;
  absenceDeductionSen: number;
  /** A leaver's paid days after the cycle's cut-off, Sundays left out. */
  daysAfterCycle: number;
  daysAfterCyclePaySen: number;
  shortHours: number;
  shortHourDeductionSen: number;
  basicEarnedSen: number;
  otWeekdayPaySen: number;
  otSundayPaySen: number;
  otHolidayPaySen: number;
  otPaySen: number;
  grossSen: number;
};

export function computeMonthlyPay(input: {
  employee: PayEmployee;
  year: number;
  month: number;
  days: ReadonlyArray<{ date: string; hours: number }>;
  holidays: ReadonlySet<string>;
  /** The full pay cycle the monthly salary pays for. */
  cycle: PayWindow;
  /** The cycle as this employee is paid: a leaver's ends on the termination date. */
  window: PayWindow;
  absenceThrough: string;
  shortHours: number;
  rulesOn: (ymd: string) => PayRulesConfig;
  paidLeave?: ReadonlySet<string>;
  halfPaidLeave: ReadonlySet<string> | null;
  /** Confirmed overtime hours per date (HC-0125): when supplied, weekday OT is
   *  these supervisor-confirmed hours instead of the punch surplus over the
   *  standard day, and so is Sunday / holiday OT on a date whose rules need
   *  approval; null keeps the old punch-derived OT. */
  confirmedOtHoursByDate: ReadonlyMap<string, number> | null;
}): MonthlyPay {
  const { employee: e, year, month, holidays, cycle } = input;
  const { from, to } = input.window;
  const inWindow = (ymd: string) => ymd >= from && ymd <= to;
  const last = lastDayOf(year, month);
  const std = Math.max(0, e.workingHoursPerDay || 0);
  const wdpm = e.workingDaysPerMonth > 0 ? e.workingDaysPerMonth : 26;
  const mult = e.otMultiplier > 0 ? e.otMultiplier : 1;
  const daily = e.payMode === "DAILY" && e.dailyRateSen > 0;

  const hoursByDate = new Map<string, number>();
  const employed = (ymd: string) => (e.joinDate === "" || ymd >= e.joinDate) && (e.resignedOn === "" || ymd <= e.resignedOn);
  for (const r of input.days) if (inWindow(r.date) && employed(r.date)) hoursByDate.set(r.date, (hoursByDate.get(r.date) ?? 0) + (Number(r.hours) || 0));

  const monthEnd = ymdOf(year, month, last);
  const cfgEnd = input.rulesOn(monthEnd);
  const dayRateSen = daily
    ? e.dailyRateSen
    : payrollDayRateSen(e.salarySen, { workingDaysPerMonth: wdpm, calendarDays: daysInclusive(cycle.from, cycle.to), workingDaysInMonth: workingDaysBetween(cycle.from, cycle.to, holidays) }, cfgEnd);
  const hourRateOn = (cfg: PayRulesConfig) => payrollHourRateSen(dayRateSen, std, cfg);
  const hourRateSen = hourRateOn(cfgEnd);

  let daysWorked = 0;
  let otWeekdayHours = 0;
  let otSundayHours = 0;
  let otHolidayHours = 0;
  let wk = 0;
  let sun = 0;
  let hol = 0;
  const otDays: MonthlyPay["otDays"] = [];
  // A confirmed-OT map (HC-0125) makes weekday OT the worker-reported, supervisor-
  // confirmed hours, so a punch that merely ran past the shift end no longer pays
  // OT. Its dates join the logged days so an OT claim still pays on a day with no
  // logged hours. A null map keeps the old punch surplus (h - standard day).
  const otDates = new Set<string>(hoursByDate.keys());
  if (input.confirmedOtHoursByDate) for (const d of input.confirmedOtHoursByDate.keys()) if (inWindow(d) && employed(d)) otDates.add(d);
  for (const date of [...otDates].sort((a, b) => a.localeCompare(b))) {
    const h = hoursByDate.get(date) ?? 0;
    const sunday = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
    const holiday = !sunday && holidays.has(date);
    if (!sunday && !holiday && h > 0) daysWorked++;
    const cfg = input.rulesOn(date);
    const base = hourRateOn(cfg);
    if (sunday || holiday) {
      const rh = cfg.restDayOtNeedsApproval && input.confirmedOtHoursByDate ? round2(input.confirmedOtHoursByDate.get(date) ?? 0) : h;
      if (rh <= 0) continue;
      const pay = restDayOtUnits(rh, sunday ? "SUNDAY" : "HOLIDAY", cfg) * base;
      if (sunday) {
        otSundayHours += rh;
        sun += pay;
      } else {
        otHolidayHours += rh;
        hol += pay;
      }
      otDays.push({ date, hours: round2(rh), kind: sunday ? "SUNDAY" : "HOLIDAY" });
    } else if (std > 0) {
      const ot = input.confirmedOtHoursByDate ? round2(input.confirmedOtHoursByDate.get(date) ?? 0) : countableOt(h - std);
      if (ot > 0) {
        otWeekdayHours += ot;
        wk += ot * base * mult;
        otDays.push({ date, hours: ot, kind: "WEEKDAY" });
      }
    }
  }

  const absentDates: string[] = [];
  const paidLeaveDates: string[] = [];
  const halfAbsentDates: string[] = [];
  if (!daily) {
    for (let ymd = cycle.from; ymd <= cycle.to; ymd = addDays(ymd, 1)) {
      if (isWorkingDay(ymd, holidays) && !employed(ymd)) absentDates.push(ymd);
    }
    for (let ymd = from; ymd <= to; ymd = addDays(ymd, 1)) {
      if (!isWorkingDay(ymd, holidays) || !employed(ymd) || (hoursByDate.get(ymd) ?? 0) > 0) continue;
      if (input.paidLeave?.has(ymd)) paidLeaveDates.push(ymd);
      else if (ymd > input.absenceThrough) continue;
      else if (input.halfPaidLeave?.has(ymd)) halfAbsentDates.push(ymd);
      else absentDates.push(ymd);
    }
    absentDates.sort((a, b) => a.localeCompare(b));
  }
  const absentDays = absentDates.length;
  const absenceDeductionSen = daily ? 0 : Math.round((absentDays + halfAbsentDates.length / 2) * dayRateSen);
  const daysAfterCycle = daily ? 0 : workingDaysBetween(addDays(cycle.to, 1), to, NO_HOLIDAYS);
  const daysAfterCyclePaySen = Math.round(daysAfterCycle * dayRateSen);
  const shortHours = Math.max(0, input.shortHours || 0);
  const shortHourDeductionSen = Math.round(shortHours * hourRateSen);
  const basicEarnedSen = daily
    ? Math.max(0, Math.round(daysWorked * e.dailyRateSen) - shortHourDeductionSen)
    : Math.max(0, Math.max(0, e.salarySen + daysAfterCyclePaySen - absenceDeductionSen) - shortHourDeductionSen);
  const otWeekdayPaySen = Math.round(wk);
  const otSundayPaySen = Math.round(sun);
  const otHolidayPaySen = Math.round(hol);
  const otPaySen = otWeekdayPaySen + otSundayPaySen + otHolidayPaySen;
  return {
    daysWorked,
    absentDays,
    absentDates,
    paidLeaveDates,
    halfAbsentDates,
    otDays,
    otWeekdayHours: round2(otWeekdayHours),
    otSundayHours: round2(otSundayHours),
    otHolidayHours: round2(otHolidayHours),
    dayRateSen: Math.round(dayRateSen),
    hourRateSen,
    fullSalarySen: daily ? 0 : e.salarySen,
    absenceDeductionSen,
    daysAfterCycle,
    daysAfterCyclePaySen,
    shortHours: round2(shortHours),
    shortHourDeductionSen,
    basicEarnedSen,
    otWeekdayPaySen,
    otSundayPaySen,
    otHolidayPaySen,
    otPaySen,
    grossSen: basicEarnedSen + otPaySen,
  };
}

export type Statutory = { epfEmployeeSen: number; epfEmployerSen: number; socsoEmployeeSen: number; socsoEmployerSen: number; eisEmployeeSen: number; eisEmployerSen: number };

export function statutoryFor(epfWagesSen: number, flags: { epf: boolean; socso: boolean; eis: boolean }, cfg: PayRulesConfig): Statutory {
  return {
    epfEmployeeSen: flags.epf ? Math.round((epfWagesSen * cfg.epfEmployeePct) / 100) : 0,
    epfEmployerSen: flags.epf ? Math.round((epfWagesSen * cfg.epfEmployerPct) / 100) : 0,
    socsoEmployeeSen: flags.socso ? cfg.socsoEmployeeSen : 0,
    socsoEmployerSen: flags.socso ? cfg.socsoEmployerSen : 0,
    eisEmployeeSen: flags.eis ? cfg.eisEmployeeSen : 0,
    eisEmployerSen: flags.eis ? cfg.eisEmployerSen : 0,
  };
}
