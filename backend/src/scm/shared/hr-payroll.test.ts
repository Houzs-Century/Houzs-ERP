import { describe, expect, test } from "vitest";
import { DEFAULT_PAY_RULES, normalizePayRules } from "./hr-pay-rules";

const FLAT_PRE_BANDS_RULES = normalizePayRules({});
import { absenceCutoffYmd, computeMonthlyPay, daysInclusive, effectiveSalaryBetween, statutoryFor, variablePayWindow, type PayEmployee } from "./hr-payroll";
import { residentPcbSen, resolvePcb } from "./hr-pcb";

const deepavali = new Set(["2026-10-20"]);
const monthly: PayEmployee = { payMode: "MONTHLY", salarySen: 260000, dailyRateSen: 0, workingDaysPerMonth: 26, workingHoursPerDay: 9, otMultiplier: 1.5, joinDate: "", resignedOn: "" };
const OCT = { from: "2026-10-01", to: "2026-10-31" };
const DEC = variablePayWindow(2026, 12, 22, "");
const CONFIRMED = "9999-12-31";

function october(skip: string[], extra: Record<string, number>) {
  const days: { date: string; hours: number }[] = [];
  for (let d = 1; d <= 31; d++) {
    const ymd = `2026-10-${String(d).padStart(2, "0")}`;
    const sunday = new Date(`${ymd}T00:00:00Z`).getUTCDay() === 0;
    if (!sunday && !deepavali.has(ymd) && !skip.includes(ymd)) days.push({ date: ymd, hours: 9 });
  }
  for (const [date, hours] of Object.entries(extra)) days.push({ date, hours });
  return days;
}

describe("absenceCutoffYmd", () => {
  test("today walked back by the grace working days, skipping Sundays and holidays", () => {
    expect(absenceCutoffYmd("2026-10-22", 2, new Set())).toBe("2026-10-20");
    expect(absenceCutoffYmd("2026-10-22", 2, deepavali)).toBe("2026-10-19");
    expect(absenceCutoffYmd("2026-10-22", 0, new Set())).toBe("2026-10-22");
  });
});

describe("variablePayWindow", () => {
  test("cut-off day 22 runs from the 23rd of the month before to the 22nd, across a year end too", () => {
    expect(variablePayWindow(2026, 12, 22, "")).toEqual({ from: "2026-11-23", to: "2026-12-22" });
    expect(variablePayWindow(2026, 1, 22, "")).toEqual({ from: "2025-12-23", to: "2026-01-22" });
    expect(daysInclusive("2026-11-23", "2026-12-22")).toBe(30);
  });
  test("cut-off day 0 is the calendar month", () => {
    expect(variablePayWindow(2026, 12, 0, "")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });
  test("a leaver's last slip runs to the termination date, before or after the cut-off", () => {
    expect(variablePayWindow(2026, 12, 22, "2026-12-16").to).toBe("2026-12-16");
    expect(variablePayWindow(2026, 12, 22, "2026-12-28").to).toBe("2026-12-28");
    expect(variablePayWindow(2026, 12, 22, "2027-01-05").to).toBe("2026-12-22");
    expect(variablePayWindow(2027, 1, 22, "2027-01-05")).toEqual({ from: "2026-12-23", to: "2027-01-05" });
  });
});

describe("computeMonthlyPay on the 23rd-to-22nd cycle", () => {
  const worked = (from: string, to: string, skip: string[]) => {
    const days: { date: string; hours: number }[] = [];
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
      const ymd = new Date(t).toISOString().slice(0, 10);
      if (new Date(t).getUTCDay() !== 0 && !skip.includes(ymd)) days.push({ date: ymd, hours: 9 });
    }
    return days;
  };
  const base = { year: 2026, month: 12, cycle: DEC, holidays: new Set<string>(), shortHours: 0, rulesOn: () => FLAT_PRE_BANDS_RULES, absenceThrough: CONFIRMED, halfPaidLeave: null };

  test("December pays overtime and docks absences from 23 Nov to 22 Dec, and nothing outside it", () => {
    const p = computeMonthlyPay({
      ...base,
      employee: monthly,
      window: variablePayWindow(2026, 12, 22, ""),
      days: worked("2026-11-23", "2026-12-23", ["2026-11-24"]),
      confirmedOtHoursByDate: new Map([["2026-11-25", 2], ["2026-12-24", 3]]),
    });
    expect(p.daysWorked).toBe(25);
    expect(p.absentDates).toEqual(["2026-11-24"]);
    expect(p.otDays).toEqual([{ date: "2026-11-25", hours: 2, kind: "WEEKDAY" }]);
    expect(p.basicEarnedSen).toBe(260000 - p.dayRateSen);
  });

  test("a joiner loses the cycle's working days before joining, from the 23rd of the month before", () => {
    const p = computeMonthlyPay({
      ...base,
      employee: { ...monthly, joinDate: "2026-12-10" },
      window: variablePayWindow(2026, 12, 22, ""),
      days: worked("2026-12-10", "2026-12-22", []),
      confirmedOtHoursByDate: null,
    });
    expect(p.absentDates).toEqual([
      "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-30",
      "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-07", "2026-12-08", "2026-12-09",
    ]);
    expect(p.basicEarnedSen).toBe(260000 - 15 * p.dayRateSen);
  });

  test("someone who joined on the 23rd is paid a full month in the next payroll, nothing docked for the days before the 1st", () => {
    const p = computeMonthlyPay({
      ...base,
      year: 2027,
      month: 1,
      employee: { ...monthly, joinDate: "2026-12-23" },
      cycle: variablePayWindow(2027, 1, 22, ""),
      window: variablePayWindow(2027, 1, 22, ""),
      days: worked("2026-12-23", "2027-01-22", []),
      confirmedOtHoursByDate: null,
    });
    expect(p.absentDates).toEqual([]);
    expect(p.basicEarnedSen).toBe(260000);
  });

  test("a leaver's basic stops at the termination date for the rest of the cycle", () => {
    const p = computeMonthlyPay({
      ...base,
      employee: { ...monthly, resignedOn: "2026-12-16" },
      window: variablePayWindow(2026, 12, 22, "2026-12-16"),
      days: worked("2026-11-23", "2026-12-16", []),
      confirmedOtHoursByDate: null,
    });
    expect(p.absentDates).toEqual(["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-21", "2026-12-22"]);
    expect(p.daysAfterCycle).toBe(0);
    expect(p.basicEarnedSen).toBe(260000 - 5 * p.dayRateSen);
  });

  test("a leaver after the 22nd gets the full month plus the days up to the termination date, public holiday included", () => {
    const leaver = {
      ...base,
      employee: { ...monthly, resignedOn: "2026-12-28" },
      holidays: new Set(["2026-12-25"]),
      window: variablePayWindow(2026, 12, 22, "2026-12-28"),
      confirmedOtHoursByDate: null,
    };
    const p = computeMonthlyPay({ ...leaver, days: worked("2026-11-23", "2026-12-28", ["2026-12-25"]) });
    expect(p.absentDates).toEqual([]);
    expect(p.daysAfterCycle).toBe(5);
    expect(p.daysAfterCyclePaySen).toBe(5 * p.dayRateSen);
    expect(p.basicEarnedSen).toBe(260000 + 5 * p.dayRateSen);
    const missed = computeMonthlyPay({ ...leaver, days: worked("2026-11-23", "2026-12-28", ["2026-12-24", "2026-12-25"]) });
    expect(missed.absentDates).toEqual(["2026-12-24"]);
    expect(missed.basicEarnedSen).toBe(260000 + 4 * p.dayRateSen);
  });
});

describe("computeMonthlyPay", () => {
  test("RM2,600: 2 absent days, 1.5 h docked, 1.5 h weekday OT, 4 h on a Sunday", () => {
    const p = computeMonthlyPay({
      employee: monthly,
      year: 2026,
      month: 10,
      days: october(["2026-10-05", "2026-10-06"], { "2026-10-07": 1.5, "2026-10-11": 4 }),
      holidays: deepavali,
      cycle: OCT, window: OCT, absenceThrough: CONFIRMED,
      shortHours: 1.5,
      rulesOn: () => FLAT_PRE_BANDS_RULES,
      confirmedOtHoursByDate: null, halfPaidLeave: null,
    });
    expect(p.dayRateSen).toBe(10000);
    expect(p.hourRateSen).toBe(1000);
    expect(p.absentDates).toEqual(["2026-10-05", "2026-10-06"]);
    expect(p.absenceDeductionSen).toBe(20000);
    expect(p.shortHourDeductionSen).toBe(1500);
    expect(p.basicEarnedSen).toBe(238500);
    expect(p.otWeekdayPaySen).toBe(2250);
    expect(p.otSundayPaySen).toBe(8000);
    expect(p.grossSen).toBe(248750);
  });

  test("a paid half-day leave with no hours logged docks the other half day only", () => {
    const base = { employee: monthly, year: 2026, month: 10, holidays: deepavali, cycle: OCT, window: OCT, absenceThrough: CONFIRMED, shortHours: 0, rulesOn: () => FLAT_PRE_BANDS_RULES, confirmedOtHoursByDate: null };
    const p = computeMonthlyPay({ ...base, days: october(["2026-10-05"], {}), halfPaidLeave: new Set(["2026-10-05"]) });
    expect(p.absentDays).toBe(0);
    expect(p.halfAbsentDates).toEqual(["2026-10-05"]);
    expect(p.absenceDeductionSen).toBe(5000);
    const worked = computeMonthlyPay({ ...base, days: october([], {}), halfPaidLeave: new Set(["2026-10-05"]) });
    expect(worked.halfAbsentDates).toEqual([]);
    expect(worked.absenceDeductionSen).toBe(0);
  });

  test("absences wait for the cutoff; days after resigning dock at once", () => {
    const base = { employee: monthly, year: 2026, month: 10, holidays: deepavali, shortHours: 0, rulesOn: () => FLAT_PRE_BANDS_RULES, confirmedOtHoursByDate: null, halfPaidLeave: null };
    const early = computeMonthlyPay({ ...base, days: october(["2026-10-21"], {}), cycle: OCT, window: OCT, absenceThrough: "2026-10-19" });
    expect(early.absentDays).toBe(0);
    const resigned = computeMonthlyPay({
      ...base,
      employee: { ...monthly, resignedOn: "2026-10-28" },
      days: october(["2026-10-29", "2026-10-30", "2026-10-31"], {}),
      cycle: OCT, window: OCT, absenceThrough: "2026-10-19",
    });
    expect(resigned.absentDates).toEqual(["2026-10-29", "2026-10-30", "2026-10-31"]);
  });

  test("a leaver is paid up to and including the termination date, and nothing after it", () => {
    const base = { year: 2026, month: 10, holidays: deepavali, shortHours: 0, rulesOn: () => FLAT_PRE_BANDS_RULES, cycle: OCT, window: OCT, absenceThrough: CONFIRMED, halfPaidLeave: null };
    const leaver = { ...monthly, resignedOn: "2026-10-15" };
    const after = ["2026-10-16", "2026-10-17", "2026-10-19", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24", "2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31"];
    const clean = computeMonthlyPay({ ...base, employee: leaver, days: october(after, {}), confirmedOtHoursByDate: new Map([["2026-10-15", 2]]) });
    const stray = computeMonthlyPay({
      ...base,
      employee: leaver,
      days: october([], { "2026-10-18": 5 }),
      confirmedOtHoursByDate: new Map([["2026-10-15", 2], ["2026-10-16", 3]]),
    });
    expect(clean.daysWorked).toBe(13);
    expect(clean.absentDates).toEqual(after);
    expect(clean.basicEarnedSen).toBe(260000 - 13 * clean.dayRateSen);
    expect(clean.otDays).toEqual([{ date: "2026-10-15", hours: 2, kind: "WEEKDAY" }]);
    expect(stray).toEqual(clean);
    const daily = computeMonthlyPay({ ...base, employee: { ...leaver, payMode: "DAILY", dailyRateSen: 8000 }, days: october([], {}), confirmedOtHoursByDate: null });
    expect(daily.daysWorked).toBe(13);
    expect(daily.basicEarnedSen).toBe(13 * 8000);
  });

  test("weekday OT under 15 minutes earns nothing; a public holiday pays every hour x3", () => {
    const p = computeMonthlyPay({
      employee: monthly,
      year: 2026,
      month: 10,
      days: [{ date: "2026-10-22", hours: 9.2 }, { date: "2026-10-20", hours: 5 }],
      holidays: deepavali,
      cycle: OCT, window: OCT, absenceThrough: "",
      shortHours: 0,
      rulesOn: () => FLAT_PRE_BANDS_RULES,
      confirmedOtHoursByDate: null, halfPaidLeave: null,
    });
    expect(p.otWeekdayHours).toBe(0);
    expect(p.otHolidayPaySen).toBe(5 * 1000 * 3);
    expect(p.daysWorked).toBe(1);
  });

  test("daily-paid: days worked at the day rate, never absent", () => {
    const p = computeMonthlyPay({
      employee: { ...monthly, payMode: "DAILY", salarySen: 0, dailyRateSen: 12000 },
      year: 2026,
      month: 10,
      days: [{ date: "2026-10-21", hours: 9 }, { date: "2026-10-22", hours: 9 }],
      holidays: deepavali,
      cycle: OCT, window: OCT, absenceThrough: CONFIRMED,
      shortHours: 0,
      rulesOn: () => FLAT_PRE_BANDS_RULES,
      confirmedOtHoursByDate: null, halfPaidLeave: null,
    });
    expect(p).toMatchObject({ absentDays: 0, basicEarnedSen: 24000, fullSalarySen: 0 });
  });

  test("with a confirmed-OT map, weekday OT is the reported hours, not the punch surplus", () => {
    const p = computeMonthlyPay({
      employee: monthly,
      year: 2026,
      month: 10,
      days: [{ date: "2026-10-22", hours: 9.9 }, { date: "2026-10-23", hours: 9 }],
      holidays: deepavali,
      cycle: OCT, window: OCT, absenceThrough: "",
      shortHours: 0,
      rulesOn: () => FLAT_PRE_BANDS_RULES,
      confirmedOtHoursByDate: new Map([["2026-10-23", 2]]), halfPaidLeave: null,
    });
    expect(p.otWeekdayHours).toBe(2);
    expect(p.otWeekdayPaySen).toBe(2 * 1000 * 1.5);
    expect(p.daysWorked).toBe(2);
  });

  test("a confirmed OT claim pays even on a day with no logged hours", () => {
    const p = computeMonthlyPay({
      employee: monthly,
      year: 2026,
      month: 10,
      days: [],
      holidays: deepavali,
      cycle: OCT, window: OCT, absenceThrough: "",
      shortHours: 0,
      rulesOn: () => FLAT_PRE_BANDS_RULES,
      confirmedOtHoursByDate: new Map([["2026-10-22", 1]]), halfPaidLeave: null,
    });
    expect(p.otWeekdayHours).toBe(1);
    expect(p.otWeekdayPaySen).toBe(1 * 1000 * 1.5);
  });
});

describe("Sunday and public holiday overtime under the banded rules (owner 2026-12-19)", () => {
  const base = { employee: monthly, year: 2026, month: 10, holidays: deepavali, cycle: OCT, window: OCT, absenceThrough: CONFIRMED, shortHours: 0, rulesOn: () => DEFAULT_PAY_RULES, halfPaidLeave: null };
  const days = october([], { "2026-10-11": 9, "2026-10-20": 10 });
  test("logged Sunday / holiday hours pay nothing until a supervisor confirms them", () => {
    const p = computeMonthlyPay({ ...base, days, confirmedOtHoursByDate: new Map() });
    expect(p.otSundayPaySen).toBe(0);
    expect(p.otHolidayPaySen).toBe(0);
  });
  test("confirmed hours pay in bands: Sunday 4h x1 + 4h x1.5 + rest x2, holiday 8h x2 + rest x3", () => {
    const p = computeMonthlyPay({ ...base, days, confirmedOtHoursByDate: new Map([["2026-10-11", 9], ["2026-10-20", 10]]) });
    expect(p.otSundayHours).toBe(9);
    expect(p.otSundayPaySen).toBe((4 * 1 + 4 * 1.5 + 1 * 2) * 1000);
    expect(p.otHolidayHours).toBe(10);
    expect(p.otHolidayPaySen).toBe((8 * 2 + 2 * 3) * 1000);
  });
  test("under an hour on a Sunday pays at the first band", () => {
    const p = computeMonthlyPay({ ...base, days: october([], { "2026-10-11": 0.5 }), confirmedOtHoursByDate: new Map([["2026-10-11", 0.5]]) });
    expect(p.otSundayPaySen).toBe(500);
  });
  test("a day before the bands took effect keeps flat x2 with no confirm", () => {
    const rulesOn = (ymd: string) => (ymd < "2026-10-15" ? FLAT_PRE_BANDS_RULES : DEFAULT_PAY_RULES);
    const p = computeMonthlyPay({ ...base, rulesOn, days: october([], { "2026-10-11": 4, "2026-10-18": 4 }), confirmedOtHoursByDate: new Map() });
    expect(p.otSundayPaySen).toBe(4 * 2 * 1000);
  });
});

describe("effectiveSalaryBetween", () => {
  test("a raise part-way is weighted by working days", () => {
    const s = effectiveSalaryBetween([{ effectiveFrom: "2026-01-01", basicSalarySen: 260000 }, { effectiveFrom: "2026-10-16", basicSalarySen: 286000 }], 0, "2026-10-01", "2026-10-31", deepavali);
    expect(s).toBe(273000);
  });
});

describe("statutoryFor (Hookka flat rates)", () => {
  test("EPF 11% / 13% of salary, SOCSO and EIS flat, only when on", () => {
    expect(statutoryFor(260000, { epf: true, socso: true, eis: true }, DEFAULT_PAY_RULES)).toEqual({
      epfEmployeeSen: 28600,
      epfEmployerSen: 33800,
      socsoEmployeeSen: 745,
      socsoEmployerSen: 2615,
      eisEmployeeSen: 390,
      eisEmployerSen: 390,
    });
    expect(statutoryFor(260000, { epf: false, socso: false, eis: false }, DEFAULT_PAY_RULES).epfEmployeeSen).toBe(0);
  });
});

describe("PCB", () => {
  test("resident single RM6,000 in January: RM207.50", () => {
    expect(residentPcbSen({ monthIndex: 1, currentRemunerationSen: 600000, currentEpfSen: 66000, ytdRemunerationSen: 0, ytdEpfSen: 0, ytdPcbSen: 0, category: "SINGLE", childReliefSen: 0 })).toBe(20750);
  });
  test("RM3,000 owes nothing once the rebate is applied", () => {
    expect(residentPcbSen({ monthIndex: 1, currentRemunerationSen: 300000, currentEpfSen: 33000, ytdRemunerationSen: 0, ytdEpfSen: 0, ytdPcbSen: 0, category: "SINGLE", childReliefSen: 0 })).toBe(0);
  });
  const base = { year: 2026, monthIndex: 10, currentEpfSen: 66000, ytdRemunerationSen: 5400000, ytdEpfSen: 594000, ytdPcbSen: 186750 };
  test("a missing profile is UNKNOWN, not RM0, unless nil under every profile", () => {
    expect(resolvePcb({ ...base, pcbEnabled: true, residency: null, category: null, childReliefSen: null, currentRemunerationSen: 600000 }).status).toBe("UNKNOWN");
    expect(resolvePcb({ ...base, pcbEnabled: true, residency: "RESIDENT", category: null, childReliefSen: null, currentRemunerationSen: 600000 }).status).toBe("UNKNOWN");
    expect(resolvePcb({ ...base, ytdRemunerationSen: 0, ytdEpfSen: 0, ytdPcbSen: 0, pcbEnabled: true, residency: "RESIDENT", category: null, childReliefSen: null, currentRemunerationSen: 200000 }).status).toBe("ZERO_PROVEN");
  });
  test("off is DISABLED; non-resident is a flat 30%", () => {
    expect(resolvePcb({ ...base, pcbEnabled: false, residency: "RESIDENT", category: "SINGLE", childReliefSen: 0, currentRemunerationSen: 600000 }).status).toBe("DISABLED");
    expect(resolvePcb({ ...base, pcbEnabled: true, residency: "NON_RESIDENT", category: null, childReliefSen: null, currentRemunerationSen: 200000 })).toMatchObject({ status: "COMPUTED", pcbSen: 60000 });
  });
});
