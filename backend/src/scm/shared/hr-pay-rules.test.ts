import { describe, expect, test } from "vitest";
import {
  DEFAULT_PAY_RULES,
  hhmmToMin,
  minToHhmm,
  normalizePayRules,
  payRulesProblem,
  payrollDayRateSen,
  payrollHourDivisor,
  payrollHourRateSen,
  resolvePayRulesAsOf,
  restDayOtUnits,
} from "./hr-pay-rules";

const v = (effectiveFrom: string, lunchMin: number) => ({ effectiveFrom, rules: { ...DEFAULT_PAY_RULES, lunchMin } });

describe("resolvePayRulesAsOf", () => {
  test("no versions means the defaults", () => {
    expect(resolvePayRulesAsOf([], "2026-10-21")).toEqual(DEFAULT_PAY_RULES);
    expect(resolvePayRulesAsOf(null, "2026-10-21")).toEqual(DEFAULT_PAY_RULES);
  });

  test("the newest version on or before the date wins, whatever order they arrive in", () => {
    const versions = [v("2026-11-01", 45), v("2026-09-01", 30), v("2026-10-15", 50)];
    expect(resolvePayRulesAsOf(versions, "2026-08-31").lunchMin).toBe(60);
    expect(resolvePayRulesAsOf(versions, "2026-09-01").lunchMin).toBe(30);
    expect(resolvePayRulesAsOf(versions, "2026-10-14").lunchMin).toBe(30);
    expect(resolvePayRulesAsOf(versions, "2026-10-15").lunchMin).toBe(50);
    expect(resolvePayRulesAsOf(versions, "2026-12-01").lunchMin).toBe(45);
  });
});

describe("normalizePayRules", () => {
  test("a missing or broken field falls back to its default, the rest is kept", () => {
    const r = normalizePayRules({ lunchMin: 30, lateGraceMin: "x", sundayOtMultiplier: -1, dayRateDivisorMode: "weekly" });
    expect(r.lunchMin).toBe(30);
    expect(r.lateGraceMin).toBe(15);
    expect(r.sundayOtMultiplier).toBe(2);
    expect(r.dayRateDivisorMode).toBe("fixed26");
  });

  test("a version saved with the old flat RM amounts takes the statutory rates of the law", () => {
    const r = normalizePayRules({ epfEmployeePct: 11, socsoEmployeeSen: 745, eisEmployeeSen: 390 });
    expect(r).toMatchObject({ epfEmployerHighPct: 12, socsoEmployeePct: 0.5, socsoEmployerPct: 1.75, skbbkEmployeePct: 0.75, eisEmployeePct: 0.2, eisEmployerPct: 0.2, socsoWageCeilingSen: 600000, epfEmployer60Pct: 4, socsoEmployer60Pct: 1.25 });
    expect(Object.keys(r)).not.toContain("socsoEmployeeSen");
  });

  test("only an explicit false turns the forgotten punch-in leniency off", () => {
    expect(normalizePayRules({}).brokenPunchCreditsFullDay).toBe(true);
    expect(normalizePayRules({ brokenPunchCreditsFullDay: false }).brokenPunchCreditsFullDay).toBe(false);
  });

  test("blocks and the fallback divisor never go below 1", () => {
    const r = normalizePayRules({ lateBlockMin: 0, otBlockMin: 0, rateHoursPerDay: 0 });
    expect(r.lateBlockMin).toBe(1);
    expect(r.otBlockMin).toBe(1);
    expect(r.rateHoursPerDay).toBe(1);
  });
});

describe("payRulesProblem", () => {
  test("the defaults can be saved", () => {
    expect(payRulesProblem(DEFAULT_PAY_RULES)).toBeNull();
  });
  test("a shift that ends before it starts, or is all lunch, is refused", () => {
    expect(payRulesProblem({ ...DEFAULT_PAY_RULES, shiftEndMin: 480 })).toMatch(/after shift start/);
    expect(payRulesProblem({ ...DEFAULT_PAY_RULES, shiftStartMin: 720, shiftEndMin: 780, lunchMin: 60 })).toMatch(/Lunch/);
    expect(payRulesProblem({ ...DEFAULT_PAY_RULES, epfEmployeePct: 110 })).toMatch(/EPF/);
    expect(payRulesProblem({ ...DEFAULT_PAY_RULES, skbbkEmployeePct: 110 })).toMatch(/SKBBK/);
    expect(payRulesProblem({ ...DEFAULT_PAY_RULES, epfEmployer60Pct: 110 })).toMatch(/EPF/);
    expect(payRulesProblem({ ...DEFAULT_PAY_RULES, socsoEmployer60Pct: 110 })).toMatch(/SOCSO/);
    expect(payRulesProblem({ ...DEFAULT_PAY_RULES, socsoWageCeilingSen: 605000 })).toMatch(/wage ceiling/);
  });
});

describe("rates", () => {
  test("RM2,050 on 26 days, 9h + 1h lunch: RM78.85 a day, RM7.88 an hour", () => {
    const day = payrollDayRateSen(205000, { workingDaysPerMonth: 26, calendarDays: 31, workingDaysInMonth: 26 }, DEFAULT_PAY_RULES);
    expect(Math.round(day)).toBe(7885);
    expect(payrollHourRateSen(day, 9, DEFAULT_PAY_RULES)).toBe(788);
  });

  test("each divisor mode", () => {
    const divisors = { workingDaysPerMonth: 26, calendarDays: 31, workingDaysInMonth: 25 };
    expect(payrollDayRateSen(310000, divisors, { ...DEFAULT_PAY_RULES, dayRateDivisorMode: "calendarDays" })).toBe(10000);
    expect(payrollDayRateSen(250000, divisors, { ...DEFAULT_PAY_RULES, dayRateDivisorMode: "workingDays" })).toBe(10000);
    expect(payrollHourDivisor(9, { ...DEFAULT_PAY_RULES, hourRateDivisorMode: "hoursOnly" })).toBe(9);
    expect(payrollHourDivisor(9, { ...DEFAULT_PAY_RULES, hourRateDivisorMode: "fixed", rateHoursPerDay: 8 })).toBe(8);
    expect(payrollHourDivisor(7.5, DEFAULT_PAY_RULES)).toBe(8.5);
    expect(payrollHourDivisor(null, DEFAULT_PAY_RULES)).toBe(10);
  });
});

describe("HH:MM", () => {
  test("round trip", () => {
    expect(minToHhmm(480)).toBe("08:00");
    expect(minToHhmm(1080)).toBe("18:00");
    expect(hhmmToMin("8:30")).toBe(510);
    expect(hhmmToMin("18:00")).toBe(1080);
    expect(hhmmToMin("25:00")).toBeNull();
    expect(hhmmToMin("8.30")).toBeNull();
  });
});

describe("restDayOtUnits (owner 2026-12-19)", () => {
  test("Sunday: first 4h x1.0, 4 to 8h x1.5, past 8h x2.0", () => {
    expect(restDayOtUnits(2.58, "SUNDAY", DEFAULT_PAY_RULES)).toBeCloseTo(2.58);
    expect(restDayOtUnits(4, "SUNDAY", DEFAULT_PAY_RULES)).toBe(4);
    expect(restDayOtUnits(6, "SUNDAY", DEFAULT_PAY_RULES)).toBe(7);
    expect(restDayOtUnits(8, "SUNDAY", DEFAULT_PAY_RULES)).toBe(10);
    expect(restDayOtUnits(9, "SUNDAY", DEFAULT_PAY_RULES)).toBe(12);
  });
  test("public holiday: first 8h x2.0, past 8h x3.0", () => {
    expect(restDayOtUnits(5, "HOLIDAY", DEFAULT_PAY_RULES)).toBe(10);
    expect(restDayOtUnits(10, "HOLIDAY", DEFAULT_PAY_RULES)).toBe(22);
  });
  test("three holiday bands and lower Sunday bands price each hour at its own band (owner 2026-12-28)", () => {
    const cfg = normalizePayRules({
      ...DEFAULT_PAY_RULES,
      sundayOtTier1Multiplier: 0.5, sundayOtTier2Multiplier: 1, sundayOtMultiplier: 2,
      holidayOtTier1Hours: 4, holidayOtTier1Multiplier: 1, holidayOtTier2Hours: 8, holidayOtTier2Multiplier: 1.5, holidayOtMultiplier: 2,
    });
    expect([4, 8, 10].map((h) => restDayOtUnits(h, "SUNDAY", cfg))).toEqual([2, 6, 10]);
    expect([4, 8, 10].map((h) => restDayOtUnits(h, "HOLIDAY", cfg))).toEqual([4, 10, 14]);
  });
  test("a version saved before the second holiday band existed keeps its two bands", () => {
    const { holidayOtTier2Hours: _h, holidayOtTier2Multiplier: _x, ...stored } = DEFAULT_PAY_RULES;
    expect(restDayOtUnits(10, "HOLIDAY", normalizePayRules(stored))).toBe(22);
  });
  test("a version saved before the bands keeps flat x2 / x3 and needs no confirm", () => {
    const old = normalizePayRules({ sundayOtMultiplier: 2, holidayOtMultiplier: 3 });
    expect(old.restDayOtNeedsApproval).toBe(false);
    expect(restDayOtUnits(6, "SUNDAY", old)).toBe(12);
    expect(restDayOtUnits(6, "HOLIDAY", old)).toBe(18);
  });
  test("the built-in defaults carry the bands and the confirm", () => {
    expect(normalizePayRules(DEFAULT_PAY_RULES)).toEqual(DEFAULT_PAY_RULES);
    expect(DEFAULT_PAY_RULES.restDayOtNeedsApproval).toBe(true);
  });
});
