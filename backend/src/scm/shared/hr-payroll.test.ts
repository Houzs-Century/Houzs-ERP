import { describe, expect, test } from "vitest";
import { DEFAULT_PAY_RULES, normalizePayRules } from "./hr-pay-rules";

const FLAT_PRE_BANDS_RULES = normalizePayRules({});
import { absenceCutoffYmd, birthDateFromIc, computeMonthlyPay, daysInclusive, effectiveSalaryBetween, epfContributionSen, otByMultiplier, perkesoContributionSen, socsoSecondCategorySen, statutoryAgeNote, statutoryAgeOf, statutoryFor, variablePayWindow, type PayEmployee } from "./hr-payroll";
import { residentPcbSen, residentTaxSen, resolvePcb } from "./hr-pcb";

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
    expect(p.otDays).toMatchObject([{ date: "2026-11-25", hours: 2, kind: "WEEKDAY", paySen: p.otPaySen }]);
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
    expect(clean.otDays).toMatchObject([{ date: "2026-10-15", hours: 2, kind: "WEEKDAY", paySen: clean.otPaySen }]);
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

describe("statutoryFor (KWSP / PERKESO wage bands)", () => {
  const ON = { epf: true, socso: true, eis: true };
  const all = (sen: number) => statutoryFor({ epfSen: sen, socsoSen: sen }, ON, "UNDER_60", DEFAULT_PAY_RULES);

  test("two December 2026 payslips of the outside payroll system, to the sen", () => {
    expect(all(508954)).toEqual({
      epfEmployeeSen: 56100,
      epfEmployerSen: 61200,
      socsoEmployeeSen: 2525,
      socsoEmployerSen: 8835,
      skbbkEmployeeSen: 3785,
      eisEmployeeSen: 1010,
      eisEmployerSen: 1010,
    });
    expect(all(412541)).toEqual({
      epfEmployeeSen: 45600,
      epfEmployerSen: 53900,
      socsoEmployeeSen: 2075,
      socsoEmployerSen: 7265,
      skbbkEmployeeSen: 3115,
      eisEmployeeSen: 830,
      eisEmployerSen: 830,
    });
  });

  test("published PERKESO bands: RM2,900 to RM3,000, and the RM6,000 ceiling", () => {
    expect(all(300000)).toMatchObject({ socsoEmployeeSen: 1475, socsoEmployerSen: 5165, skbbkEmployeeSen: 2215, eisEmployeeSen: 590 });
    expect(all(600000)).toMatchObject({ socsoEmployeeSen: 2975, socsoEmployerSen: 10415, skbbkEmployeeSen: 4465, eisEmployeeSen: 1190 });
    expect(all(2500000)).toMatchObject({ socsoEmployeeSen: 2975, socsoEmployerSen: 10415, skbbkEmployeeSen: 4465, eisEmployeeSen: 1190 });
  });

  test("the bands under RM200 are narrower", () => {
    const socso = (sen: number) => [1.75, 0.5].map((pct) => perkesoContributionSen(sen, pct, 600000));
    expect([5000, 14000, 20000, 20001].map(socso)).toEqual([[70, 20], [210, 60], [295, 85], [435, 125]]);
    expect(perkesoContributionSen(0, 0.5, 600000)).toBe(0);
  });

  test("EPF: RM20 bands to RM5,000, RM100 bands to RM20,000, the exact wage above; the employer rate drops above RM5,000", () => {
    expect(epfContributionSen(1000, 11)).toBe(0);
    expect(epfContributionSen(1001, 11)).toBe(300);
    expect(epfContributionSen(260000, 11)).toBe(28600);
    expect(epfContributionSen(260001, 11)).toBe(28900);
    expect(all(500000)).toMatchObject({ epfEmployeeSen: 55000, epfEmployerSen: 65000 });
    expect(all(500001)).toMatchObject({ epfEmployeeSen: 56100, epfEmployerSen: 61200 });
    expect(epfContributionSen(2000001, 11)).toBe(220100);
  });

  test("each switch turns off its own deduction; SKBBK goes with SOCSO", () => {
    const none = { epfEmployeeSen: 0, epfEmployerSen: 0, socsoEmployeeSen: 0, socsoEmployerSen: 0, skbbkEmployeeSen: 0, eisEmployeeSen: 0, eisEmployerSen: 0 };
    const wages = { epfSen: 300000, socsoSen: 300000 };
    expect(statutoryFor(wages, { epf: false, socso: false, eis: false }, "UNDER_60", DEFAULT_PAY_RULES)).toEqual(none);
    expect(statutoryFor(wages, { epf: false, socso: true, eis: false }, "UNDER_60", DEFAULT_PAY_RULES)).toEqual({ ...none, socsoEmployeeSen: 1475, socsoEmployerSen: 5165, skbbkEmployeeSen: 2215 });
    expect(statutoryFor(wages, { epf: false, socso: false, eis: true }, "UNDER_60", DEFAULT_PAY_RULES)).toEqual({ ...none, eisEmployeeSen: 590, eisEmployerSen: 590 });
  });
});

describe("statutory from age 60 (as the outside payroll system, owner 2026-12-29)", () => {
  const ON = { epf: true, socso: true, eis: true };
  const at = (icNumber: string, period: string, sen: number, flags = ON) => statutoryFor({ epfSen: sen, socsoSen: sen }, flags, statutoryAgeOf(icNumber, period), DEFAULT_PAY_RULES);
  const BORN_1965_06_15 = "650615-00-0000";
  const FULL = { epfEmployeeSen: 44700, epfEmployerSen: 52800, socsoEmployeeSen: 2025, socsoEmployerSen: 7085, skbbkEmployeeSen: 3035, eisEmployeeSen: 810, eisEmployerSen: 810 };
  const SKBBK_ONLY = { epfEmployeeSen: 0, epfEmployerSen: 16300, socsoEmployeeSen: 0, socsoEmployerSen: 5060, skbbkEmployeeSen: 3035, eisEmployeeSen: 0, eisEmployerSen: 0 };

  test("aged 59 all month: the full rates", () => {
    expect(statutoryAgeOf("670615-00-0000", "2026-12")).toBe("UNDER_60");
    expect(at("670615-00-0000", "2026-12", 405000)).toEqual(FULL);
  });

  test("the month of the 60th birthday is still at the full rates", () => {
    expect(at(BORN_1965_06_15, "2025-05", 405000)).toEqual(FULL);
    expect(at(BORN_1965_06_15, "2025-06", 405000)).toEqual(FULL);
  });

  test("from the month after, the employee pays SKBBK only; the employer pays EPF 4% and SOCSO second category", () => {
    expect(at(BORN_1965_06_15, "2025-07", 405000)).toEqual(SKBBK_ONLY);
    expect(at(BORN_1965_06_15, "2026-12", 405000)).toEqual(SKBBK_ONLY);
    expect(statutoryAgeOf("661215-00-0000", "2026-12")).toBe("UNDER_60");
    expect(statutoryAgeOf("661215-00-0000", "2027-01")).toBe("FROM_60");
  });

  test("no readable IC: the age is UNKNOWN, the rates stay as under 60 and the slip says so", () => {
    for (const ic of ["", "A1234567", "65061500000", "661320-00-0000", "660230-00-0000"]) expect(statutoryAgeOf(ic, "2026-12"), ic).toBe("UNKNOWN");
    expect(at("", "2026-12", 405000)).toEqual(FULL);
    expect(statutoryAgeNote("UNKNOWN")).toMatch(/Age not known/);
    expect(statutoryAgeNote("FROM_60")).toMatch(/SKBBK continues/);
    expect(statutoryAgeNote("UNDER_60")).toBeNull();
    expect(statutoryAgeNote(null)).toBeNull();
  });

  test("a switch that is off stays off at 60", () => {
    expect(at(BORN_1965_06_15, "2026-12", 405000, { epf: false, socso: false, eis: true })).toEqual({ ...SKBBK_ONLY, epfEmployerSen: 0, socsoEmployerSen: 0, skbbkEmployeeSen: 0 });
  });

  test("the two-digit year on the IC is read in the latest century that has passed", () => {
    expect(birthDateFromIc("050615000000", "2026-12-31")).toBe("2005-06-15");
    expect(birthDateFromIc("650615 00 0000", "2026-12-31")).toBe("1965-06-15");
    expect(birthDateFromIc("640229-00-0000", "2026-12-31")).toBe("1964-02-29");
    expect(birthDateFromIc("650229-00-0000", "2026-12-31")).toBeNull();
  });

  test("SOCSO second category as the table prints it, RM50 band to the RM6,000 ceiling", () => {
    const row = (sen: number) => socsoSecondCategorySen(sen, 1.25, 600000);
    expect([5000, 7000, 10000, 14000, 20000, 30000, 40000, 50000].map(row)).toEqual([50, 80, 110, 150, 210, 310, 440, 560]);
    expect([200000, 300000, 310000, 400000, 500000, 510000, 600000, 900000].map(row)).toEqual([2440, 3690, 3810, 4940, 6190, 6310, 7440, 7440]);
    expect(row(0)).toBe(0);
  });

  test("EPF at 4% is on the top of the wage band, up to the next ringgit: RM3,250 pays RM131", () => {
    expect(at(BORN_1965_06_15, "2026-12", 325000).epfEmployerSen).toBe(13100);
  });
});

describe("PCB", () => {
  const january = { year: 2026, monthIndex: 1, currentRemunerationSen: 600000, currentEpfSen: 66000, ytdRemunerationSen: 0, ytdEpfSen: 0, ytdPcbSen: 0, otherReliefSen: 0, category: "SINGLE" as const, childReliefSen: 0 };
  test("resident single RM6,000 in January: RM207.50 in 2026, RM180.00 with the YA 2027 relief", () => {
    expect(residentPcbSen(january)).toBe(20750);
    expect(residentPcbSen({ ...january, year: 2027 })).toBe(18000);
  });
  test("RM3,000 owes nothing once the rebate is applied", () => {
    expect(residentPcbSen({ ...january, currentRemunerationSen: 300000, currentEpfSen: 33000 })).toBe(0);
  });
  const december = { ...january, monthIndex: 12, currentRemunerationSen: 500000, currentEpfSen: 55000, ytdRemunerationSen: 4800000, ytdEpfSen: 418000, ytdPcbSen: 10000 };
  test("December settles the year: tax on the whole year less the PCB already paid; the rebate goes above RM35,000", () => {
    expect(residentPcbSen(december)).toBe(90000 - 10000);
    expect(residentPcbSen({ ...december, ytdRemunerationSen: 4300000 })).toBe(60000 - 40000 - 10000);
  });
  test("under RM10 nothing is deducted; other declared reliefs lower the tax", () => {
    expect(residentPcbSen({ ...december, ytdPcbSen: 89001 })).toBe(0);
    expect(residentPcbSen({ ...december, ytdPcbSen: 89000 })).toBe(1000);
    expect(residentPcbSen({ ...december, ytdPcbSen: 88998 })).toBe(1005);
    expect(residentPcbSen({ ...december, otherReliefSen: 100000 })).toBe(residentPcbSen(december) - 6000);
  });
  test("YA 2027 tax at the top of each band, as LHDN Table 1 prints it", () => {
    expect([100, 150, 400, 600, 1000].map((k) => residentTaxSen(k * 100000, 2027))).toEqual([910000, 2110000, 8360000, 13560000, 24760000]);
    expect(residentTaxSen(10000000, 2026)).toBe(940000);
  });
  const base = { year: 2026, monthIndex: 10, currentEpfSen: 66000, ytdRemunerationSen: 5400000, ytdEpfSen: 594000, ytdPcbSen: 186750, otherReliefSen: 0, ytdComplete: true };
  test("a gap in the earlier months is UNKNOWN, never a guess; a non-resident does not need them", () => {
    const resident = { ...base, ytdComplete: false, pcbEnabled: true, residency: "RESIDENT" as const, category: "SINGLE" as const, childReliefSen: 0 };
    expect(resolvePcb({ ...resident, currentRemunerationSen: 600000 })).toMatchObject({ status: "UNKNOWN", pcbSen: 0, missing: ["yearToDate"] });
    expect(resolvePcb({ ...resident, category: null, currentRemunerationSen: 100000 }).missing).toEqual(["taxCategory", "yearToDate"]);
    expect(resolvePcb({ ...resident, residency: "NON_RESIDENT", currentRemunerationSen: 200000 }).status).toBe("COMPUTED");
    expect(resolvePcb({ ...resident, year: 2028, currentRemunerationSen: 600000 }).missing).toEqual(["taxSchedule"]);
  });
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

describe("overtime by multiplier and by day", () => {
  const rules = normalizePayRules({ ...DEFAULT_PAY_RULES, restDayOtNeedsApproval: true, sundayOtTier1Hours: 4, sundayOtTier1Multiplier: 0.5, sundayOtTier2Hours: 8, sundayOtTier2Multiplier: 1, sundayOtMultiplier: 2 });
  const pay = (confirmed: [string, number][], over: Partial<PayEmployee> = {}, holidays = new Set<string>()) =>
    computeMonthlyPay({
      employee: { ...monthly, salarySen: 205000, workingHoursPerDay: 7.5, ...over },
      year: 2026, month: 12, cycle: DEC, window: DEC, days: [], holidays, shortHours: 0, rulesOn: () => rules, absenceThrough: "2026-11-22", halfPaidLeave: null,
      confirmedOtHoursByDate: new Map(confirmed),
    });

  test("the month's hours are split by the multiplier they were paid at, and add up to the overtime pay", () => {
    const p = pay([["2026-11-24", 2.5], ["2026-11-28", 2.5], ["2026-12-01", 4.5], ["2026-12-04", 1.5], ["2026-12-08", 3], ["2026-12-09", 2.25], ["2026-12-13", 22], ["2026-12-15", 1.5], ["2026-12-16", 2.75], ["2026-12-21", 2], ["2026-12-22", 2]]);
    expect(otByMultiplier(p.otDays)).toEqual([
      { multiplier: 0.5, hours: 4, paySen: 1856 },
      { multiplier: 1, hours: 4, paySen: 3712 },
      { multiplier: 1.5, hours: 24.5, paySen: 34104 },
      { multiplier: 2, hours: 14, paySen: 25984 },
    ]);
    expect(p.otPaySen).toBe(65656);
    expect(p.otDays.find((d) => d.date === "2026-12-13")).toEqual({
      date: "2026-12-13", hours: 22, kind: "SUNDAY", paySen: 31552,
      bands: [{ hours: 4, multiplier: 0.5, paySen: 1856 }, { hours: 4, multiplier: 1, paySen: 3712 }, { hours: 14, multiplier: 2, paySen: 25984 }],
    });
  });

  test("odd hours still add up to the sen, day by day and band by band", () => {
    const p = pay([["2026-11-24", 1.33], ["2026-11-25", 0.77], ["2026-11-26", 2.41], ["2026-11-29", 5.67], ["2026-12-02", 9.13], ["2026-12-06", 8.29]], { salarySen: 213700, workingHoursPerDay: 9 }, new Set(["2026-12-02"]));
    const total = (rows: readonly { paySen: number }[]) => rows.reduce((s, r) => s + r.paySen, 0);
    expect(total(p.otDays)).toBe(p.otPaySen);
    expect(total(otByMultiplier(p.otDays))).toBe(p.otPaySen);
    expect(p.otDays.every((d) => total(d.bands) === d.paySen)).toBe(true);
    expect(total(p.otDays.filter((d) => d.kind === "WEEKDAY"))).toBe(p.otWeekdayPaySen);
  });

  test("no overtime, no rows", () => {
    expect(otByMultiplier(pay([]).otDays)).toEqual([]);
  });
});
