import { describe, expect, test } from "vitest";
import { toAttendanceRules } from "../../scm/shared/hr-attendance";
import { DEFAULT_PAY_RULES } from "../../scm/shared/hr-pay-rules";
import { lateDayOf, parseLateAdjustment, payMonthOf, periodsPaying } from "./hr-late-days";

const rules = toAttendanceRules({ ...DEFAULT_PAY_RULES, shiftStartMin: 540, shiftEndMin: 1140, lateGraceMin: 9 });

describe("lateDayOf", () => {
  test("late from 10 minutes, counted from the shift start", () => {
    expect(lateDayOf("2026-12-24", 549, rules, null)).toBeNull();
    expect(lateDayOf("2026-12-24", 550, rules, null)).toMatchObject({ punchLateMin: 10, lateMin: 10, shiftStart: "09:00", clockIn: "09:10" });
    expect(lateDayOf("2026-12-24", 588, rules, null)).toMatchObject({ punchLateMin: 48, lateMin: 48 });
  });
  test("a cancelled day stays listed with the punch's own lateness", () => {
    const adjustment = { lateMin: 0, reason: "Lorry breakdown", byName: "HR" };
    expect(lateDayOf("2026-12-24", 588, { ...rules, lateCapMin: 0 }, adjustment)).toMatchObject({ punchLateMin: 48, lateMin: 0, adjustment });
  });
  test("a Sunday or public holiday is never late", () => {
    expect(lateDayOf("2026-12-25", 588, { ...rules, lateCounts: false }, null)).toBeNull();
  });
});

describe("periodsPaying", () => {
  const cutoff = () => 22;
  test("the 22nd is paid in its own month, the 23rd in the next, across the year end", () => {
    expect(periodsPaying("2026-12-22", cutoff, "")).toEqual(["2026-12"]);
    expect(periodsPaying("2026-12-23", cutoff, "")).toEqual(["2027-01"]);
  });
  test("a leaver's days after the cutoff are paid in the leaving month", () => {
    expect(periodsPaying("2026-12-26", cutoff, "2026-12-28")).toContain("2026-12");
  });
});

describe("payMonthOf", () => {
  const cutoff = () => 22;
  test("one month each: a leaver's last days stay in the leaving month", () => {
    expect(payMonthOf("2026-11-23", cutoff, "")).toBe("2026-12");
    expect(payMonthOf("2026-12-23", cutoff, "")).toBe("2027-01");
    expect(payMonthOf("2026-12-26", cutoff, "2026-12-28")).toBe("2026-12");
  });
  test("a day no cycle covers after the cut-off changed stays in its own month", () => {
    const toMonthEnd = (p: string) => (p < "2027-01" ? 22 : 0);
    expect(periodsPaying("2026-12-25", toMonthEnd, "")).toEqual([]);
    expect(payMonthOf("2026-12-25", toMonthEnd, "")).toBe("2026-12");
  });
});

describe("parseLateAdjustment", () => {
  test("reduces, cancels or undoes", () => {
    expect(parseLateAdjustment({ lateMin: 0, reason: " Client visit " }, 48)).toEqual({ lateMin: 0, reason: "Client visit" });
    expect(parseLateAdjustment({ lateMin: 15, reason: "x" }, 48)).toEqual({ lateMin: 15, reason: "x" });
    expect(parseLateAdjustment({ lateMin: null }, 48)).toBe("undo");
  });
  test("refuses more lateness, a bad number or no reason", () => {
    for (const body of [{ lateMin: 48, reason: "x" }, { lateMin: -1, reason: "x" }, { lateMin: 1.5, reason: "x" }, { reason: "x" }, { lateMin: 0, reason: " " }]) {
      expect(parseLateAdjustment(body, 48)).toHaveProperty("problem");
    }
  });
});
