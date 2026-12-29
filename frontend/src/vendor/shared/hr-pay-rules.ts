/* HR pay rules — EFFECTIVE-DATED configuration, ported from Hookka
 * (src/lib/pay-rules.ts) for HC-0125.
 *
 * A version is a full snapshot of every knob plus the date it takes effect.
 * Versions are append-only; the rules for a DATE are those of the newest
 * version whose effectiveFrom <= date, else DEFAULT_PAY_RULES. So a mid-month
 * change applies from its exact day and never re-prices an earlier one.
 *
 * NOT configurable here (per employee, Employee Master): the day-rate divisor
 * when it is "fixed26" (the employee's working days / month), the employee's
 * own hours / day, and the weekday OT multiplier.
 *
 * ONE home. backend/src/scm/shared/hr-pay-rules.ts is the original and
 * frontend/src/vendor/shared/hr-pay-rules.ts its byte-identical copy
 * (check-shared-mirrors.mjs), so the editor, the API and the payroll engine
 * read the same defaults.
 */

/** Day rate = monthly salary ÷ … */
export type DayRateDivisorMode = "fixed26" | "calendarDays" | "workingDays";
/** Hour rate = day rate ÷ … */
export type HourRateDivisorMode = "hoursPlusLunch" | "hoursOnly" | "fixed";

export type PayRulesConfig = {
  dayRateDivisorMode: DayRateDivisorMode;
  hourRateDivisorMode: HourRateDivisorMode;
  shiftStartMin: number;
  shiftEndMin: number;
  lunchMin: number;
  lateGraceMin: number;
  lateBlockMin: number;
  otBlockMin: number;
  rateHoursPerDay: number;
  sundayOtTier1Hours: number;
  sundayOtTier1Multiplier: number;
  sundayOtTier2Hours: number;
  sundayOtTier2Multiplier: number;
  sundayOtMultiplier: number;
  holidayOtTier1Hours: number;
  holidayOtTier1Multiplier: number;
  holidayOtTier2Hours: number;
  holidayOtTier2Multiplier: number;
  holidayOtMultiplier: number;
  restDayOtNeedsApproval: boolean;
  absenceGraceWorkingDays: number;
  variablePayCutoffDay: number;
  brokenPunchCreditsFullDay: boolean;
  epfEmployeePct: number;
  epfEmployerPct: number;
  epfEmployerHighPct: number;
  epfEmployer60Pct: number;
  socsoEmployeePct: number;
  socsoEmployerPct: number;
  socsoEmployer60Pct: number;
  skbbkEmployeePct: number;
  eisEmployeePct: number;
  eisEmployerPct: number;
  socsoWageCeilingSen: number;
};

export type PayRuleVersion = {
  id: number;
  effectiveFrom: string;
  rules: PayRulesConfig;
  note: string | null;
  createdAt: string | null;
  createdBy: number | null;
};

export const DEFAULT_PAY_RULES: PayRulesConfig = {
  dayRateDivisorMode: "fixed26",
  hourRateDivisorMode: "hoursPlusLunch",
  shiftStartMin: 8 * 60,
  shiftEndMin: 18 * 60,
  lunchMin: 60,
  lateGraceMin: 15,
  lateBlockMin: 1,
  otBlockMin: 15,
  rateHoursPerDay: 10,
  sundayOtTier1Hours: 4,
  sundayOtTier1Multiplier: 1,
  sundayOtTier2Hours: 8,
  sundayOtTier2Multiplier: 1.5,
  sundayOtMultiplier: 2,
  holidayOtTier1Hours: 8,
  holidayOtTier1Multiplier: 2,
  holidayOtTier2Hours: 0,
  holidayOtTier2Multiplier: 3,
  holidayOtMultiplier: 3,
  restDayOtNeedsApproval: true,
  absenceGraceWorkingDays: 2,
  variablePayCutoffDay: 22,
  brokenPunchCreditsFullDay: true,
  epfEmployeePct: 11,
  epfEmployerPct: 13,
  epfEmployerHighPct: 12,
  epfEmployer60Pct: 4,
  socsoEmployeePct: 0.5,
  socsoEmployerPct: 1.75,
  socsoEmployer60Pct: 1.25,
  skbbkEmployeePct: 0.75,
  eisEmployeePct: 0.2,
  eisEmployerPct: 0.2,
  socsoWageCeilingSen: 600_000,
};

/** Coerce a half-trusted stored object onto the defaults, field by field, so
 *  an older version keeps working after a knob is added. A version saved before
 *  the rest-day bands existed keeps its old meaning (owner 2026-12-19): no bands,
 *  so every Sunday / holiday hour is at the flat multiplier, with no approval. */
export function normalizePayRules(raw: unknown): PayRulesConfig {
  const r = (raw ?? {}) as Record<string, unknown>;
  const num = (k: keyof PayRulesConfig): number => {
    const v = Number(r[k]);
    return r[k] !== null && r[k] !== "" && Number.isFinite(v) && v >= 0 ? v : (DEFAULT_PAY_RULES[k] as number);
  };
  const band = (k: keyof PayRulesConfig): number => (k in r ? num(k) : 0);
  const dayMode: DayRateDivisorMode =
    r.dayRateDivisorMode === "calendarDays" || r.dayRateDivisorMode === "workingDays" ? r.dayRateDivisorMode : "fixed26";
  const hourMode: HourRateDivisorMode =
    r.hourRateDivisorMode === "hoursOnly" || r.hourRateDivisorMode === "fixed" ? r.hourRateDivisorMode : "hoursPlusLunch";
  return {
    dayRateDivisorMode: dayMode,
    hourRateDivisorMode: hourMode,
    shiftStartMin: num("shiftStartMin"),
    shiftEndMin: num("shiftEndMin"),
    lunchMin: num("lunchMin"),
    lateGraceMin: num("lateGraceMin"),
    lateBlockMin: Math.max(1, num("lateBlockMin")),
    otBlockMin: Math.max(1, num("otBlockMin")),
    rateHoursPerDay: Math.max(1, num("rateHoursPerDay")),
    sundayOtTier1Hours: band("sundayOtTier1Hours"),
    sundayOtTier1Multiplier: num("sundayOtTier1Multiplier"),
    sundayOtTier2Hours: band("sundayOtTier2Hours"),
    sundayOtTier2Multiplier: num("sundayOtTier2Multiplier"),
    sundayOtMultiplier: num("sundayOtMultiplier"),
    holidayOtTier1Hours: band("holidayOtTier1Hours"),
    holidayOtTier1Multiplier: num("holidayOtTier1Multiplier"),
    holidayOtTier2Hours: band("holidayOtTier2Hours"),
    holidayOtTier2Multiplier: num("holidayOtTier2Multiplier"),
    holidayOtMultiplier: num("holidayOtMultiplier"),
    restDayOtNeedsApproval: r.restDayOtNeedsApproval === true,
    absenceGraceWorkingDays: num("absenceGraceWorkingDays"),
    variablePayCutoffDay: Math.floor(num("variablePayCutoffDay")),
    brokenPunchCreditsFullDay: r.brokenPunchCreditsFullDay !== false,
    epfEmployeePct: num("epfEmployeePct"),
    epfEmployerPct: num("epfEmployerPct"),
    epfEmployerHighPct: num("epfEmployerHighPct"),
    epfEmployer60Pct: num("epfEmployer60Pct"),
    socsoEmployeePct: num("socsoEmployeePct"),
    socsoEmployerPct: num("socsoEmployerPct"),
    socsoEmployer60Pct: num("socsoEmployer60Pct"),
    skbbkEmployeePct: num("skbbkEmployeePct"),
    eisEmployeePct: num("eisEmployeePct"),
    eisEmployerPct: num("eisEmployerPct"),
    socsoWageCeilingSen: Math.round(num("socsoWageCeilingSen")),
  };
}

/** Why a rules snapshot cannot be saved, or null when it can. */
export function payRulesProblem(rules: PayRulesConfig): string | null {
  if (rules.shiftStartMin >= 24 * 60 || rules.shiftEndMin > 24 * 60) return "Shift times must be within the day (00:00 to 24:00).";
  if (rules.shiftEndMin <= rules.shiftStartMin) return "Shift end must be after shift start.";
  if (rules.shiftEndMin - rules.shiftStartMin <= rules.lunchMin) return "Lunch cannot take up the whole shift.";
  if ([rules.epfEmployeePct, rules.epfEmployerPct, rules.epfEmployerHighPct, rules.epfEmployer60Pct].some((p) => p > 100)) return "EPF is a percentage: 0 to 100.";
  if ([rules.socsoEmployeePct, rules.socsoEmployerPct, rules.socsoEmployer60Pct, rules.skbbkEmployeePct, rules.eisEmployeePct, rules.eisEmployerPct].some((p) => p > 100)) return "SOCSO, SKBBK and EIS are percentages: 0 to 100.";
  if (rules.socsoWageCeilingSen < 10_000 || rules.socsoWageCeilingSen % 10_000 !== 0) return "The SOCSO / EIS wage ceiling must be a multiple of RM 100.";
  if (!Number.isInteger(rules.variablePayCutoffDay) || rules.variablePayCutoffDay > 27) return "Pay cycle cut-off day must be 0 (calendar month) or a day from 1 to 27.";
  return null;
}

export type RestDayOtRules = Pick<
  PayRulesConfig,
  | "sundayOtTier1Hours"
  | "sundayOtTier1Multiplier"
  | "sundayOtTier2Hours"
  | "sundayOtTier2Multiplier"
  | "sundayOtMultiplier"
  | "holidayOtTier1Hours"
  | "holidayOtTier1Multiplier"
  | "holidayOtTier2Hours"
  | "holidayOtTier2Multiplier"
  | "holidayOtMultiplier"
>;

/** A Sunday's or public holiday's overtime in hour-rate units: each hour at the
 *  multiplier of the band it falls in, past the last band at the flat multiplier
 *  (owner 2026-12-19: Sunday first 4h x1.0, 4 to 8h x1.5, past 8h x2.0; holiday
 *  first 8h x2.0, past 8h x3.0). A band of 0 hours is unused. */
export function restDayOtBands(hours: number, kind: "SUNDAY" | "HOLIDAY", cfg: RestDayOtRules): { hours: number; multiplier: number }[] {
  const bands =
    kind === "SUNDAY"
      ? [
          { upTo: cfg.sundayOtTier1Hours, x: cfg.sundayOtTier1Multiplier },
          { upTo: cfg.sundayOtTier2Hours, x: cfg.sundayOtTier2Multiplier },
        ]
      : [
          { upTo: cfg.holidayOtTier1Hours, x: cfg.holidayOtTier1Multiplier },
          { upTo: cfg.holidayOtTier2Hours, x: cfg.holidayOtTier2Multiplier },
        ];
  const top = kind === "SUNDAY" ? cfg.sundayOtMultiplier : cfg.holidayOtMultiplier;
  const out: { hours: number; multiplier: number }[] = [];
  let from = 0;
  for (const b of [...bands, { upTo: Number.POSITIVE_INFINITY, x: top }]) {
    if (b.upTo <= from || hours <= from) continue;
    out.push({ hours: Math.min(hours, b.upTo) - from, multiplier: b.x });
    from = b.upTo;
  }
  return out;
}

/** The same hours as one figure: each band's hours times its multiplier. */
export const restDayOtUnits = (hours: number, kind: "SUNDAY" | "HOLIDAY", cfg: RestDayOtRules): number => restDayOtBands(hours, kind, cfg).reduce((s, b) => s + b.hours * b.multiplier, 0);

/** The rules in force on dateYmd (YYYY-MM-DD). Versions may arrive unsorted. */
export function resolvePayRulesAsOf(
  versions: ReadonlyArray<Pick<PayRuleVersion, "effectiveFrom" | "rules">> | null,
  dateYmd: string,
): PayRulesConfig {
  let best: Pick<PayRuleVersion, "effectiveFrom" | "rules"> | null = null;
  for (const v of versions ?? []) {
    if (typeof v.effectiveFrom !== "string" || v.effectiveFrom > dateYmd) continue;
    if (!best || v.effectiveFrom > best.effectiveFrom) best = v;
  }
  return best ? normalizePayRules(best.rules) : DEFAULT_PAY_RULES;
}

/** The payroll DAY rate (sen) for a month under the configured divisor. */
export function payrollDayRateSen(
  basicSalarySen: number,
  divisors: { workingDaysPerMonth: number; calendarDays: number; workingDaysInMonth: number },
  cfg: PayRulesConfig,
): number {
  switch (cfg.dayRateDivisorMode) {
    case "calendarDays":
      return basicSalarySen / Math.max(1, divisors.calendarDays);
    case "workingDays":
      return basicSalarySen / Math.max(1, divisors.workingDaysInMonth);
    default:
      return basicSalarySen / Math.max(1, divisors.workingDaysPerMonth);
  }
}

/** The HOUR-rate divisor for an employee under the configured mode. */
export function payrollHourDivisor(workingHoursPerDay: number | null, cfg: PayRulesConfig): number {
  if (cfg.hourRateDivisorMode === "fixed") return Math.max(1, cfg.rateHoursPerDay);
  const h = Number(workingHoursPerDay) || 0;
  if (h <= 0) return Math.max(1, cfg.rateHoursPerDay);
  return Math.max(1, cfg.hourRateDivisorMode === "hoursOnly" ? h : h + cfg.lunchMin / 60);
}

/** The HOUR rate in whole sen, rounded BEFORE it multiplies any hours, so a
 *  payslip adds up on a calculator (RM85 ÷ 9 = 9.44; 9.44 × 1.5 × 4 = 56.64). */
export function payrollHourRateSen(dayRateSen: number, workingHoursPerDay: number | null, cfg: PayRulesConfig): number {
  return Math.round(dayRateSen / payrollHourDivisor(workingHoursPerDay, cfg));
}

/** "HH:MM" for a minutes-since-midnight value. */
export function minToHhmm(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Minutes since midnight for "H:MM" / "HH:MM", or null. */
export function hhmmToMin(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  return h <= 24 && mm < 60 ? h * 60 + mm : null;
}
