/* The monthly pay of one employee (HC-0125 phase 4), ported from Hookka's
 * src/lib/labor-engine.ts computeMonthlyLabor (the payroll half; the
 * production-costing half is not ported) and payslips.ts calcStatutory.
 *
 *   basic earned  = salary of the pay cycle - absent days x day rate
 *                   + a leaver's days after the cycle - docked hours x hour rate
 *                   (daily-paid: days worked x day rate - docked hours)
 *   OT            = per day, on that day's pay rules: Sunday and public holiday
 *                   hours in the rules' bands (restDayOtBands), weekday hours
 *                   above the standard day x the employee's multiplier (15 min
 *                   minimum)
 *   gross         = basic earned + OT
 *   statutory     = the KWSP / PERKESO wage bands at the Pay Rules rates, each only
 *                   when the employee's toggle is on; from the month after the 60th
 *                   birthday the employee pays SKBBK only
 *   net           = gross - statutory - PCB - advances - penalties (may go below 0)
 *
 * Statutory follows the outside payroll system (owner 2026-12-29), replacing
 * Hookka's flat rates. Hookka's choices kept on purpose (the owner: "migrate
 * first, then adjust"):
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
import { payrollDayRateSen, payrollHourRateSen, restDayOtBands } from "./hr-pay-rules";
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

export type OtBand = { hours: number; multiplier: number; paySen: number };
export type OtDay = { date: string; hours: number; kind: "WEEKDAY" | "SUNDAY" | "HOLIDAY"; paySen: number; bands: OtBand[] };

/** The month's overtime by multiplier, lowest first: how many hours were paid at x1, at x1.5 and so on. Adds up to the overtime pay. */
export function otByMultiplier(days: ReadonlyArray<{ bands: readonly OtBand[] }>): OtBand[] {
  const by = new Map<number, OtBand>();
  for (const b of days.flatMap((d) => d.bands)) {
    const at = by.get(b.multiplier) ?? { hours: 0, multiplier: b.multiplier, paySen: 0 };
    by.set(b.multiplier, { ...at, hours: round2(at.hours + b.hours), paySen: at.paySen + b.paySen });
  }
  return [...by.values()].sort((a, b) => a.multiplier - b.multiplier);
}

export type MonthlyPay = {
  daysWorked: number;
  absentDays: number;
  absentDates: string[];
  paidLeaveDates: string[];
  halfAbsentDates: string[];
  otDays: OtDay[];
  otWeekdayHours: number;
  otSundayHours: number;
  otHolidayHours: number;
  dayRateSen: number;
  hourRateSen: number;
  fullSalarySen: number;
  absenceDeductionSen: number;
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

/** One employee's month. cycle is the full pay cycle the monthly salary pays for; window is that cycle as this employee is
 *  paid, so a leaver's ends on the termination date and the days past the cycle (Sundays left out) are daysAfterCycle. */
export function computeMonthlyPay(input: {
  employee: PayEmployee;
  year: number;
  month: number;
  days: ReadonlyArray<{ date: string; hours: number }>;
  holidays: ReadonlySet<string>;
  cycle: PayWindow;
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
  const exactSen = new Map<OtDay["kind"], number>();
  const otPaidSen = (kind: OtDay["kind"]) => Math.round(exactSen.get(kind) ?? 0);
  const otDays: OtDay[] = [];
  const addOtDay = (date: string, kind: OtDay["kind"], baseSen: number, bands: ReadonlyArray<{ hours: number; multiplier: number }>) => {
    const paid = bands.map((b) => {
      const before = otPaidSen(kind);
      exactSen.set(kind, (exactSen.get(kind) ?? 0) + b.hours * b.multiplier * baseSen);
      return { hours: round2(b.hours), multiplier: b.multiplier, paySen: otPaidSen(kind) - before };
    });
    otDays.push({ date, hours: round2(bands.reduce((s, b) => s + b.hours, 0)), kind, paySen: paid.reduce((s, b) => s + b.paySen, 0), bands: paid });
  };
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
      const kind = sunday ? "SUNDAY" : "HOLIDAY";
      if (sunday) otSundayHours += rh;
      else otHolidayHours += rh;
      addOtDay(date, kind, base, restDayOtBands(rh, kind, cfg));
    } else if (std > 0) {
      const ot = input.confirmedOtHoursByDate ? round2(input.confirmedOtHoursByDate.get(date) ?? 0) : countableOt(h - std);
      if (ot > 0) {
        otWeekdayHours += ot;
        addOtDay(date, "WEEKDAY", base, [{ hours: ot, multiplier: mult }]);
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
  const otWeekdayPaySen = otPaidSen("WEEKDAY");
  const otSundayPaySen = otPaidSen("SUNDAY");
  const otHolidayPaySen = otPaidSen("HOLIDAY");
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

export type Statutory = {
  epfEmployeeSen: number;
  epfEmployerSen: number;
  socsoEmployeeSen: number;
  socsoEmployerSen: number;
  skbbkEmployeeSen: number;
  eisEmployeeSen: number;
  eisEmployerSen: number;
};

export const EPF_HIGH_WAGE_SEN = 500_000;
const EPF_BAND_TOP_SEN = 2_000_000;
const EPF_NIL_SEN = 1_000;
const SOCSO_LOW_BANDS_SEN = [0, 3_000, 5_000, 7_000, 10_000, 14_000, 20_000] as const;
const bps = (pct: number): number => Math.round(pct * 100);

function perkesoBandMidSen(wagesSen: number, ceilingSen: number): number {
  const w = Math.min(wagesSen, ceilingSen);
  const low = SOCSO_LOW_BANDS_SEN.findIndex((top) => w <= top);
  return low > 0 ? (SOCSO_LOW_BANDS_SEN[low - 1] + SOCSO_LOW_BANDS_SEN[low]) / 2 : Math.ceil(w / 10_000) * 10_000 - 5_000;
}

/** EPF Third Schedule: the rate on the top of the wage band (RM 20 wide to RM 5,000, RM 100 wide to RM 20,000, the exact wage above), up to the next ringgit. */
export function epfContributionSen(wagesSen: number, pct: number): number {
  if (wagesSen <= EPF_NIL_SEN) return 0;
  const width = wagesSen <= EPF_HIGH_WAGE_SEN ? 2_000 : 10_000;
  const top = wagesSen > EPF_BAND_TOP_SEN ? wagesSen : Math.ceil(wagesSen / width) * width;
  return Math.ceil((top * bps(pct)) / 1_000_000) * 100;
}

/** PERKESO schedule (SOCSO, SKBBK, EIS): the rate on the middle of the wage band (RM 100 wide, narrower under RM 200, the last band at the ceiling), to 5 sen; a half goes to the figure ending in 5 sen, as the printed table does. */
export function perkesoContributionSen(wagesSen: number, pct: number, ceilingSen: number): number {
  if (wagesSen <= 0) return 0;
  const steps = (perkesoBandMidSen(wagesSen, ceilingSen) * bps(pct)) / 50_000;
  const down = Math.floor(steps);
  if (steps - down === 0.5) return (down % 2 === 1 ? down : down + 1) * 5;
  return Math.round(steps) * 5;
}

/** SOCSO second category (employment injury only), the employer's alone: the same wage bands, printed to 10 sen. */
export function socsoSecondCategorySen(wagesSen: number, pct: number, ceilingSen: number): number {
  return wagesSen <= 0 ? 0 : Math.round((perkesoBandMidSen(wagesSen, ceilingSen) * bps(pct)) / 100_000) * 10;
}

/** Which statutory rates an employee is on. UNKNOWN (no readable IC) is charged as under 60, and the slip says so. */
export type StatutoryAge = "UNDER_60" | "FROM_60" | "UNKNOWN";

/** The birth date a 12-digit Malaysian IC starts with (YYMMDD), in the latest century not after asOf; null when there is none. */
export function birthDateFromIc(icNumber: string, asOf: string): string | null {
  const ic = icNumber.replace(/[\s-]/g, "");
  if (!/^\d{12}$/.test(ic)) return null;
  const inCentury = (century: string) => `${century}${ic.slice(0, 2)}-${ic.slice(2, 4)}-${ic.slice(4, 6)}`;
  const ymd = inCentury("20") <= asOf ? inCentury("20") : inCentury("19");
  const at = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === ymd ? ymd : null;
}

/** The month of the 60th birthday is still charged in full; the rates from 60 start the month after, as the outside payroll system does (owner 2026-12-29). */
export function statutoryAgeOf(icNumber: string, period: string): StatutoryAge {
  const born = birthDateFromIc(icNumber, `${period}-31`);
  if (!born) return "UNKNOWN";
  return `${Number(born.slice(0, 4)) + 60}${born.slice(4, 7)}` < period ? "FROM_60" : "UNDER_60";
}

/** What a slip says about the age its deductions were worked out on; null when there is nothing to say. */
export function statutoryAgeNote(age: StatutoryAge | null): string | null {
  if (age === "FROM_60") return "Aged 60 or over (Malaysian citizen rates): no employee EPF, SOCSO or EIS; SKBBK continues.";
  if (age === "UNKNOWN") return "Age not known: no valid IC number on the employee, so EPF, SOCSO and EIS are at the rates for under 60.";
  return null;
}

/** SKBBK (Lindung 24 Jam) is the employee's alone, goes with the SOCSO switch and has no age limit. From 60 it is all the employee pays. */
export function statutoryFor(wages: { epfSen: number; socsoSen: number }, flags: { epf: boolean; socso: boolean; eis: boolean }, age: StatutoryAge, cfg: PayRulesConfig): Statutory {
  const epf = (pct: number) => (flags.epf ? epfContributionSen(wages.epfSen, pct) : 0);
  const perkeso = (on: boolean, pct: number) => (on ? perkesoContributionSen(wages.socsoSen, pct, cfg.socsoWageCeilingSen) : 0);
  const skbbkEmployeeSen = perkeso(flags.socso, cfg.skbbkEmployeePct);
  if (age === "FROM_60") {
    return {
      epfEmployeeSen: 0,
      epfEmployerSen: epf(cfg.epfEmployer60Pct),
      socsoEmployeeSen: 0,
      socsoEmployerSen: flags.socso ? socsoSecondCategorySen(wages.socsoSen, cfg.socsoEmployer60Pct, cfg.socsoWageCeilingSen) : 0,
      skbbkEmployeeSen,
      eisEmployeeSen: 0,
      eisEmployerSen: 0,
    };
  }
  return {
    epfEmployeeSen: epf(cfg.epfEmployeePct),
    epfEmployerSen: epf(wages.epfSen > EPF_HIGH_WAGE_SEN ? cfg.epfEmployerHighPct : cfg.epfEmployerPct),
    socsoEmployeeSen: perkeso(flags.socso, cfg.socsoEmployeePct),
    socsoEmployerSen: perkeso(flags.socso, cfg.socsoEmployerPct),
    skbbkEmployeeSen,
    eisEmployeeSen: perkeso(flags.eis, cfg.eisEmployeePct),
    eisEmployerSen: perkeso(flags.eis, cfg.eisEmployerPct),
  };
}
