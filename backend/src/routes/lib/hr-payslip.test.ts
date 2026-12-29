import { describe, expect, test } from "vitest";
import { DEFAULT_PAY_RULES } from "../../scm/shared/hr-pay-rules";
import { advanceInstallmentForMonth } from "../../scm/shared/hr-advance-installment";
import { variablePayWindow } from "../../scm/shared/hr-payroll";
import { advancePayrollMonth, buildPayslip, firstPayrollPeriod, onPayroll, payrollPeople, penaltyPeriod, type PayslipEmployee } from "./hr-payslip";

const cal = (period: string) => variablePayWindow(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0, "");
const CONFIRMED = "9999-12-31";

const emp: PayslipEmployee = {
  id: 1, empNo: "EMP-001", name: "Ali", departmentName: "Logistics", payMode: "MONTHLY", basicSalarySen: 260000, dailyRateSen: 0,
  workingDaysPerMonth: 26, workingHoursPerDay: 9, otMultiplier: 1.5, resignedOn: "", joinDate: "2025-01-01",
  paymentMethod: "TRANSFER", bankName: "Maybank", bankAccount: "1140", epf: true, socso: true, eis: true, pcb: true,
  taxResidency: "RESIDENT", taxCategory: "SINGLE", taxChildReliefSen: 0,
};
const fullMonth = () => {
  const days: { date: string; hours: number }[] = [];
  for (let d = 1; d <= 30; d++) {
    const ymd = `2026-09-${String(d).padStart(2, "0")}`;
    if (new Date(`${ymd}T00:00:00Z`).getUTCDay() !== 0) days.push({ date: ymd, hours: 9 });
  }
  return days;
};

describe("buildPayslip for a leaver on the 23rd-to-22nd cycle", () => {
  const days: { date: string; hours: number }[] = [];
  for (let t = Date.parse("2026-11-23T00:00:00Z"); t <= Date.parse("2026-12-16T00:00:00Z"); t += 86400000) {
    if (new Date(t).getUTCDay() !== 0) days.push({ date: new Date(t).toISOString().slice(0, 10), hours: 9 });
  }
  const slip = buildPayslip({
    employee: { ...emp, resignedOn: "2026-12-16" },
    period: "2026-12",
    salaryHistory: [],
    days,
    holidays: new Set<string>(),
    cycle: variablePayWindow(2026, 12, 22, ""),
    window: variablePayWindow(2026, 12, 22, "2026-12-16"),
    absenceThrough: CONFIRMED,
    shortHours: 0,
    rulesOn: () => DEFAULT_PAY_RULES,
    advances: [],
    penaltySen: 0,
    allowances: [
      { kind: "LEADERSHIP", amountSen: 30000, note: null },
      { kind: "ATTENDANCE", amountSen: 18000, note: "RM10.00/day x 18 days" },
      { kind: "BACKPAY", amountSen: 5000, note: null },
    ],
    ytd: { remunerationSen: 0, epfSen: 0, pcbSen: 0 },
    confirmedOtHoursByDate: null,
    halfPaidLeave: null,
    claims: [{ label: "Medical claim", amountSen: 4000, note: null }],
  });

  test("a fixed allowance is pro-rated by calendar days in the cycle; attendance, backpay and claims are not", () => {
    expect(slip.allowanceLines.map((a) => [a.kind, a.amountSen, a.note])).toEqual([
      ["LEADERSHIP", 24000, "Pro-rated 24/30 days"],
      ["ATTENDANCE", 18000, "RM10.00/day x 18 days"],
      ["BACKPAY", 5000, null],
      ["CLAIM", 4000, null],
    ]);
  });

  test("EPF is charged on the basic actually paid, not the full month's salary", () => {
    expect(slip.pay.basicEarnedSen).toBe(210000);
    expect(slip.statutory.epfEmployeeSen).toBe(23100);
    expect(slip.statutory.epfEmployerSen).toBe(27300);
  });
});

describe("buildPayslip", () => {
  test("a full month: gross, statutory, nil PCB at RM2,600, advance and penalty off net", () => {
    const s = buildPayslip({
      employee: emp,
      period: "2026-09",
      salaryHistory: [{ effectiveFrom: "2025-01-01", basicSalarySen: 260000 }],
      days: fullMonth(),
      holidays: new Set(["2026-09-16"]),
      cycle: cal("2026-09"), window: cal("2026-09"),
      absenceThrough: CONFIRMED,
      shortHours: 0,
      rulesOn: () => DEFAULT_PAY_RULES,
      advances: [{ date: "2026-09-10", amountSen: 20000 }],
      penaltySen: 5000,
      ytd: { remunerationSen: 0, epfSen: 0, pcbSen: 0 },
      confirmedOtHoursByDate: null, halfPaidLeave: null, claims: [],
    });
    expect(s.grossSen).toBe(260000 + s.pay.otPaySen);
    expect(s.pay.otHolidayHours).toBe(9);
    expect(s.statutory.epfEmployeeSen).toBe(28600);
    expect(s.pcbStatus).toBe("COMPUTED");
    expect(s.pcbSen).toBe(0);
    expect(s.statutoryEmployeeSen).toBe(28600 + 745 + 390);
    expect(s.netSen).toBe(s.grossSen - s.statutoryEmployeeSen - 20000 - 5000);
    expect(s.advanceDates).toEqual(["2026-09-10"]);
  });

  test("cash pay drops the bank; a missing tax profile leaves PCB unknown, not RM0", () => {
    const s = buildPayslip({
      employee: { ...emp, paymentMethod: "CASH", basicSalarySen: 800000, taxResidency: null },
      period: "2026-09",
      salaryHistory: [],
      days: fullMonth(),
      holidays: new Set(),
      cycle: cal("2026-09"), window: cal("2026-09"),
      absenceThrough: CONFIRMED,
      shortHours: 0,
      rulesOn: () => DEFAULT_PAY_RULES,
      advances: [],
      penaltySen: 0,
      ytd: { remunerationSen: 0, epfSen: 0, pcbSen: 0 },
      confirmedOtHoursByDate: null, halfPaidLeave: null, claims: [],
    });
    expect(s).toMatchObject({ bankName: null, bankAccount: null, pcbStatus: "UNKNOWN", pcbSen: 0 });
  });

  test("trip pay and allowances add to gross, backpay comes off net, paid leave is not absent", () => {
    const days = fullMonth().filter((d) => d.date !== "2026-09-08" && d.date !== "2026-09-09");
    const base = {
      employee: { ...emp, epf: false, socso: false, eis: false, pcb: false },
      period: "2026-09",
      salaryHistory: [],
      days,
      holidays: new Set<string>(),
      cycle: cal("2026-09"), window: cal("2026-09"),
      absenceThrough: CONFIRMED,
      shortHours: 0,
      rulesOn: () => DEFAULT_PAY_RULES,
      advances: [],
      penaltySen: 0,
      ytd: { remunerationSen: 0, epfSen: 0, pcbSen: 0 },
      confirmedOtHoursByDate: null, halfPaidLeave: null, claims: [],
    };
    const trip = {
      employeeId: 1,
      drove: true,
      helped: false,
      commission: { lines: [{ crew: 3 as const, baseSen: 16502600, rateBps: 40, amountSen: 66010 }], baseSen: 16502600, missedDays: 0, cutBps: 0, amountSen: 66010 },
      lines: [{ key: "FAIR", label: "Fair", category: "JOB" as const, count: 4, unitSen: 10000, amountSen: 40000, dates: [], items: [] }],
      allowanceSen: 40000,
      jobAllowanceSen: 40000,
      outstationSen: 0,
      overnightSen: 0,
      totalSen: 106010,
    };
    const s = buildPayslip({
      ...base,
      paidLeave: new Set(["2026-09-08"]),
      trip,
      allowances: [
        { kind: "LEADERSHIP", amountSen: 20000, note: null },
        { kind: "BACKPAY", amountSen: 15000, note: "company advance" },
      ],
    });
    expect(s.pay.absentDates).toEqual(["2026-09-09"]);
    expect(s.pay.paidLeaveDates).toEqual(["2026-09-08"]);
    expect(s).toMatchObject({ commissionSen: 66010, tripAllowanceSen: 40000, allowancesSen: 20000, backpaySen: 15000 });
    expect(s.grossSen).toBe(s.pay.grossSen + 66010 + 40000 + 20000);
    expect(s.netSen).toBe(s.grossSen - 15000);
    expect(buildPayslip(base).pay.absentDays).toBe(2);
  });

  test("an approved medical claim is reimbursed on top: gross and net rise, EPF and PCB do not", () => {
    const base = {
      employee: emp,
      period: "2026-09",
      salaryHistory: [],
      days: fullMonth(),
      holidays: new Set<string>(),
      cycle: cal("2026-09"), window: cal("2026-09"),
      absenceThrough: CONFIRMED,
      shortHours: 0,
      rulesOn: () => DEFAULT_PAY_RULES,
      advances: [],
      penaltySen: 0,
      ytd: { remunerationSen: 0, epfSen: 0, pcbSen: 0 },
      confirmedOtHoursByDate: null,
      halfPaidLeave: null,
    };
    const plain = buildPayslip({ ...base, claims: [] });
    const paid = buildPayslip({ ...base, claims: [{ label: "Medical Claim Only", amountSen: 8550, note: "Receipt dated 2026-09-03" }] });
    expect(paid.grossSen).toBe(plain.grossSen + 8550);
    expect(paid.netSen).toBe(plain.netSen + 8550);
    expect(paid.statutory).toEqual(plain.statutory);
    expect(paid.pcbSen).toBe(plain.pcbSen);
    expect(paid.allowanceLines).toEqual([{ kind: "CLAIM", label: "Medical Claim Only", amountSen: 8550, note: "Receipt dated 2026-09-03" }]);
  });

  test("an installment advance deducts the per-month amount, not the full advance", () => {
    const advanceMonth = "2026-09";
    const amountSen = 60000;
    const installmentSen = 20000;
    const forMonth = (period: string) => {
      const sen = advanceInstallmentForMonth(advanceMonth, installmentSen, amountSen, period);
      return buildPayslip({
        employee: emp,
        period,
        salaryHistory: [{ effectiveFrom: "2025-01-01", basicSalarySen: 260000 }],
        days: fullMonth(),
        holidays: new Set<string>(),
        cycle: cal(period), window: cal(period),
        absenceThrough: CONFIRMED,
        shortHours: 0,
        rulesOn: () => DEFAULT_PAY_RULES,
        advances: sen > 0 ? [{ date: "2026-09-10", amountSen: sen }] : [],
        penaltySen: 0,
        ytd: { remunerationSen: 0, epfSen: 0, pcbSen: 0 },
        confirmedOtHoursByDate: null, halfPaidLeave: null, claims: [],
      });
    };
    expect(forMonth("2026-09").advanceSen).toBe(20000);
    expect(forMonth("2026-10").advanceSen).toBe(20000);
    expect(forMonth("2026-11").advanceSen).toBe(20000);
    expect(forMonth("2026-12").advanceSen).toBe(0);
    const total = ["2026-09", "2026-10", "2026-11", "2026-12"].reduce((s, p) => s + forMonth(p).advanceSen, 0);
    expect(total).toBe(amountSen);
  });

  test("EPF is worked out on salary plus commission (Nico 2026-10-23)", () => {
    const s = buildPayslip({
      employee: { ...emp, socso: false, eis: false, pcb: false },
      period: "2026-09",
      salaryHistory: [],
      days: fullMonth(),
      holidays: new Set<string>(),
      cycle: cal("2026-09"), window: cal("2026-09"),
      absenceThrough: CONFIRMED,
      shortHours: 0,
      rulesOn: () => DEFAULT_PAY_RULES,
      advances: [],
      penaltySen: 0,
      ytd: { remunerationSen: 0, epfSen: 0, pcbSen: 0 },
      confirmedOtHoursByDate: null, halfPaidLeave: null, claims: [],
      trip: {
        employeeId: 1,
        drove: true,
        helped: false,
        commission: { lines: [], baseSen: 0, missedDays: 0, cutBps: 0, amountSen: 66010 },
        lines: [{ key: "FAIR", label: "Fair", category: "JOB", count: 4, unitSen: 10000, amountSen: 40000, dates: [], items: [] }],
        allowanceSen: 40000,
        jobAllowanceSen: 40000,
        outstationSen: 0,
        overnightSen: 0,
        totalSen: 106010,
      },
    });
    expect(s.statutory.epfEmployeeSen).toBe(Math.round(((260000 + 66010) * 11) / 100));
    expect(s.statutory.epfEmployerSen).toBe(Math.round(((260000 + 66010) * 13) / 100));
  });
});

describe("onPayroll", () => {
  const on = (joinDate: string, resignedOn: string, status: string, period: string) =>
    onPayroll({ joinDate, resignedOn }, status, period, variablePayWindow(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 22, resignedOn));

  test("active, or resigned on or after the month starts; not before joining", () => {
    expect(on("2026-09-15", "", "ACTIVE", "2026-09")).toBe(true);
    expect(on("2026-10-01", "", "ACTIVE", "2026-09")).toBe(false);
    expect(on("", "2026-09-10", "RESIGNED", "2026-09")).toBe(true);
    expect(on("", "2026-08-31", "RESIGNED", "2026-09")).toBe(false);
    expect(on("", "", "INACTIVE", "2026-09")).toBe(false);
  });

  test("joining on the 22nd is that month's payroll; from the 23rd it is the next month's", () => {
    expect(on("2026-12-22", "", "ACTIVE", "2026-12")).toBe(true);
    expect(on("2026-12-23", "", "ACTIVE", "2026-12")).toBe(false);
    expect(on("2026-12-23", "", "ACTIVE", "2027-01")).toBe(true);
    expect(on("2026-12-23", "2026-12-28", "RESIGNED", "2026-12")).toBe(true);
  });
});

describe("payrollPeople", () => {
  const people = (period: string) =>
    payrollPeople(
      [
        { id: 1, status: "ACTIVE", joinDate: "2024-01-01", resignedOn: "" },
        { id: 2, status: "RESIGNED", joinDate: "2024-01-01", resignedOn: "2026-12-16" },
        { id: 3, status: "ACTIVE", joinDate: "2026-12-23", resignedOn: "" },
      ],
      period,
      22,
    );

  test("a leaver stays on the month they left, on the share their slip pays", () => {
    expect(people("2026-12")).toEqual([
      { employeeId: 1, share: null },
      { employeeId: 2, share: { days: 24, of: 30 } },
    ]);
  });

  test("the month after, the leaver is gone and someone who joined after the cycle ended is on", () => {
    expect(people("2027-01").map((p) => p.employeeId)).toEqual([1, 3]);
  });
});

describe("the first payroll month of a late joiner", () => {
  const cutoff = () => 22;
  const late = { joinDate: "2026-12-23", resignedOn: "" };

  test("is the month after when they joined after the 22nd", () => {
    expect(firstPayrollPeriod(late, cutoff)).toBe("2027-01");
    expect(firstPayrollPeriod({ ...late, joinDate: "2026-12-22" }, cutoff)).toBe("2026-12");
    expect(firstPayrollPeriod({ ...late, joinDate: "" }, cutoff)).toBeNull();
    expect(firstPayrollPeriod(late, () => 0)).toBe("2026-12");
  });

  test("an advance taken before it comes off the first slip instead of being lost", () => {
    expect(advancePayrollMonth("2026-12-28", late, cutoff)).toBe("2027-01");
    expect(advancePayrollMonth("2027-02-10", late, cutoff)).toBe("2027-02");
    expect(advancePayrollMonth("2026-12-28", { joinDate: "2025-01-01", resignedOn: "" }, cutoff)).toBe("2026-12");
  });
});

describe("a raise in the month of joining", () => {
  test("averages the days employed only, not the days before joining", () => {
    const slip = buildPayslip({
      employee: { ...emp, joinDate: "2026-12-14", basicSalarySen: 180000 },
      period: "2026-12",
      salaryHistory: [{ effectiveFrom: "2026-12-14", basicSalarySen: 180000 }, { effectiveFrom: "2026-12-18", basicSalarySen: 260000 }],
      days: [],
      holidays: new Set<string>(),
      cycle: variablePayWindow(2026, 12, 22, ""),
      window: variablePayWindow(2026, 12, 22, ""),
      absenceThrough: "",
      shortHours: 0,
      rulesOn: () => DEFAULT_PAY_RULES,
      advances: [],
      penaltySen: 0,
      ytd: { remunerationSen: 0, epfSen: 0, pcbSen: 0 },
      confirmedOtHoursByDate: null,
      halfPaidLeave: null,
      claims: [],
    });
    expect(slip.pay.fullSalarySen).toBe(220000);
  });
});

describe("penaltyPeriod", () => {
  test("the approval month, rolled past approved months", () => {
    expect(penaltyPeriod("2026-10-22", new Set())).toBe("2026-10");
    expect(penaltyPeriod("2026-10-22", new Set(["2026-10"]))).toBe("2026-11");
    expect(penaltyPeriod("2026-12-30", new Set(["2026-12"]))).toBe("2027-01");
  });
});
